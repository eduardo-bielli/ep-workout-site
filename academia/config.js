// Configuração do painel da academia.
//
// Sem preencher nada, o site funciona em MODO DEMONSTRAÇÃO: os planos ficam
// salvos somente neste navegador e os códigos não chegam ao app.
//
// Para publicar de verdade, crie um projeto no Supabase, rode o arquivo
// supabase/schema.sql no SQL Editor e preencha abaixo com a URL do projeto e a
// chave "anon public" (Configurações do projeto > API). A chave anon pode ficar
// no site; NUNCA coloque a chave service_role aqui.
//
// Também é possível configurar pelo próprio site, no botão "Conectar Supabase"
// (a configuração fica salva apenas no navegador usado).
window.EP_ACADEMY_CONFIG = {
  supabaseUrl: 'https://zqqhwudrlvmfztgtoeey.supabase.co',
  supabaseAnonKey: 'sb_publishable_41m-f1YFpu03gB8zmaq02A_RefQzkql'
};
