(() => {
  'use strict';

  const CATALOG = Array.isArray(window.EP_EXERCISE_CATALOG) ? window.EP_EXERCISE_CATALOG : [];
  const MUSCLES = Array.isArray(window.EP_MUSCLE_GROUPS) ? window.EP_MUSCLE_GROUPS : [];
  const MUSCLE_COLORS = window.EP_MUSCLE_COLORS || {};
  const CATALOG_BY_ID = new Map(CATALOG.map(exercise => [exercise.id, exercise]));
  // Durante o piloto de mídias, o catálogo completo continua validando planos existentes,
  // mas o seletor mostra somente exercícios que já têm demonstração disponível.
  const AVAILABLE_CATALOG = CATALOG.filter(exercise => Boolean(exercise.media && (exercise.media.male || exercise.media.female)));
  const AVAILABLE_MUSCLES = MUSCLES.filter(muscle => AVAILABLE_CATALOG.some(exercise => exercise.muscle === muscle));
  const FILTER_GROUPS = ['Todos', ...AVAILABLE_MUSCLES];
  const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const SUPABASE_SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js';
  const LOCAL_PLANS_KEY = 'ep-academy-local-plans-v1';
  const LOCAL_PROFILE_KEY = 'ep-academy-local-profile-v1';
  const CONNECTION_KEY = 'ep-academy-supabase-config-v1';
  const MAX_LOGO_CHARS = 200000;
  const BRAND_DISPLAY_BOTH = 'both';
  const BRAND_DISPLAY_LOGO = 'logo';
  const PREVIEW_THEME_ICONS = {
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5a8.6 8.6 0 1 0 12 12Z"/></svg>'
  };
  const MIN_REPS = 1;
  const MAX_REPS = 999;

  function normalizeBrandDisplay(value, logo) {
    return logo && value === BRAND_DISPLAY_LOGO ? BRAND_DISPLAY_LOGO : BRAND_DISPLAY_BOTH;
  }

  function normalizeLegacyReps(value, fallback = null) {
    if (typeof value === 'number' && Number.isInteger(value) && value >= MIN_REPS && value <= MAX_REPS) return value;
    const match = String(value ?? '').trim().match(/^\d+/);
    if (!match) return fallback;
    const reps = Number(match[0]);
    return Number.isInteger(reps) && reps >= MIN_REPS && reps <= MAX_REPS ? reps : fallback;
  }

  function sanitizeRepsInput(value) {
    const text = String(value ?? '');
    const leadingNumber = text.match(/^\s*(\d+)/);
    return (leadingNumber ? leadingNumber[1] : text.replace(/\D/g, '')).slice(0, 3);
  }

  function isValidReps(value) {
    const text = String(value ?? '').trim();
    if (!/^\d+$/.test(text)) return false;
    const reps = Number(text);
    return Number.isInteger(reps) && reps >= MIN_REPS && reps <= MAX_REPS;
  }

  const topbarEl = document.getElementById('topbar');
  const mainEl = document.getElementById('main');
  const toastEl = document.getElementById('toast');
  const modalRoot = document.getElementById('modalRoot');

  const state = {
    view: 'boot',
    mode: 'local',
    user: null,
    plans: [],
    editing: null,
    dirty: false,
    busy: false,
    catalogUi: { openFor: -1, query: '', muscle: '', scrollTop: 0 },
    published: null,
    modal: null,
    pendingDeleteCode: null,
    profile: null,
    profileDraft: { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH },
    previewTheme: 'light',
    profileOnboarding: false,
    profileError: '',
    authEmail: '',
    authError: '',
    authNotice: '',
    bootError: ''
  };

  let store = null;
  let supabaseClient = null;
  let toastTimer = null;

  // ---------- Helpers ----------
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function normalizeKey(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }

  function uid() {
    return Math.random().toString(36).slice(2, 10);
  }

  function generateCode() {
    let code = 'EP-';
    const values = new Uint32Array(6);
    if (window.crypto?.getRandomValues) window.crypto.getRandomValues(values);
    else for (let i = 0; i < 6; i += 1) values[i] = Math.floor(Math.random() * 0xffffffff);
    for (let i = 0; i < 6; i += 1) code += CODE_ALPHABET[values[i] % CODE_ALPHABET.length];
    return code;
  }

  function payloadSize(plan) {
    try { return new Blob([JSON.stringify(plan)]).size; } catch (error) { return JSON.stringify(plan).length; }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return '—';
    if (bytes < 1024) return `${bytes} B`;
    const kb = bytes / 1024;
    return `${kb.toFixed(kb < 10 ? 1 : 0).replace('.', ',')} KB`;
  }

  function formatDate(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    try {
      return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
    } catch (error) { return date.toLocaleString(); }
  }

  function getInitials(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return 'AC';
    const first = words[0][0] || '';
    const last = words.length > 1 ? words[words.length - 1][0] : '';
    return (first + last).toUpperCase().slice(0, 2) || 'AC';
  }

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  // ---------- Configuração / backends ----------
  function readOverrideConfig() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CONNECTION_KEY) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (error) { return {}; }
  }

  function readConfig() {
    const base = window.EP_ACADEMY_CONFIG || {};
    const override = readOverrideConfig();
    if (override.forceLocal) return { supabaseUrl: '', supabaseAnonKey: '', configured: false, forcedLocal: true };
    const supabaseUrl = String(override.supabaseUrl || base.supabaseUrl || '').trim();
    const supabaseAnonKey = String(override.supabaseAnonKey || base.supabaseAnonKey || '').trim();
    return { supabaseUrl, supabaseAnonKey, configured: Boolean(supabaseUrl && supabaseAnonKey) };
  }

  function readLocalPlans() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LOCAL_PLANS_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) { return []; }
  }

  function writeLocalPlans(plans) {
    try { localStorage.setItem(LOCAL_PLANS_KEY, JSON.stringify(plans)); return true; } catch (error) { return false; }
  }

  function readLocalProfile() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LOCAL_PROFILE_KEY) || 'null');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const logo = String(parsed.logo || '');
      return { name: String(parsed.name || ''), logo, brandDisplay: normalizeBrandDisplay(parsed.brandDisplay, logo), updated_at: parsed.updated_at || null };
    } catch (error) { return null; }
  }

  function writeLocalProfile(profile) {
    try { localStorage.setItem(LOCAL_PROFILE_KEY, JSON.stringify(profile)); return true; } catch (error) { return false; }
  }

  const localStore = {
    mode: 'local',
    async getProfile() {
      return readLocalProfile();
    },
    async saveProfile({ name, logo, brandDisplay }) {
      const normalizedLogo = String(logo || '');
      const profile = {
        name: String(name || '').trim(),
        logo: normalizedLogo,
        brandDisplay: normalizeBrandDisplay(brandDisplay, normalizedLogo),
        updated_at: new Date().toISOString()
      };
      if (!writeLocalProfile(profile)) throw new Error('Não foi possível salvar o perfil neste navegador.');
      return profile;
    },
    async listPlans() {
      return readLocalPlans().sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
    },
    async savePlan({ code, plan, planName, studentName, existing }) {
      const plans = readLocalPlans();
      const now = new Date().toISOString();
      if (existing) {
        const index = plans.findIndex(item => item.code === code);
        if (index < 0) throw new Error('Plano não encontrado neste navegador.');
        plans[index] = { ...plans[index], plan, plan_name: planName, student_name: studentName, version: plan.v, updated_at: now };
        if (!writeLocalPlans(plans)) throw new Error('Não foi possível salvar neste navegador (armazenamento cheio ou bloqueado).');
        return plans[index];
      }
      let candidate = code;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        if (!plans.some(item => item.code === candidate)) break;
        candidate = generateCode();
      }
      if (plans.some(item => item.code === candidate)) throw new Error('Não foi possível gerar um código único. Tente novamente.');
      const row = { code: candidate, plan_name: planName, student_name: studentName, version: plan.v, plan, created_at: now, updated_at: now };
      plans.push(row);
      if (!writeLocalPlans(plans)) throw new Error('Não foi possível salvar neste navegador (armazenamento cheio ou bloqueado).');
      return row;
    },
    async updatePlanBranding({ code, plan, version }) {
      const plans = readLocalPlans();
      const index = plans.findIndex(item => item.code === code);
      if (index < 0) throw new Error('Plano não encontrado neste navegador.');
      plans[index] = { ...plans[index], plan, version, updated_at: new Date().toISOString() };
      if (!writeLocalPlans(plans)) throw new Error('Não foi possível atualizar o plano neste navegador.');
      return plans[index];
    },
    async deletePlan(code) {
      const plans = readLocalPlans().filter(item => item.code !== code);
      if (!writeLocalPlans(plans)) throw new Error('Não foi possível excluir neste navegador.');
    }
  };

  function translateError(error) {
    const message = String(error?.message || error || '').trim();
    const lower = message.toLowerCase();
    if (lower.includes('invalid login credentials')) return 'E-mail ou senha inválidos.';
    if (lower.includes('email not confirmed')) return 'Confirme seu e-mail antes de entrar.';
    if (lower.includes('user already registered') || lower.includes('already been registered')) return 'Este e-mail já tem uma conta. Use "Entrar".';
    if (lower.includes('password should be at least') || lower.includes('password is too short')) return 'A senha precisa ter pelo menos 6 caracteres.';
    if (lower.includes('unable to validate email address') || lower.includes('invalid email')) return 'Digite um e-mail válido.';
    if (lower.includes('rate limit') || lower.includes('too many requests')) return 'Muitas tentativas. Aguarde alguns instantes e tente de novo.';
    if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('load failed')) return 'Sem conexão com o Supabase. Verifique a internet e a URL do projeto.';
    if (lower.includes('row-level security') || lower.includes('permission denied')) return 'Sua conta não tem permissão para esta ação. Confira as políticas do Supabase.';
    if (lower.includes('academy_profiles') && lower.includes('does not exist')) return 'A tabela academy_profiles não existe. Rode o arquivo supabase/schema.sql atualizado no seu projeto.';
    if (lower.includes('brand_display')) return 'A coluna brand_display não existe em academy_profiles. Rode o arquivo supabase/schema.sql atualizado no seu projeto.';
    if (lower.includes('student_name')) return 'A coluna student_name não existe em academy_plans. Rode o arquivo supabase/schema.sql atualizado no seu projeto.';
    if (lower.includes('relation') && lower.includes('does not exist')) return 'A tabela academy_plans não existe. Rode o arquivo supabase/schema.sql no seu projeto.';
    if (lower.includes('function') && lower.includes('does not exist')) return 'A função academy_get_plan não existe. Rode o arquivo supabase/schema.sql no seu projeto.';
    return message || 'Não foi possível concluir a operação.';
  }

  function createSupabaseStore(client) {
    return {
      mode: 'supabase',
      async getProfile() {
        if (!state.user?.id) throw new Error('Sua sessão expirou. Entre novamente.');
        const { data, error } = await client
          .from('academy_profiles')
          .select('name, logo, brand_display, updated_at')
          .eq('owner_id', state.user.id)
          .maybeSingle();
        if (error) throw new Error(translateError(error));
        if (!data) return null;
        const logo = String(data.logo || '');
        return { name: data.name || '', logo, brandDisplay: normalizeBrandDisplay(data.brand_display, logo), updated_at: data.updated_at || null };
      },
      async saveProfile({ name, logo, brandDisplay }) {
        if (!state.user?.id) throw new Error('Sua sessão expirou. Entre novamente.');
        const normalizedLogo = logo || null;
        const normalizedBrandDisplay = normalizeBrandDisplay(brandDisplay, normalizedLogo);
        const { data, error } = await client
          .from('academy_profiles')
          .upsert({
            owner_id: state.user.id,
            name: String(name || '').trim(),
            logo: normalizedLogo,
            brand_display: normalizedBrandDisplay,
            updated_at: new Date().toISOString()
          }, { onConflict: 'owner_id' })
          .select('name, logo, brand_display, updated_at')
          .single();
        if (error) throw new Error(translateError(error));
        const logoValue = String(data.logo || '');
        return { name: data.name || '', logo: logoValue, brandDisplay: normalizeBrandDisplay(data.brand_display, logoValue), updated_at: data.updated_at || null };
      },
      async listPlans() {
        const { data, error } = await client
          .from('academy_plans')
          .select('code, plan_name, student_name, version, plan, created_at, updated_at')
          .order('updated_at', { ascending: false });
        if (error) throw new Error(translateError(error));
        return data || [];
      },
      async savePlan({ code, plan, planName, studentName, existing }) {
        if (!state.user?.id) throw new Error('Sua sessão expirou. Entre novamente.');
        const ownerId = state.user.id;
        if (existing) {
          const { data, error } = await client
            .from('academy_plans')
            .update({ plan, plan_name: planName, student_name: studentName, version: plan.v, updated_at: new Date().toISOString() })
            .eq('code', code)
            .eq('owner_id', ownerId)
            .select('code, plan_name, student_name, version, plan, created_at, updated_at')
            .single();
          if (error) throw new Error(translateError(error));
          return data;
        }
        let candidate = code;
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const { data, error } = await client
            .from('academy_plans')
            .insert([{ code: candidate, owner_id: ownerId, plan_name: planName, student_name: studentName, version: plan.v, plan }])
            .select('code, plan_name, student_name, version, plan, created_at, updated_at')
            .single();
          if (!error) return data;
          if (String(error.code) === '23505') { candidate = generateCode(); continue; }
          throw new Error(translateError(error));
        }
        throw new Error('Não foi possível gerar um código único. Tente novamente.');
      },
      async updatePlanBranding({ code, plan, version }) {
        if (!state.user?.id) throw new Error('Sua sessão expirou. Entre novamente.');
        const { data, error } = await client
          .from('academy_plans')
          .update({ plan, version })
          .eq('code', code)
          .eq('owner_id', state.user.id)
          .select('code, plan_name, student_name, version, plan, created_at, updated_at')
          .single();
        if (error) throw new Error(translateError(error));
        return data;
      },
      async deletePlan(code) {
        if (!state.user?.id) throw new Error('Sua sessão expirou. Entre novamente.');
        const { error } = await client.from('academy_plans').delete().eq('code', code).eq('owner_id', state.user.id);
        if (error) throw new Error(translateError(error));
      }
    };
  }

  let sdkPromise = null;
  function loadSupabaseSdk() {
    if (window.supabase && typeof window.supabase.createClient === 'function') return Promise.resolve(window.supabase);
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = SUPABASE_SDK_URL;
      script.async = true;
      script.onload = () => {
        if (window.supabase && typeof window.supabase.createClient === 'function') resolve(window.supabase);
        else { sdkPromise = null; reject(new Error('A biblioteca do Supabase foi carregada, mas não ficou disponível.')); }
      };
      script.onerror = () => { sdkPromise = null; reject(new Error('Não foi possível carregar a biblioteca do Supabase. Verifique a internet e recarregue a página.')); };
      document.head.appendChild(script);
    });
    return sdkPromise;
  }

  // ---------- Boot / auth ----------
  async function boot() {
    state.bootError = '';
    state.authError = '';
    state.authNotice = '';
    state.authEmail = '';
    state.user = null;
    state.profile = null;
    state.profileDraft = { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH };
    state.profileOnboarding = false;
    state.profileError = '';
    state.plans = [];
    state.editing = null;
    state.published = null;
    state.dirty = false;
    state.busy = false;
    state.modal = null;
    state.view = 'boot';
    render();

    const config = readConfig();
    if (!config.configured) {
      state.mode = 'local';
      store = localStore;
      supabaseClient = null;
      try {
        await loadPlans();
        state.profile = await store.getProfile();
        if (!state.profile) {
          state.profile = { name: 'Minha Academia', logo: '', brandDisplay: BRAND_DISPLAY_BOTH, updated_at: null };
          await store.saveProfile(state.profile);
        } else {
          await syncProfileOnLoad();
        }
      } catch (error) { state.plans = []; }
      state.view = 'dashboard';
      render();
      return;
    }

    try {
      const sdk = await loadSupabaseSdk();
      supabaseClient = sdk.createClient(config.supabaseUrl, config.supabaseAnonKey);
      store = createSupabaseStore(supabaseClient);
      state.mode = 'supabase';
      const { data, error } = await supabaseClient.auth.getSession();
      if (error) throw error;
      state.user = data?.session?.user || null;
      supabaseClient.auth.onAuthStateChange((event, session) => {
        const user = session?.user || null;
        const changed = (user?.id || null) !== (state.user?.id || null);
        if (!changed) return;
        state.user = user;
        setTimeout(() => {
          if (user) enterApp();
          else { state.view = 'auth'; state.editing = null; state.published = null; state.plans = []; render(); }
        }, 0);
      });
      if (state.user) await enterApp();
      else { state.view = 'auth'; render(); }
    } catch (error) {
      state.mode = 'error';
      state.bootError = translateError(error);
      state.view = 'boot-error';
      render();
    }
  }

  async function loadPlans() {
    state.plans = await store.listPlans();
  }

  async function enterApp() {
    state.authError = '';
    state.authNotice = '';
    try {
      await loadPlans();
      state.profile = await store.getProfile();
      state.editing = null;
      state.published = null;
      state.dirty = false;
      state.busy = false;
      state.profileError = '';
      let syncResult = { updated: 0, failed: false };
      if (!state.profile) {
        state.profileDraft = { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH };
        state.profileOnboarding = true;
        state.view = 'profile';
      } else {
        state.profileOnboarding = false;
        state.view = 'dashboard';
        syncResult = await syncProfileOnLoad();
      }
      render();
      window.scrollTo(0, 0);
      if (syncResult.failed) showToast('Não foi possível atualizar a identidade em todos os planos. Salve o perfil novamente.');
      else if (syncResult.updated > 0) showToast(`Identidade da academia atualizada em ${syncResult.updated} ${syncResult.updated === 1 ? 'plano' : 'planos'}`);
    } catch (error) {
      state.bootError = translateError(error);
      state.view = 'boot-error';
      render();
    }
  }

  function setAuthBusy(on) {
    state.busy = on;
    mainEl.querySelectorAll('[data-auth-btn]').forEach(button => { button.disabled = on; });
    const submit = mainEl.querySelector('[data-auth-submit]');
    if (submit) submit.textContent = on ? 'Aguarde…' : 'Entrar';
  }

  async function handleSignIn() {
    if (state.busy) return;
    const email = (document.getElementById('authEmail')?.value || '').trim();
    const password = document.getElementById('authPassword')?.value || '';
    state.authEmail = email;
    if (!email || !password) { state.authError = 'Informe e-mail e senha.'; state.authNotice = ''; render(); return; }
    if (!supabaseClient) { state.authError = 'Supabase não configurado.'; render(); return; }
    state.authError = '';
    state.authNotice = '';
    setAuthBusy(true);
    try {
      const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw error;
      state.user = data.user;
      state.busy = false;
      await enterApp();
    } catch (error) {
      state.busy = false;
      state.authError = translateError(error);
      render();
    }
  }

  async function handleSignUp() {
    if (state.busy) return;
    const email = (document.getElementById('authEmail')?.value || '').trim();
    const password = document.getElementById('authPassword')?.value || '';
    state.authEmail = email;
    if (!email || !password) { state.authError = 'Informe e-mail e senha para criar a conta.'; state.authNotice = ''; render(); return; }
    if (password.length < 6) { state.authError = 'A senha precisa ter pelo menos 6 caracteres.'; state.authNotice = ''; render(); return; }
    if (!supabaseClient) { state.authError = 'Supabase não configurado.'; render(); return; }
    state.authError = '';
    state.authNotice = '';
    setAuthBusy(true);
    try {
      const { data, error } = await supabaseClient.auth.signUp({ email, password });
      if (error) throw error;
      if (data.session && data.user) {
        state.user = data.user;
        state.busy = false;
        await enterApp();
      } else {
        state.busy = false;
        state.authNotice = 'Conta criada! Confirme pelo e-mail enviado e depois entre com sua senha.';
        render();
      }
    } catch (error) {
      state.busy = false;
      state.authError = translateError(error);
      render();
    }
  }

  async function handleSignOut() {
    try { if (supabaseClient) await supabaseClient.auth.signOut(); } catch (error) { /* ignore */ }
    state.user = null;
    state.profile = null;
    state.profileDraft = { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH };
    state.profileOnboarding = false;
    state.profileError = '';
    state.plans = [];
    state.editing = null;
    state.published = null;
    state.view = 'auth';
    render();
  }

  function startProfileEdit() {
    const logo = state.profile?.logo || '';
    state.profileDraft = { name: state.profile?.name || '', logo, brandDisplay: normalizeBrandDisplay(state.profile?.brandDisplay, logo) };
    state.profileOnboarding = false;
    state.profileError = '';
    state.view = 'profile';
    render();
    window.scrollTo(0, 0);
  }

  async function syncProfileOnLoad() {
    const result = { updated: 0, failed: false };
    if (!state.profile || !Array.isArray(state.plans) || state.plans.length === 0) return result;
    try {
      result.updated = await syncProfileToPlans(state.profile);
      if (result.updated > 0) await loadPlans();
    } catch (error) {
      result.failed = true;
      console.warn('Não foi possível sincronizar automaticamente a identidade da academia:', error);
      try { await loadPlans(); } catch (loadError) { console.warn('Não foi possível recarregar os planos:', loadError); }
    }
    return result;
  }

  async function syncProfileToPlans(profile) {
    const rows = Array.isArray(state.plans) ? [...state.plans] : [];
    const academyName = String(profile?.name || '').trim();
    const academyLogo = String(profile?.logo || '');
    const brandDisplay = normalizeBrandDisplay(profile?.brandDisplay, academyLogo);
    let updated = 0;
    for (const row of rows) {
      const current = row.plan && typeof row.plan === 'object' ? row.plan : null;
      if (!current) continue;
      const currentLogo = String(current.l || '');
      const currentBrandDisplay = normalizeBrandDisplay(current.b, currentLogo);
      if (String(current.a || '') === academyName && currentLogo === academyLogo && currentBrandDisplay === brandDisplay) continue;
      const next = { ...current, a: academyName };
      if (academyLogo) next.l = academyLogo;
      else delete next.l;
      if (brandDisplay === BRAND_DISPLAY_LOGO) next.b = BRAND_DISPLAY_LOGO;
      else delete next.b;
      const version = (Number(current.v ?? row.version) || 1) + 1;
      next.v = version;
      await store.updatePlanBranding({ code: row.code, plan: next, version });
      updated += 1;
    }
    return updated;
  }

  async function saveProfileFromForm() {
    if (state.busy) return;
    const name = String(state.profileDraft?.name || document.getElementById('profileNameInput')?.value || '').trim();
    const logo = String(state.profileDraft?.logo || '');
    const requestedBrandDisplay = state.profileDraft?.brandDisplay === BRAND_DISPLAY_LOGO ? BRAND_DISPLAY_LOGO : BRAND_DISPLAY_BOTH;
    if (!name) { state.profileError = 'Informe o nome da academia.'; render(); return; }
    if (name.length > 80) { state.profileError = 'O nome da academia pode ter no máximo 80 caracteres.'; render(); return; }
    if (logo.length > MAX_LOGO_CHARS) { state.profileError = 'O logo ficou grande demais. Envie uma imagem menor.'; render(); return; }
    if (requestedBrandDisplay === BRAND_DISPLAY_LOGO && !logo) { state.profileError = 'Envie um logo para escolher exibir apenas o logo.'; render(); return; }
    const brandDisplay = normalizeBrandDisplay(requestedBrandDisplay, logo);
    state.profileError = '';
    state.busy = true;
    render();
    try {
      const saved = await store.saveProfile({ name, logo, brandDisplay });
      state.profile = saved;
      let syncedPlans = 0;
      let syncFailed = false;
      try {
        syncedPlans = await syncProfileToPlans(saved);
      } catch (error) {
        syncFailed = true;
        console.warn('Não foi possível atualizar todos os planos com a nova identidade:', error);
      }
      try { await loadPlans(); } catch (error) { console.warn('Não foi possível recarregar os planos:', error); }
      state.profileOnboarding = false;
      state.busy = false;
      const savedLogo = saved.logo || '';
      state.profileDraft = { name: saved.name || name, logo: savedLogo, brandDisplay: normalizeBrandDisplay(saved.brandDisplay, savedLogo) };
      state.view = 'dashboard';
      render();
      window.scrollTo(0, 0);
      if (syncFailed) showToast('Perfil salvo, mas não foi possível atualizar todos os planos. Edite e republique os afetados.');
      else if (syncedPlans > 0) showToast(`Perfil salvo e identidade atualizada em ${syncedPlans} ${syncedPlans === 1 ? 'plano' : 'planos'}`);
      else showToast(state.mode === 'local' ? 'Perfil da academia salvo' : 'Academia cadastrada com sucesso');
    } catch (error) {
      state.busy = false;
      state.profileError = translateError(error);
      render();
    }
  }

  // ---------- Payload ----------
  function blankDraft() {
    return {
      studentName: '',
      planName: '',
      workouts: [{ key: uid(), name: 'Treino A', exercises: [] }]
    };
  }

  function buildPlanPayload(draft, version, profile = state.profile || {}) {
    const studentName = String(draft.studentName || '').trim();
    const planName = String(draft.planName || '').trim() || (studentName ? `Plano de ${studentName}` : 'Plano de treino');
    const academyName = String(profile?.name || draft.academyName || '').trim();
    const academyLogo = profile?.logo || draft.academyLogo || '';
    const brandDisplay = normalizeBrandDisplay(profile?.brandDisplay, academyLogo);
    const plan = { v: version, p: planName, s: studentName, a: academyName };
    if (academyLogo) plan.l = academyLogo;
    if (brandDisplay === BRAND_DISPLAY_LOGO) plan.b = BRAND_DISPLAY_LOGO;
    plan.w = (draft.workouts || []).map(workout => {
      const item = { n: String(workout.name || '').trim() };
      item.e = (workout.exercises || []).map(exercise => [
        exercise.id,
        Number(exercise.sets),
        Number(String(exercise.reps ?? '').trim()),
        exercise.load === '' || exercise.load == null ? null : Number(exercise.load)
      ]);
      return item;
    });
    return plan;
  }

  function stripVersion(plan) {
    if (!plan || typeof plan !== 'object') return {};
    const copy = { ...plan };
    delete copy.v;
    return copy;
  }

  function planStats(plan) {
    const workouts = Array.isArray(plan?.w) ? plan.w : [];
    const exercises = workouts.reduce((sum, workout) => sum + (Array.isArray(workout?.e) ? workout.e.length : 0), 0);
    return { workouts: workouts.length, exercises };
  }

  function validateDraft(draft) {
    const errors = [];
    const academyName = String(state.profile?.name || draft.academyName || '').trim();
    const studentName = String(draft.studentName || '').trim();
    const planName = String(draft.planName || '').trim();
    if (!academyName) errors.push('Cadastre o nome da academia no perfil antes de publicar.');
    if (academyName.length > 80) errors.push('O nome da academia pode ter no máximo 80 caracteres.');
    if (!studentName) errors.push('Informe o nome do aluno.');
    if (studentName.length > 80) errors.push('O nome do aluno pode ter no máximo 80 caracteres.');
    if (planName.length > 80) errors.push('O nome do plano pode ter no máximo 80 caracteres.');
    if (!Array.isArray(draft.workouts) || draft.workouts.length === 0) { errors.push('Adicione pelo menos um treino.'); return errors; }
    if (draft.workouts.length > 26) errors.push('O plano pode ter no máximo 26 treinos.');
    draft.workouts.forEach((workout, index) => {
      const label = `Treino ${String.fromCharCode(65 + index)}`;
      if (!String(workout.name || '').trim()) errors.push(`${label}: dê um nome para o treino.`);
      if (String(workout.name || '').trim().length > 40) errors.push(`${label}: o nome do treino pode ter no máximo 40 caracteres.`);
      if (!Array.isArray(workout.exercises) || workout.exercises.length === 0) {
        errors.push(`${label}: adicione pelo menos um exercício.`);
        return;
      }
      workout.exercises.forEach(exercise => {
        const catalogEntry = CATALOG_BY_ID.get(exercise.id);
        const name = catalogEntry?.name || exercise.name || exercise.id;
        if (!catalogEntry) errors.push(`${name}: exercício não faz parte do catálogo de 95 exercícios.`);
        const sets = Number(exercise.sets);
        if (!Number.isInteger(sets) || sets < 1 || sets > 20) errors.push(`${name}: séries devem ser um número inteiro de 1 a 20.`);
        if (!isValidReps(exercise.reps)) errors.push(`${name}: ${catalogEntry?.repsUnit === 's' ? 'os segundos' : 'as repetições'} devem ser um número inteiro de ${MIN_REPS} a ${MAX_REPS}.`);
        if (exercise.load !== '' && exercise.load != null && String(exercise.load).trim() !== '') {
          const load = Number(exercise.load);
          if (!Number.isFinite(load) || load < 0 || load > 5000) errors.push(`${name}: carga inicial inválida (use de 0 a 5000 kg).`);
        }
      });
    });
    if (state.profile?.logo && String(state.profile.logo).length > MAX_LOGO_CHARS) errors.push('O logo ficou grande demais. Envie uma imagem menor no perfil da academia.');
    if (state.profile?.brandDisplay === BRAND_DISPLAY_LOGO && !state.profile?.logo) errors.push('Envie um logo no perfil da academia para usar a exibição apenas com o logo.');
    return errors;
  }

  async function publishCurrent() {
    if (state.busy || !state.editing) return;
    const editing = state.editing;
    const draft = editing.draft;
    const errors = validateDraft(draft);
    if (errors.length) {
      state.modal = {
        title: 'Revise o plano antes de publicar',
        items: errors,
        actions: [{ label: 'Voltar e editar', action: 'close-modal', style: 'primary' }]
      };
      renderModal();
      const first = modalRoot.querySelector('.modal-card');
      first?.querySelector('[data-action="close-modal"]')?.focus();
      return;
    }
    state.busy = true;
    render();
    try {
      let version;
      if (editing.code) {
        const next = buildPlanPayload(draft, editing.version);
        const changed = JSON.stringify(stripVersion(next)) !== JSON.stringify(stripVersion(editing.existingPlan || {}));
        version = changed ? editing.version + 1 : editing.version;
      } else {
        version = 1;
      }
      const plan = buildPlanPayload(draft, version);
      const saved = await store.savePlan({
        code: editing.code || generateCode(),
        plan,
        planName: plan.p,
        studentName: plan.s,
        existing: Boolean(editing.code)
      });
      await loadPlans();
      state.published = {
        code: saved.code,
        version: Number(saved.version) || version,
        plan: saved.plan || plan,
        wasEdit: Boolean(editing.code),
        bytes: payloadSize(saved.plan || plan)
      };
      state.editing = null;
      state.busy = false;
      state.dirty = false;
      state.view = 'published';
      render();
      window.scrollTo(0, 0);
    } catch (error) {
      state.busy = false;
      state.modal = {
        title: 'Não foi possível publicar',
        message: translateError(error),
        actions: [{ label: 'Fechar', action: 'close-modal', style: 'primary' }]
      };
      render();
    }
  }

  function startNewPlan() {
    state.editing = { code: null, version: 0, draft: blankDraft(), existingPlan: null };
    state.dirty = false;
    state.catalogUi = { openFor: -1, query: '', muscle: '', scrollTop: 0 };
    state.view = 'editor';
    render();
    window.scrollTo(0, 0);
  }

  function editPlan(code) {
    const row = state.plans.find(item => item.code === code);
    if (!row) { showToast('Plano não encontrado.'); return; }
    const payload = row.plan && typeof row.plan === 'object' ? row.plan : {};
    const draft = {
      studentName: payload.s || row.student_name || '',
      planName: payload.p || row.plan_name || '',
      workouts: (Array.isArray(payload.w) ? payload.w : []).map(workout => ({
        key: uid(),
        name: workout.n || 'Treino',
        exercises: (Array.isArray(workout.e) ? workout.e : []).map(entry => {
          const tuple = Array.isArray(entry) ? entry : [entry?.id, entry?.sets, entry?.reps, entry?.load];
          const [id, sets, reps, load] = tuple;
          const catalogEntry = CATALOG_BY_ID.get(id);
          return {
            id: catalogEntry ? catalogEntry.id : id,
            name: catalogEntry?.name || String(id || 'Exercício'),
            sets: String(sets ?? catalogEntry?.sets ?? 3),
            reps: String(normalizeLegacyReps(reps ?? catalogEntry?.reps, 10)),
            load: load == null ? '' : String(load)
          };
        })
      }))
    };
    if (draft.workouts.length === 0) draft.workouts.push({ key: uid(), name: 'Treino A', exercises: [] });
    state.editing = { code: row.code, version: Number(row.version) || 1, draft, existingPlan: payload };
    state.dirty = false;
    state.catalogUi = { openFor: -1, query: '', muscle: '', scrollTop: 0 };
    state.view = 'editor';
    render();
    window.scrollTo(0, 0);
  }

  function goDashboard() {
    state.view = 'dashboard';
    state.editing = null;
    state.published = null;
    state.dirty = false;
    state.modal = null;
    render();
    window.scrollTo(0, 0);
  }

  // ---------- Modais ----------
  function openModal(modal) {
    state.modal = modal;
    renderModal();
    modalRoot.querySelector('.modal-card button, .modal-card input, .modal-card textarea')?.focus();
  }

  function closeModal() {
    state.modal = null;
    renderModal();
  }

  function renderModal() {
    if (!modalRoot) return;
    const modal = state.modal;
    if (!modal) { modalRoot.innerHTML = ''; return; }
    const actions = (modal.actions || []).map(action => {
      const cls = action.style === 'primary' ? 'primary' : action.style === 'danger' ? 'primary danger-button' : 'ghost-button';
      return `<button type="button" class="${cls}" data-action="${escapeHtml(action.action)}">${escapeHtml(action.label)}</button>`;
    }).join('');
    modalRoot.innerHTML = `<div class="modal-backdrop" data-modal-backdrop>
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
        <h2 id="modalTitle">${escapeHtml(modal.title || '')}</h2>
        ${modal.description ? `<p class="modal-desc">${escapeHtml(modal.description)}</p>` : ''}
        ${modal.message ? `<p class="modal-desc">${escapeHtml(modal.message)}</p>` : ''}
        ${modal.items ? `<ul class="modal-list">${modal.items.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : ''}
        ${modal.fieldsHtml || ''}
        <div class="modal-actions">${actions}</div>
      </div>
    </div>`;
  }

  function openConnectionModal() {
    const override = readOverrideConfig();
    const fieldsHtml = `<div class="modal-fields">
      <label class="field"><span>Project URL</span><input id="connUrl" type="url" inputmode="url" autocomplete="off" placeholder="https://seuprojeto.supabase.co" value="${escapeHtml(override.supabaseUrl || '')}"></label>
      <label class="field"><span>Chave anon (public)</span><textarea id="connKey" rows="3" autocomplete="off" spellcheck="false" placeholder="eyJhbGciOiJIUzI1NiIs...">${escapeHtml(override.supabaseAnonKey || '')}</textarea></label>
      <p class="field-hint">Use somente a chave <strong>anon public</strong> do projeto. Nunca coloque a chave <strong>service_role</strong> aqui. Ao conectar, o painel passa a exigir login por e-mail e senha.</p>
    </div>`;
    state.modal = {
      title: 'Conectar ao Supabase',
      description: 'Os dados ficam nas Configurações do projeto Supabase → API. Rode antes o arquivo supabase/schema.sql no SQL Editor.',
      fieldsHtml,
      actions: [
        { label: 'Cancelar', action: 'close-modal', style: 'ghost' },
        ...(override.supabaseUrl || override.supabaseAnonKey ? [{ label: 'Voltar ao modo demonstração', action: 'reset-connection', style: 'ghost' }] : []),
        { label: 'Salvar e conectar', action: 'save-connection', style: 'primary' }
      ]
    };
    renderModal();
    document.getElementById('connUrl')?.focus();
  }

  // ---------- Render geral ----------
  function render() {
    renderTopbar();
    if (state.view === 'auth') mainEl.innerHTML = renderAuthView();
    else if (state.view === 'profile') mainEl.innerHTML = renderProfileView();
    else if (state.view === 'dashboard') mainEl.innerHTML = renderDashboardView();
    else if (state.view === 'editor') mainEl.innerHTML = renderEditorView();
    else if (state.view === 'published') mainEl.innerHTML = renderPublishedView();
    else if (state.view === 'boot-error') mainEl.innerHTML = renderBootErrorView();
    else mainEl.innerHTML = '<div class="boot">Carregando painel…</div>';
    renderModal();
    if (state.view === 'editor') afterEditorRender();
  }

  function renderTopbar() {
    const brand = `<button type="button" class="brand" data-action="go-home" aria-label="EP Workout — voltar ao início do painel">
      <span class="brand-mark">EP</span>
      <span class="brand-text"><strong>EP WORKOUT</strong><span>Painel da academia</span></span>
    </button>`;
    let right = '';
    const inApp = !['auth', 'boot', 'boot-error'].includes(state.view);
    if (inApp && state.mode === 'local') {
      right += '<button type="button" class="mode-chip demo" data-action="open-connection" title="Conectar ao Supabase">● Modo demonstração</button>';
    } else if (inApp && state.mode === 'supabase') {
      right += `<span class="mode-chip live">● Supabase conectado</span>${state.user?.email ? `<span class="user-email" title="${escapeHtml(state.user.email)}">${escapeHtml(state.user.email)}</span>` : ''}<button type="button" class="ghost-button small" data-action="sign-out">Sair</button>`;
    }
    topbarEl.innerHTML = `${brand}<div class="topbar-right">${right}</div>`;
  }

  // ---------- Autenticação ----------
  function renderAuthView() {
    return `<section class="auth-page">
      <div class="auth-card">
        <div class="auth-brand"><span class="brand-mark">EP</span><div><strong>EP WORKOUT</strong><span>Painel da academia</span></div></div>
        <h1>Entrar no painel</h1>
        <p class="auth-sub">Use o e-mail e a senha da conta da sua academia para montar e publicar treinos.</p>
        ${state.authNotice ? `<p class="auth-notice" role="status">${escapeHtml(state.authNotice)}</p>` : ''}
        <form id="authForm" novalidate>
          <label class="field"><span>E-mail</span><input id="authEmail" type="email" autocomplete="email" inputmode="email" placeholder="academia@exemplo.com" value="${escapeHtml(state.authEmail || '')}"></label>
          <label class="field"><span>Senha</span><input id="authPassword" type="password" autocomplete="current-password" placeholder="Mínimo de 6 caracteres"></label>
          ${state.authError ? `<p class="auth-error" role="alert">${escapeHtml(state.authError)}</p>` : ''}
          <button type="submit" class="primary wide" data-auth-submit data-auth-btn ${state.busy ? 'disabled' : ''}>${state.busy ? 'Aguarde…' : 'Entrar'}</button>
          <button type="button" class="ghost-button wide" data-action="auth-sign-up" data-auth-btn ${state.busy ? 'disabled' : ''}>Criar conta da academia</button>
        </form>
        <button type="button" class="link-button" data-action="open-connection">Configurar Supabase / voltar ao modo demonstração</button>
        <p class="auth-foot">No primeiro acesso você cadastra o nome e o logo da academia. O aluno não cria conta no painel: ele só digita o código do treino dentro do app.</p>
      </div>
    </section>`;
  }

  function renderLogoMark(name, logo) {
    if (logo) return `<img src="${escapeHtml(logo)}" alt="">`;
    return escapeHtml(getInitials(name));
  }

  function renderBrandDisplayOptions(draft) {
    const hasLogo = Boolean(draft.logo);
    const mode = normalizeBrandDisplay(draft.brandDisplay, draft.logo);
    const option = (value, title, description) => {
      const selected = mode === value;
      const unavailable = value === BRAND_DISPLAY_LOGO && !hasLogo;
      return `<label class="brand-display-option${selected ? ' selected' : ''}${unavailable ? ' unavailable' : ''}">
        <input type="radio" name="profileBrandDisplay" value="${value}" ${selected ? 'checked' : ''} ${unavailable ? 'disabled' : ''}>
        <span class="brand-display-option-copy"><strong>${title}</strong><small>${description}</small></span>
      </label>`;
    };
    return `<fieldset class="brand-display-fieldset">
      <legend>Como exibir no app</legend>
      <div class="brand-display-options">
        ${option(BRAND_DISPLAY_BOTH, 'Logo e nome', 'Mostra o logo ao lado do nome da academia.')}
        ${option(BRAND_DISPLAY_LOGO, 'Apenas o logo', hasLogo ? 'Mostra somente a imagem, sem o nome ao lado.' : 'Envie um logo para liberar esta opção.')}
      </div>
    </fieldset>`;
  }

  function renderAppHeaderPreview(branding) {
    const name = String(branding?.name || '').trim();
    const logo = String(branding?.logo || '');
    const mode = normalizeBrandDisplay(branding?.brandDisplay, logo);
    const logoOnly = mode === BRAND_DISPLAY_LOGO;
    const summary = logoOnly ? 'Apenas o logo' : logo ? 'Logo e nome' : 'Iniciais e nome';
    const hint = logoOnly
      ? 'No cabeçalho do app, somente o logo aparece ao lado do botão de tema.'
      : logo ? 'No cabeçalho do app, o logo aparece ao lado do nome da academia.'
        : 'Sem logo, o app mostra as iniciais e o nome da academia.';
    const dark = state.previewTheme === 'dark';
    const nextThemeLabel = dark ? 'Ver no tema claro' : 'Ver no tema escuro';
    return `<div class="app-header-preview" data-preview-theme="${dark ? 'dark' : 'light'}">
      <div class="app-header-preview-top">
        <span class="app-header-preview-label">Prévia no app</span>
        <span class="app-header-preview-mode">${summary}</span>
      </div>
      <div class="app-header-mock">
        <div class="app-brand${logoOnly ? ' logo-only' : ''}" role="img" aria-label="Cabeçalho do app com ${escapeHtml(summary.toLowerCase())}">
          <span class="app-header-logo">${renderLogoMark(name, logo)}</span>
          ${logoOnly ? '' : `<strong class="app-header-name">${escapeHtml(name || 'Nome da academia')}</strong>`}
        </div>
        <button type="button" class="app-header-theme" data-action="toggle-preview-theme" aria-label="Alternar tema da prévia" aria-pressed="${dark}" title="${nextThemeLabel}" data-preview-theme-toggle>${dark ? PREVIEW_THEME_ICONS.sun : PREVIEW_THEME_ICONS.moon}</button>
      </div>
      <p class="app-header-preview-hint">${hint} Use o botão de tema para alternar a prévia entre claro e escuro.</p>
    </div>`;
  }

  function renderProfileView() {
    const draft = state.profileDraft || { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH };
    const previewDraft = { name: draft.name || '', logo: draft.logo || '', brandDisplay: normalizeBrandDisplay(draft.brandDisplay, draft.logo) };
    const onboarding = state.profileOnboarding;
    const email = state.user?.email || '';
    return `<section class="profile-page">
      <div class="profile-card">
        <div class="auth-brand"><span class="brand-mark">EP</span><div><strong>EP WORKOUT</strong><span>Perfil da academia</span></div></div>
        <p class="kicker">${onboarding ? 'Primeiro acesso' : 'Perfil da academia'}</p>
        <h1>${onboarding ? 'Cadastre sua academia' : 'Editar academia'}</h1>
        <p class="auth-sub">Escolha como sua academia aparece no cabeçalho do app. A prévia abaixo mostra o resultado quando um treino publicado por você é ativado.</p>
        <form id="profileForm" novalidate>
          <label class="field"><span>Nome da academia</span>
            <input id="profileNameInput" data-profile-field="name" type="text" maxlength="80" value="${escapeHtml(draft.name)}" placeholder="Ex.: Academia Central" autocomplete="organization">
          </label>
          <div class="logo-row">
            <div class="logo-preview" id="profileLogoPreview">${renderLogoMark(draft.name, draft.logo)}</div>
            <div class="logo-copy">
              <strong>Logo da academia</strong>
              <p>Opcional. Sem logo, usamos as iniciais do nome. A imagem é reduzida e embutida nos planos para funcionar offline no app.</p>
              <div class="logo-actions">
                <button type="button" class="ghost-button small" data-action="choose-logo">Enviar imagem</button>
                <button type="button" class="ghost-button small" data-action="remove-logo" ${draft.logo ? '' : 'hidden'}>Remover logo</button>
              </div>
            </div>
            <input id="logoInput" class="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" tabindex="-1" aria-hidden="true">
          </div>
          ${renderBrandDisplayOptions(previewDraft)}
          <div id="profileAppHeaderPreview">${renderAppHeaderPreview(previewDraft)}</div>
          ${state.profileError ? `<p class="auth-error" role="alert">${escapeHtml(state.profileError)}</p>` : ''}
          <div class="profile-actions">
            ${onboarding ? '' : '<button type="button" class="ghost-button" data-action="back-dashboard">Cancelar</button>'}
            <button type="submit" class="primary" data-profile-submit ${state.busy ? 'disabled' : ''}>${state.busy ? 'Salvando…' : onboarding ? 'Cadastrar academia' : 'Salvar alterações'}</button>
          </div>
        </form>
        ${onboarding && email ? `<p class="auth-foot">Conta: ${escapeHtml(email)}</p>` : ''}
      </div>
    </section>`;
  }

  // ---------- Dashboard ----------
  function renderDashboardView() {
    const totalExercises = state.plans.reduce((sum, row) => sum + planStats(row.plan).exercises, 0);
    const profileName = state.profile?.name || 'Minha academia';
    const demoNotice = state.mode === 'local' ? `<div class="notice info">
      <div><strong>Modo demonstração</strong><p>Os dados ficam salvos somente neste navegador e os códigos ainda não são enviados ao app. Conecte o Supabase para ativar o login real e publicar de verdade.</p></div>
      <div class="notice-actions"><button type="button" class="ghost-button small" data-action="open-connection">Conectar Supabase</button></div>
    </div>` : '';
    const content = state.plans.length
      ? `<div class="plan-grid">${state.plans.map(renderPlanCard).join('')}</div>`
      : `<div class="empty-state">
          <span class="empty-icon" aria-hidden="true">＋</span>
          <h2>Nenhum aluno cadastrado ainda</h2>
          <p>Cadastre o primeiro aluno, monte os treinos com o catálogo e gere o código para o aluno importar no app.</p>
          <button type="button" class="primary" data-action="new-plan">Cadastrar primeiro aluno</button>
        </div>`;
    return `<section class="page">
      <div class="page-head">
        <div>
          <p class="kicker">Painel da academia</p>
          <div class="academy-title">
            <span class="academy-mark">${renderLogoMark(profileName, state.profile?.logo)}</span>
            <div>
              <h1>${escapeHtml(profileName)}</h1>
              <p class="page-sub">Cadastre o aluno, monte os treinos e entregue o código de acesso. ${state.plans.length ? `${state.plans.length} ${state.plans.length === 1 ? 'aluno cadastrado' : 'alunos cadastrados'} · ${totalExercises} ${totalExercises === 1 ? 'exercício' : 'exercícios'} nos planos.` : ''}</p>
            </div>
          </div>
        </div>
        <div class="page-actions">
          <button type="button" class="ghost-button" data-action="edit-profile">Editar academia</button>
          <button type="button" class="primary" data-action="new-plan">＋ Novo aluno</button>
        </div>
      </div>
      ${demoNotice}
      ${content}
    </section>`;
  }

  function renderPlanCard(row) {
    const plan = row.plan && typeof row.plan === 'object' ? row.plan : {};
    const stats = planStats(plan);
    const code = escapeHtml(row.code);
    const studentName = plan.s || row.student_name || 'Aluno';
    const planName = plan.p || row.plan_name || 'Plano de treino';
    return `<article class="plan-card">
      <div class="plan-card-top">
        <span class="code-pill">${code}</span>
        <span class="version-chip">v${Number(row.version) || 1}</span>
      </div>
      <h3 class="plan-card-title">${escapeHtml(studentName)}</h3>
      <p class="plan-card-academy">${escapeHtml(planName)}</p>
      <p class="plan-card-meta">${stats.workouts} ${stats.workouts === 1 ? 'treino' : 'treinos'} · ${stats.exercises} ${stats.exercises === 1 ? 'exercício' : 'exercícios'} · ${formatBytes(payloadSize(plan))}</p>
      <p class="plan-card-date">Atualizado em ${formatDate(row.updated_at)}</p>
      <div class="plan-card-actions">
        <button type="button" class="primary small" data-action="edit-plan" data-code="${code}">Editar</button>
        <button type="button" class="ghost-button small" data-action="copy-code" data-code="${code}">Copiar código</button>
        <button type="button" class="ghost-button small danger" data-action="delete-plan" data-code="${code}">Excluir</button>
      </div>
    </article>`;
  }

  // ---------- Editor ----------
  function summaryText(draft) {
    const payload = buildPlanPayload(draft, 1);
    const stats = planStats(payload);
    const size = payloadSize(payload);
    const student = String(draft.studentName || '').trim();
    return `${student ? `${student} · ` : ''}${stats.workouts} ${stats.workouts === 1 ? 'treino' : 'treinos'} · ${stats.exercises} ${stats.exercises === 1 ? 'exercício' : 'exercícios'} · payload ~ ${formatBytes(size)}`;
  }

  function renderEditorView() {
    const editing = state.editing;
    if (!editing) return '';
    const draft = editing.draft;
    const isEdit = Boolean(editing.code);
    const profileName = state.profile?.name || 'Minha academia';
    const profileLogo = state.profile?.logo || '';
    return `<section class="page editor-page">
      <div class="editor-top">
        <button type="button" class="back-link" data-action="back-dashboard">‹ Planos</button>
        <div class="editor-heading">
          <div>
            <p class="kicker">${isEdit ? 'Editando plano publicado' : 'Montagem de plano'}</p>
            <h1>${isEdit ? 'Editar plano' : 'Novo plano'}</h1>
          </div>
          ${isEdit ? `<span class="version-chip big">Versão publicada: v${editing.version}</span>` : ''}
        </div>
      </div>

      <section class="panel">
        <div class="panel-head">
          <span class="step-num">1</span>
          <div><h2>Aluno e plano</h2><p>Cadastre o nome do aluno. A identidade e a forma de exibição no cabeçalho do app vêm do perfil da academia.</p></div>
        </div>
        <div class="form-grid">
          <label class="field"><span>Nome do aluno</span>
            <input type="text" maxlength="80" data-plan-field="studentName" value="${escapeHtml(draft.studentName || '')}" placeholder="Ex.: João Silva" autocomplete="off">
          </label>
          <label class="field"><span>Nome do plano (opcional)</span>
            <input type="text" maxlength="80" data-plan-field="planName" value="${escapeHtml(draft.planName || '')}" placeholder="Ex.: Hipertrofia 3x na semana" autocomplete="off">
          </label>
        </div>
        <div id="editorAppHeaderPreview">${renderAppHeaderPreview({ name: profileName, logo: profileLogo, brandDisplay: state.profile?.brandDisplay })}</div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <span class="step-num">2</span>
          <div><h2>Treinos</h2><p>Monte cada dia com os exercícios do catálogo. O aluno verá os treinos nesta ordem.</p></div>
        </div>
        <div id="workoutsRoot">${draft.workouts.map((workout, index) => renderWorkoutEditor(workout, index, draft)).join('')}</div>
        <button type="button" class="dashed-button" data-action="add-workout">＋ Adicionar outro treino</button>
      </section>

      <div class="publish-bar">
        <div class="publish-summary">
          <strong data-summary-text>${escapeHtml(summaryText(draft))}</strong>
          <span>${isEdit
            ? `Ao publicar, a versão vai de v${editing.version} para v${editing.version + 1} (se houver mudanças) e o aluno poderá receber a atualização em Configurações → Verificar atualização.`
            : 'Ao publicar, geramos um código único para o aluno digitar em Meus treinos → Importar código.'}</span>
        </div>
        <div class="publish-actions">
          <button type="button" class="ghost-button" data-action="back-dashboard">Cancelar</button>
          <button type="button" class="primary" data-action="publish" data-publish-btn ${state.busy ? 'disabled' : ''}>${state.busy ? 'Publicando…' : isEdit ? 'Publicar nova versão' : 'Publicar treino'}</button>
        </div>
      </div>
    </section>`;
  }

  function renderWorkoutEditor(workout, index, draft) {
    const letter = String.fromCharCode(65 + (index % 26));
    const isOpen = state.catalogUi.openFor === index;
    const rows = workout.exercises.length
      ? `<div class="exercise-row-head"><span></span><span>Exercício</span><div class="exercise-row-head-fields"><span>Séries</span><span>Repetições</span><span>Carga kg</span></div><span></span></div>
         ${workout.exercises.map((exercise, exerciseIndex) => renderExerciseRow(exercise, index, exerciseIndex, workout.exercises.length)).join('')}`
      : '<p class="empty-inline">Nenhum exercício ainda. Adicione do catálogo abaixo.</p>';
    return `<article class="workout-card" data-workout-card="${index}">
      <div class="workout-head">
        <span class="workout-letter" aria-hidden="true">${letter}</span>
        <label class="field inline grow"><span>Nome do treino</span>
          <input type="text" maxlength="40" data-workout-field="name" data-workout-index="${index}" value="${escapeHtml(workout.name)}" placeholder="Nome do treino" aria-label="Nome do treino ${letter}">
        </label>
        <div class="icon-actions">
          <button type="button" class="icon-button" data-action="workout-move" data-workout-index="${index}" data-dir="-1" ${index === 0 ? 'disabled' : ''} aria-label="Mover treino ${letter} para cima">↑</button>
          <button type="button" class="icon-button" data-action="workout-move" data-workout-index="${index}" data-dir="1" ${index === draft.workouts.length - 1 ? 'disabled' : ''} aria-label="Mover treino ${letter} para baixo">↓</button>
          <button type="button" class="icon-button danger" data-action="workout-remove" data-workout-index="${index}" ${draft.workouts.length <= 1 ? 'disabled' : ''} aria-label="Remover treino ${letter}">×</button>
        </div>
      </div>
      <div class="exercise-rows">${rows}</div>
      <button type="button" class="ghost-button add-exercises" data-action="toggle-catalog" data-workout-index="${index}" aria-expanded="${isOpen}">${isOpen ? 'Fechar catálogo' : '＋ Adicionar exercícios'}</button>
      ${isOpen ? renderCatalogPanel(index, workout) : ''}
    </article>`;
  }

  function renderExerciseRow(exercise, workoutIndex, exerciseIndex, total) {
    const catalogEntry = CATALOG_BY_ID.get(exercise.id);
    const name = catalogEntry?.name || exercise.name || exercise.id;
    const muscle = catalogEntry?.muscle || 'Geral';
    const equipment = catalogEntry?.equipment || '';
    const color = MUSCLE_COLORS[muscle] || '#5b6b82';
    const repsLabel = catalogEntry?.repsUnit === 's' ? 'Segundos' : 'Repetições';
    const repsValue = normalizeLegacyReps(exercise.reps, normalizeLegacyReps(catalogEntry?.reps, 10));
    return `<div class="exercise-row" style="--mc:${color}">
      <span class="exercise-order" aria-hidden="true">${exerciseIndex + 1}</span>
      <div class="exercise-main">
        <strong>${escapeHtml(name)}</strong>
        <span class="muscle-pill"><i aria-hidden="true"></i>${escapeHtml(muscle)}${equipment ? ` · ${escapeHtml(equipment)}` : ''}</span>
      </div>
      <div class="exercise-fields">
        <label class="mini-field"><span>Séries</span><input type="number" min="1" max="20" step="1" inputmode="numeric" data-exercise-field="sets" data-workout-index="${workoutIndex}" data-exercise-index="${exerciseIndex}" value="${escapeHtml(exercise.sets)}" aria-label="Séries de ${escapeHtml(name)}"></label>
        <label class="mini-field"><span>${repsLabel}</span><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" maxlength="3" data-exercise-field="reps" data-workout-index="${workoutIndex}" data-exercise-index="${exerciseIndex}" value="${escapeHtml(repsValue)}" aria-label="${repsLabel} de ${escapeHtml(name)}"></label>
        <label class="mini-field"><span>Carga kg</span><input type="number" min="0" max="5000" step="0.5" inputmode="decimal" data-exercise-field="load" data-workout-index="${workoutIndex}" data-exercise-index="${exerciseIndex}" value="${escapeHtml(exercise.load)}" placeholder="—" aria-label="Carga inicial de ${escapeHtml(name)}"></label>
      </div>
      <div class="row-actions">
        <button type="button" class="icon-button tiny" data-action="exercise-move" data-workout-index="${workoutIndex}" data-exercise-index="${exerciseIndex}" data-dir="-1" ${exerciseIndex === 0 ? 'disabled' : ''} aria-label="Mover ${escapeHtml(name)} para cima">↑</button>
        <button type="button" class="icon-button tiny" data-action="exercise-move" data-workout-index="${workoutIndex}" data-exercise-index="${exerciseIndex}" data-dir="1" ${exerciseIndex === total - 1 ? 'disabled' : ''} aria-label="Mover ${escapeHtml(name)} para baixo">↓</button>
        <button type="button" class="icon-button tiny danger" data-action="exercise-remove" data-workout-index="${workoutIndex}" data-exercise-index="${exerciseIndex}" aria-label="Remover ${escapeHtml(name)}">×</button>
      </div>
    </div>`;
  }

  function renderCatalogPanel(workoutIndex, workout) {
    const ui = state.catalogUi;
    const chips = FILTER_GROUPS.map(group => {
      const muscle = group === 'Todos' ? '' : group;
      const selected = ui.muscle === muscle;
      return `<button type="button" class="filter-chip${selected ? ' selected' : ''}" data-action="catalog-filter" data-muscle="${escapeHtml(muscle)}" aria-pressed="${selected}">${escapeHtml(group)}</button>`;
    }).join('');
    const options = AVAILABLE_CATALOG.map(exercise => {
      const selected = workout.exercises.some(item => item.id === exercise.id);
      const search = normalizeKey(`${exercise.name} ${exercise.group} ${exercise.muscle} ${exercise.equipment}`);
      return `<button type="button" class="catalog-option${selected ? ' selected' : ''}" data-action="catalog-toggle" data-exercise-id="${escapeHtml(exercise.id)}" data-workout-index="${workoutIndex}" data-search="${escapeHtml(search)}" data-muscle="${escapeHtml(exercise.muscle)}">
        <span class="catalog-dot" style="background:${MUSCLE_COLORS[exercise.muscle] || '#5b6b82'}" aria-hidden="true"></span>
        <span class="catalog-name"><strong>${escapeHtml(exercise.name)}</strong><span>${escapeHtml(exercise.muscle)} · ${escapeHtml(exercise.equipment)}</span></span>
        <span class="catalog-state">${selected ? 'Adicionado' : 'Adicionar'}</span>
      </button>`;
    }).join('');
    return `<div class="catalog-panel" data-catalog-panel>
      <input type="search" class="catalog-search" placeholder="Buscar por nome, grupo ou equipamento" data-catalog-search value="${escapeHtml(ui.query)}" aria-label="Buscar exercício no catálogo" autocomplete="off">
      <div class="catalog-filters" role="group" aria-label="Filtrar por grupo muscular">${chips}</div>
      <p class="catalog-count" data-catalog-count role="status"></p>
      <div class="catalog-list" data-catalog-list>${options}</div>
    </div>`;
  }

  function applyCatalogFilter() {
    const panel = mainEl.querySelector('[data-catalog-panel]');
    if (!panel) return;
    const ui = state.catalogUi;
    const tokens = normalizeKey(ui.query).split(/\s+/).filter(Boolean);
    let visible = 0;
    panel.querySelectorAll('.catalog-option').forEach(option => {
      const matchesMuscle = !ui.muscle || option.dataset.muscle === ui.muscle;
      const matchesQuery = tokens.every(token => option.dataset.search.includes(token));
      option.hidden = !(matchesMuscle && matchesQuery);
      if (!option.hidden) visible += 1;
    });
    panel.querySelectorAll('.filter-chip').forEach(chip => {
      const selected = (chip.dataset.muscle || '') === ui.muscle;
      chip.classList.toggle('selected', selected);
      chip.setAttribute('aria-pressed', String(selected));
    });
    const count = panel.querySelector('[data-catalog-count]');
    const total = panel.querySelectorAll('.catalog-option').length;
    if (count) count.textContent = total === 0
      ? 'Nenhum exercício com demonstração disponível'
      : visible === 0 ? 'Nenhum exercício encontrado' : `${visible} de ${total} exercícios`;
  }

  function afterEditorRender() {
    if (state.catalogUi.openFor < 0) return;
    if (!mainEl.querySelector('[data-catalog-panel]')) return;
    applyCatalogFilter();
    const list = mainEl.querySelector('[data-catalog-list]');
    if (list) list.scrollTop = state.catalogUi.scrollTop || 0;
  }

  function renderPublishedView() {
    const published = state.published;
    if (!published) return '';
    const plan = published.plan;
    const stats = planStats(plan);
    const code = escapeHtml(published.code);
    const demoNotice = state.mode === 'local' ? `<div class="notice warn">
      <div><strong>Modo demonstração</strong><p>Este código foi salvo somente neste navegador, então o app ainda não consegue baixá-lo. Conecte o Supabase e publique de novo para valer no app.</p></div>
      <button type="button" class="ghost-button small" data-action="open-connection">Conectar Supabase</button>
    </div>` : '';
    return `<section class="page published-page">
      <div class="published-card">
        <div class="success-mark" aria-hidden="true">✓</div>
        <p class="kicker">${published.wasEdit ? 'Nova versão publicada' : 'Plano publicado'}</p>
        <h1>${published.wasEdit ? 'Atualização no ar' : 'Treino pronto para o aluno'}</h1>
        <p class="published-sub">Envie o código abaixo para <strong>${escapeHtml(plan.s || 'o aluno')}</strong> digitar no app em <strong>Meus treinos → Importar código</strong>:</p>
        <div class="code-display">
          <span class="code-value" data-code-value>${code}</span>
          <button type="button" class="primary" data-action="copy-code" data-code="${code}">Copiar código</button>
        </div>
        <ul class="published-facts">
          <li><strong>${escapeHtml(plan.s || 'Aluno')}</strong> · ${escapeHtml(plan.p)} · ${escapeHtml(plan.a)}</li>
          <li>${stats.workouts} ${stats.workouts === 1 ? 'treino' : 'treinos'} · ${stats.exercises} ${stats.exercises === 1 ? 'exercício' : 'exercícios'} · ${formatBytes(published.bytes)} · versão v${published.version}</li>
          <li>O aluno importa uma vez e passa a usar o treino offline. Depois, quando você publicar mudanças, ele recebe em <strong>Configurações → Verificar atualização</strong>.</li>
        </ul>
        ${demoNotice}
        <div class="published-actions">
          <button type="button" class="primary" data-action="published-back">Voltar aos planos</button>
          <button type="button" class="ghost-button" data-action="published-edit">Continuar editando</button>
          <button type="button" class="ghost-button" data-action="published-new">Criar outro plano</button>
        </div>
      </div>
    </section>`;
  }

  function renderBootErrorView() {
    return `<section class="page">
      <div class="notice error">
        <strong>Não foi possível conectar ao Supabase</strong>
        <p style="margin-top:6px">${escapeHtml(state.bootError || 'Confira os dados da conexão e tente novamente.')}</p>
        <div class="notice-actions" style="margin-top:12px">
          <button type="button" class="ghost-button" data-action="open-connection">Revisar configuração</button>
          <button type="button" class="ghost-button" data-action="reset-connection">Usar modo demonstração</button>
        </div>
      </div>
    </section>`;
  }

  // ---------- Atualização ao vivo ----------
  function updateProfilePreview() {
    const draft = state.profileDraft || { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH };
    const logo = draft.logo || '';
    const mode = normalizeBrandDisplay(draft.brandDisplay, logo);
    draft.brandDisplay = mode;
    const preview = document.getElementById('profileLogoPreview');
    if (preview) preview.innerHTML = renderLogoMark(draft.name || '', logo);
    const removeButton = mainEl.querySelector('[data-action="remove-logo"]');
    if (removeButton) removeButton.hidden = !logo;
    mainEl.querySelectorAll('input[name="profileBrandDisplay"]').forEach(input => {
      input.checked = input.value === mode;
      input.closest('.brand-display-option')?.classList.toggle('selected', input.checked);
    });
    const appPreview = document.getElementById('profileAppHeaderPreview');
    if (appPreview) appPreview.innerHTML = renderAppHeaderPreview({ name: draft.name || '', logo, brandDisplay: mode });
  }

  function refreshPreviewTheme(focusToggle = false) {
    const profilePreview = document.getElementById('profileAppHeaderPreview');
    if (profilePreview) {
      const draft = state.profileDraft || { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH };
      profilePreview.innerHTML = renderAppHeaderPreview({ name: draft.name || '', logo: draft.logo || '', brandDisplay: normalizeBrandDisplay(draft.brandDisplay, draft.logo) });
      if (focusToggle) profilePreview.querySelector('[data-preview-theme-toggle]')?.focus({ preventScroll: true });
      return;
    }
    const editorPreview = document.getElementById('editorAppHeaderPreview');
    if (editorPreview) {
      editorPreview.innerHTML = renderAppHeaderPreview({
        name: state.profile?.name || 'Minha academia',
        logo: state.profile?.logo || '',
        brandDisplay: state.profile?.brandDisplay
      });
      if (focusToggle) editorPreview.querySelector('[data-preview-theme-toggle]')?.focus({ preventScroll: true });
    }
  }

  function updateSummary() {
    const editing = state.editing;
    if (!editing) return;
    const target = mainEl.querySelector('[data-summary-text]');
    if (target) target.textContent = summaryText(editing.draft);
  }

  function markDirty() {
    if (state.editing) state.dirty = true;
  }

  // ---------- Logo ----------
  async function processLogoFile(file) {
    if (!file || !/^image\//.test(file.type)) throw new Error('Envie um arquivo de imagem (PNG, JPG, WebP ou SVG).');
    if (file.size > 4 * 1024 * 1024) throw new Error('A imagem deve ter no máximo 4 MB.');
    const objectUrl = URL.createObjectURL(file);
    try {
      const image = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Não foi possível ler essa imagem.'));
        img.src = objectUrl;
      });
      const targetHeight = 256;
      const maxWidth = 1200;
      const width = image.naturalWidth || image.width;
      const height = image.naturalHeight || image.height;
      if (!width || !height) throw new Error('Não foi possível ler essa imagem.');
      let drawHeight = targetHeight;
      let drawWidth = Math.max(1, Math.round(width * (targetHeight / height)));
      if (drawWidth > maxWidth) {
        drawWidth = maxWidth;
        drawHeight = Math.max(1, Math.round(height * (drawWidth / width)));
      }
      const canvas = document.createElement('canvas');
      canvas.width = drawWidth;
      canvas.height = drawHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Seu navegador não conseguiu processar a imagem.');
      context.clearRect(0, 0, drawWidth, drawHeight);
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, drawWidth, drawHeight);
      let dataUrl = canvas.toDataURL('image/webp', 0.85);
      if (!dataUrl.startsWith('data:image/webp')) dataUrl = canvas.toDataURL('image/png');
      if (dataUrl.length > MAX_LOGO_CHARS) dataUrl = canvas.toDataURL('image/webp', 0.65);
      if (dataUrl.length > MAX_LOGO_CHARS) throw new Error('O logo ficou grande demais. Use uma imagem mais simples.');
      return dataUrl;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  // ---------- Eventos: input ----------
  function handleInput(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === 'authEmail') { state.authEmail = target.value; return; }
    if (target.dataset.profileField) {
      state.profileDraft = state.profileDraft || { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH };
      state.profileDraft[target.dataset.profileField] = target.value;
      updateProfilePreview();
      return;
    }
    if (target.matches('[data-catalog-search]')) {
      state.catalogUi.query = target.value;
      applyCatalogFilter();
      return;
    }
    if (!state.editing) return;
    const draft = state.editing.draft;
    if (target.dataset.planField) {
      draft[target.dataset.planField] = target.value;
      markDirty();
      updateSummary();
      return;
    }
    if (target.dataset.workoutField) {
      const index = Number(target.dataset.workoutIndex);
      const workout = draft.workouts[index];
      if (!workout) return;
      workout[target.dataset.workoutField] = target.value;
      markDirty();
      updateSummary();
      return;
    }
    if (target.dataset.exerciseField) {
      const workout = draft.workouts[Number(target.dataset.workoutIndex)];
      const exercise = workout?.exercises[Number(target.dataset.exerciseIndex)];
      if (!exercise) return;
      const field = target.dataset.exerciseField;
      if (field === 'reps') {
        const sanitized = sanitizeRepsInput(target.value);
        if (target.value !== sanitized) target.value = sanitized;
        exercise[field] = sanitized;
      } else {
        exercise[field] = target.value;
      }
      markDirty();
      updateSummary();
    }
  }

  // ---------- Eventos: change (logo) ----------
  async function handleChange(event) {
    const input = event.target;
    if (input instanceof HTMLInputElement && input.name === 'profileBrandDisplay') {
      if (state.view !== 'profile') return;
      state.profileDraft = state.profileDraft || { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH };
      state.profileDraft.brandDisplay = normalizeBrandDisplay(input.value, state.profileDraft.logo);
      updateProfilePreview();
      return;
    }
    if (input instanceof HTMLInputElement && input.id === 'logoInput' && input.files && input.files[0]) {
      if (state.view !== 'profile') return;
      try {
        const dataUrl = await processLogoFile(input.files[0]);
        if (state.view !== 'profile') return;
        state.profileDraft = state.profileDraft || { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH };
        state.profileDraft.logo = dataUrl;
        state.profileError = '';
        render();
        showToast('Logo adicionado ao perfil da academia');
      } catch (error) {
        showToast(error?.message || 'Não foi possível usar essa imagem');
      }
    }
  }

  // ---------- Eventos: submit (login / perfil) ----------
  async function handleSubmit(event) {
    if (!(event.target instanceof HTMLElement)) return;
    if (event.target.id === 'authForm') {
      event.preventDefault();
      await handleSignIn();
    } else if (event.target.id === 'profileForm') {
      event.preventDefault();
      await saveProfileFromForm();
    }
  }

  // ---------- Eventos: click/ações ----------
  function confirmDiscardIfNeeded() {
    if (state.view === 'editor' && state.dirty) {
      state.modal = {
        title: 'Descartar alterações?',
        message: 'As alterações que ainda não foram publicadas serão perdidas.',
        actions: [
          { label: 'Continuar editando', action: 'close-modal', style: 'ghost' },
          { label: 'Descartar', action: 'confirm-discard', style: 'danger' }
        ]
      };
      renderModal();
      return true;
    }
    return false;
  }

  function nextWorkoutName(workouts) {
    const used = new Set(workouts.map(workout => String(workout.name || '').trim().toLowerCase()));
    for (let i = 0; i < 26; i += 1) {
      const candidate = `Treino ${String.fromCharCode(65 + i)}`;
      if (!used.has(candidate.toLowerCase())) return candidate;
    }
    return `Treino ${workouts.length + 1}`;
  }

  async function handleDeletePlan(code) {
    try {
      await store.deletePlan(code);
      await loadPlans();
      state.modal = null;
      renderModal();
      state.view = state.view === 'published' ? 'dashboard' : state.view;
      if (state.view !== 'editor') { state.published = null; }
      render();
      showToast('Plano excluído');
    } catch (error) {
      state.modal = null;
      renderModal();
      showToast(translateError(error));
    }
  }

  async function copyCode(code) {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(code);
      else {
        const helper = document.createElement('textarea');
        helper.value = code;
        helper.setAttribute('readonly', '');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        const copied = document.execCommand('copy');
        helper.remove();
        if (!copied) throw new Error('copy failed');
      }
      showToast(`Código ${code} copiado`);
    } catch (error) {
      showToast(`Copie o código manualmente: ${code}`);
    }
  }

  async function handleAction(element) {
    const action = element.dataset.action;
    const editing = state.editing;
    switch (action) {
      case 'go-home':
      case 'back-dashboard': {
        if (['auth', 'boot', 'boot-error', 'dashboard'].includes(state.view)) return;
        if (confirmDiscardIfNeeded()) return;
        if (state.view === 'profile') {
          if (state.profileOnboarding) return;
          goDashboard();
          return;
        }
        if (state.view === 'editor') { goDashboard(); return; }
        if (state.view === 'published') { state.published = null; state.view = 'dashboard'; render(); window.scrollTo(0, 0); }
        return;
      }
      case 'close-modal': { closeModal(); return; }
      case 'open-connection': { openConnectionModal(); return; }
      case 'save-connection': {
        const url = (document.getElementById('connUrl')?.value || '').trim();
        const key = (document.getElementById('connKey')?.value || '').trim();
        if (!/^https?:\/\/.+/i.test(url)) { showToast('Informe a Project URL do Supabase (começa com https://).'); return; }
        if (!key) { showToast('Informe a chave anon public do projeto.'); return; }
        try { localStorage.setItem(CONNECTION_KEY, JSON.stringify({ supabaseUrl: url.replace(/\/+$/, ''), supabaseAnonKey: key })); }
        catch (error) { showToast('Não foi possível salvar a configuração neste navegador.'); return; }
        closeModal();
        showToast('Configuração salva. Conectando ao Supabase…');
        await boot();
        return;
      }
      case 'reset-connection': {
        try { localStorage.setItem(CONNECTION_KEY, JSON.stringify({ forceLocal: true })); } catch (error) { /* ignore */ }
        closeModal();
        showToast('Usando o modo demonstração');
        await boot();
        return;
      }
      case 'sign-out': { await handleSignOut(); return; }
      case 'auth-sign-up': { await handleSignUp(); return; }
      case 'confirm-discard': {
        state.modal = null;
        state.dirty = false;
        goDashboard();
        return;
      }
      case 'new-plan': { closeModal(); startNewPlan(); return; }
      case 'edit-profile': { startProfileEdit(); return; }
      case 'edit-plan': {
        const code = element.dataset.code;
        closeModal();
        editPlan(code);
        return;
      }
      case 'delete-plan': {
        const code = element.dataset.code;
        const row = state.plans.find(item => item.code === code);
        state.pendingDeleteCode = code;
        state.modal = {
          title: 'Excluir plano?',
          message: `“${row?.plan_name || code}” (${code}) será removido do painel. Quem já importou no app continua com a cópia local.`,
          actions: [
            { label: 'Manter plano', action: 'close-modal', style: 'ghost' },
            { label: 'Excluir plano', action: 'confirm-delete', style: 'danger' }
          ]
        };
        renderModal();
        return;
      }
      case 'confirm-delete': {
        const code = state.pendingDeleteCode;
        state.pendingDeleteCode = null;
        state.modal = null;
        renderModal();
        if (code) await handleDeletePlan(code);
        return;
      }
      case 'copy-code': { await copyCode(element.dataset.code || ''); return; }
      case 'toggle-preview-theme': {
        state.previewTheme = state.previewTheme === 'dark' ? 'light' : 'dark';
        refreshPreviewTheme(true);
        return;
      }
      case 'choose-logo': { document.getElementById('logoInput')?.click(); return; }
      case 'remove-logo': {
        if (state.view !== 'profile') return;
        state.profileDraft = state.profileDraft || { name: '', logo: '', brandDisplay: BRAND_DISPLAY_BOTH };
        state.profileDraft.logo = '';
        state.profileDraft.brandDisplay = BRAND_DISPLAY_BOTH;
        render();
        return;
      }
      case 'add-workout': {
        if (!editing) return;
        editing.draft.workouts.push({ key: uid(), name: nextWorkoutName(editing.draft.workouts), exercises: [] });
        state.catalogUi.openFor = -1;
        markDirty();
        render();
        requestAnimationFrame(() => {
          const cards = mainEl.querySelectorAll('[data-workout-card]');
          cards[cards.length - 1]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        return;
      }
      case 'workout-remove': {
        if (!editing) return;
        const index = Number(element.dataset.workoutIndex);
        if (editing.draft.workouts.length <= 1) return;
        editing.draft.workouts.splice(index, 1);
        state.catalogUi.openFor = -1;
        markDirty();
        render();
        return;
      }
      case 'workout-move': {
        if (!editing) return;
        const index = Number(element.dataset.workoutIndex);
        const target = index + Number(element.dataset.dir);
        const list = editing.draft.workouts;
        if (target < 0 || target >= list.length) return;
        const [moved] = list.splice(index, 1);
        list.splice(target, 0, moved);
        state.catalogUi.openFor = -1;
        markDirty();
        render();
        return;
      }
      case 'toggle-catalog': {
        if (!editing) return;
        const index = Number(element.dataset.workoutIndex);
        const opening = state.catalogUi.openFor !== index;
        state.catalogUi = { openFor: opening ? index : -1, query: opening ? '' : state.catalogUi.query, muscle: opening ? '' : state.catalogUi.muscle, scrollTop: 0 };
        render();
        if (opening) mainEl.querySelector('[data-catalog-search]')?.focus({ preventScroll: true });
        return;
      }
      case 'catalog-filter': {
        state.catalogUi.muscle = element.dataset.muscle || '';
        applyCatalogFilter();
        return;
      }
      case 'catalog-toggle': {
        if (!editing) return;
        const workoutIndex = Number(element.dataset.workoutIndex);
        const workout = editing.draft.workouts[workoutIndex];
        const catalogEntry = CATALOG_BY_ID.get(element.dataset.exerciseId);
        if (!workout || !catalogEntry) return;
        const list = mainEl.querySelector('[data-catalog-list]');
        if (list) state.catalogUi.scrollTop = list.scrollTop;
        const existingIndex = workout.exercises.findIndex(item => item.id === catalogEntry.id);
        if (existingIndex >= 0) {
          workout.exercises.splice(existingIndex, 1);
        } else {
          workout.exercises.push({
            id: catalogEntry.id,
            name: catalogEntry.name,
            sets: String(catalogEntry.sets ?? 3),
            reps: String(normalizeLegacyReps(catalogEntry.reps, 10)),
            load: ''
          });
        }
        markDirty();
        render();
        return;
      }
      case 'exercise-remove': {
        if (!editing) return;
        const workout = editing.draft.workouts[Number(element.dataset.workoutIndex)];
        if (!workout) return;
        workout.exercises.splice(Number(element.dataset.exerciseIndex), 1);
        markDirty();
        render();
        return;
      }
      case 'exercise-move': {
        if (!editing) return;
        const workout = editing.draft.workouts[Number(element.dataset.workoutIndex)];
        if (!workout) return;
        const index = Number(element.dataset.exerciseIndex);
        const target = index + Number(element.dataset.dir);
        if (target < 0 || target >= workout.exercises.length) return;
        const [moved] = workout.exercises.splice(index, 1);
        workout.exercises.splice(target, 0, moved);
        markDirty();
        render();
        return;
      }
      case 'publish': { await publishCurrent(); return; }
      case 'published-back': { state.published = null; state.view = 'dashboard'; render(); window.scrollTo(0, 0); return; }
      case 'published-edit': {
        if (!state.published) return;
        const code = state.published.code;
        state.published = null;
        editPlan(code);
        return;
      }
      case 'published-new': { state.published = null; startNewPlan(); return; }
      default: return;
    }
  }

  document.addEventListener('click', async event => {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!target) return;
    if (target.tagName === 'A') event.preventDefault();
    try {
      await handleAction(target);
    } catch (error) {
      showToast(translateError(error));
    }
  });

  mainEl.addEventListener('input', handleInput);
  document.addEventListener('change', handleChange);
  document.addEventListener('submit', handleSubmit);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && state.modal) { closeModal(); }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.length === 1 && !/\d/.test(event.key) && event.target instanceof HTMLInputElement && event.target.dataset.exerciseField === 'reps') {
      event.preventDefault();
    }
  });
  modalRoot.addEventListener('click', event => {
    if (event.target === event.currentTarget.querySelector('[data-modal-backdrop]')) closeModal();
  });

  // Exposto para depuração e para a validação automatizada desta fase.
  window.EP_ACADEMY = {
    state,
    boot,
    editPlan,
    startNewPlan,
    generateCode,
    buildPlanPayload,
    validateDraft,
    publishCurrent,
    applyCatalogFilter,
    payloadSize,
    getStore: () => store
  };

  boot();
})();
