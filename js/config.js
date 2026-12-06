/* =====================================================================
 *  PONG.EXE — configuração
 * =====================================================================
 *  Cole aqui os dois valores do seu projeto Supabase
 *  (Project Settings > API):
 *
 *    SUPABASE_URL  ->  "Project URL"           ex.: https://abcdefgh.supabase.co
 *    SUPABASE_KEY  ->  chave PÚBLICA           "anon" (eyJ...) ou "publishable" (sb_publishable_...)
 *
 *  ATENÇÃO: use SÓ a chave pública. NUNCA coloque aqui a "service_role"
 *  / "secret" — essa dá acesso total à base de dados.
 *  A chave pública pode ficar visível no código: a segurança vem das
 *  regras da base de dados (ver supabase/schema.sql), não de a esconder.
 *
 *  Enquanto estes campos estiverem vazios, o jogo funciona em MODO LOCAL:
 *  o Hall of Fame fica guardado só neste navegador (útil para testar).
 * ===================================================================== */
window.PONG_CONFIG = {
  SUPABASE_URL: '',
  SUPABASE_KEY: '',

  HALL_SIZE: 20,          // jogadores mostrados no Hall of Fame
  HALL_REFRESH_MS: 30000  // atualização automática do ranking no menu
};


window.PONG_CONFIG = {
  SUPABASE_URL: 'https://wxfkgbyfbqorbvvsfzxv.supabase.co',
  SUPABASE_KEY: 'sb_publishable_L7CdiZSFjjgkcNdWOb13Jw_OMVaLrPg',
  HALL_SIZE: 20,
  HALL_REFRESH_MS: 30000
};
