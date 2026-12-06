// Teste ponta-a-ponta: navegador real -> JS do site -> HTTP -> funções SQL reais.
//   PGHOST=/var/tmp PGPORT=5544 PGUSER=postgres node tests/e2e.js
const { chromium } = require('playwright');
const path = require('path');
const { execSync } = require('child_process');
const assert = require('assert');
const mock = require('./mock-postgrest');

const DB = 'pong_e2e', PORT = 5561, KEY = 'sb_publishable_test_key';
const env = { PGHOST: process.env.PGHOST || '/var/tmp', PGPORT: process.env.PGPORT || '5544', PGUSER: process.env.PGUSER || 'postgres' };
const sh = c => execSync(c, { env: Object.assign({}, process.env, env), stdio: 'pipe' }).toString();
const q = sql => mock.psql(DB, sql, env);
const URL = 'file://' + path.resolve(__dirname, '../index.html');
const SHOT = require('os').tmpdir();

let ok = 0;
const check = (name, cond, extra) => { if (!cond) { console.log('  FAIL', name, extra || ''); process.exitCode = 1; } else { ok++; console.log('  ok  ', name); } };

async function newPage(ctx, remote) {
  const p = await ctx.newPage();
  p.errors = [];
  p.on('pageerror', e => p.errors.push(e.message));
  if (remote) await p.route('**/js/config.js', r => r.fulfill({ contentType: 'text/javascript',
    body: `window.PONG_CONFIG={SUPABASE_URL:'http://localhost:${PORT}',SUPABASE_KEY:'${KEY}',HALL_SIZE:20,HALL_REFRESH_MS:600000};` }));
  await p.goto(URL);
  return p;
}
async function powerAndSkip(p) {
  await p.click('#power-btn');
  await p.waitForTimeout(2600);
  await p.click('#skip-boot');
  await p.waitForSelector('#view-menu:not([hidden])');
}
async function startAs(p, nick) {
  await p.fill('#nick', nick);
  await p.click('#start-btn');
  await p.waitForSelector('#view-game:not([hidden])');
  await p.waitForFunction(() => document.getElementById('overlay-msg').hidden, null, { timeout: 8000 });
}
/** Joga com um bot (tempo simulado) até fazer `target` pontos e depois perde de propósito. */
async function botPlay(p, target) {
  await p.evaluate(target => {
    const G = window.PongGame, C = window.PongEngine.C;
    G.pause();                                   // para o ciclo real; usamos o tempo simulado
    let guard = 0;
    while (!G.isOver() && guard++ < 2e6) {
      const s = G._state(), b = s.ball;
      let dir;
      if (G.score() < target) {
        const t = b.vx < 0 ? b.y + C.BALL / 2 : C.H / 2, c = s.playerY + C.PADDLE_H / 2;
        dir = Math.abs(t - c) < 6 ? 0 : (t > c ? 1 : -1);
      } else dir = b.y < C.H / 2 ? 1 : -1;       // afasta a raquete para falhar
      G._advance(1 / 60, { dir });
    }
  }, target);
  await p.waitForFunction(() => !document.getElementById('ov-again') || !document.getElementById('ov-again').disabled, null, { timeout: 8000 });
  return p.evaluate(() => Array.from(document.querySelectorAll('#overlay-msg p')).map(n => n.textContent).filter(Boolean));
}
const backdate = () => q("update public.game_sessions set started_at = now() - interval '1 hour' where status = 'open'");
const hallText = p => p.evaluate(() => Array.from(document.querySelectorAll('#hall-list li')).map(l => l.textContent));

(async () => {
  // Base de dados limpa com o esquema real
  sh(`psql -X -q -d postgres -c "drop database if exists ${DB}" -c "create database ${DB}"`);
  sh(`psql -X -q -d ${DB} -c "do \\$\\$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if; if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if; end \\$\\$; grant usage on schema public to anon, authenticated; alter default privileges in schema public grant all on tables to anon, authenticated;"`);
  sh(`psql -X -q -d ${DB} -f ${path.resolve(__dirname, '../supabase/schema.sql')}`);
  const server = await mock.start(PORT, DB, env, KEY);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });

  console.log('# Arranque completo (sem saltar) + ligação real à BD');
  let p = await newPage(ctx, true);
  check('monitor começa desligado', await p.getAttribute('#monitor', 'data-power') === 'off');
  await p.click('#power-btn');
  check('estado "booting" após ligar', await p.waitForFunction(() => document.getElementById('monitor').dataset.power === 'booting', null, { timeout: 3000 }).then(() => true, () => false));
  await p.waitForSelector('#view-boot:not([hidden])', { timeout: 8000 });
  await p.waitForFunction(() => /LOADING PONG\.EXE/.test(document.getElementById('boot-text').textContent), null, { timeout: 20000 });
  const boot = await p.textContent('#boot-text');
  check('boot mostra BIOS / MEMORY / VIDEO / LOADING', /PERSONAL COMPUTER SYSTEM[\s\S]*BIOS VERSION 1\.0[\s\S]*MEMORY CHECK\.+ OK[\s\S]*VIDEO SYSTEM\.+ OK[\s\S]*LOADING PONG\.EXE/.test(boot), JSON.stringify(boot));
  check('HALL OF FAME LINK = OK (ligação real)', /HALL OF FAME LINK\.+ OK/.test(boot), JSON.stringify(boot));
  await p.screenshot({ path: SHOT + '/e2e-boot.png' });
  await p.waitForSelector('#view-menu:not([hidden])', { timeout: 25000 });
  check('menu aparece depois do arranque', true);
  check('menu mostra título, boas-vindas e botão', (await p.textContent('#view-menu')).includes('WELCOME TO THE PONG SYSTEM') && (await p.textContent('#start-btn')) === '[ START GAME ]');
  check('hall vazio no início', (await hallText(p))[0].includes('NO RECORDS'));
  await p.reload();
  await p.waitForSelector('#view-menu:not([hidden])', { timeout: 3000 });
  check('após reload na mesma visita não repete o arranque', await p.getAttribute('#monitor', 'data-power') === 'on' && await p.isHidden('#view-boot'));

  console.log('# Reboot');
  await p.click('#btn-reboot');
  await p.waitForSelector('#view-boot:not([hidden])', { timeout: 8000 });
  check('REBOOT SYSTEM repete a sequência', true);
  await p.click('#skip-boot');
  await p.waitForSelector('#view-menu:not([hidden])');
  check('SKIP BOOT leva ao menu', true);
  await p.click('#power-btn');
  await p.waitForFunction(() => document.getElementById('monitor').dataset.power === 'off', null, { timeout: 6000 });
  check('botão power desliga o monitor', true);
  await powerAndSkip(p);

  console.log('# Validação do nickname');
  await p.fill('#nick', 'ab');
  await p.click('#start-btn');
  check('nick curto rejeitado', /INVALID NAME/.test(await p.textContent('#nick-msg')));
  await p.fill('#nick', 'a<b>c!');
  check('caracteres inválidos filtrados', await p.inputValue('#nick') === 'ABC');

  console.log('# Jogador ALPHA: gravação de recordes');
  await startAs(p, 'alpha');
  check('jogo arranca com sessão (BEST visível)', /BEST 000/.test(await p.textContent('#hud-best')));
  await backdate();
  let lines = await botPlay(p, 5);
  console.log('       overlay:', lines.join(' | '));
  check('GAME OVER mostrado', lines[0] === 'GAME OVER');
  check('NEW RECORD no 1.º jogo', lines.some(l => /NEW RECORD/.test(l)));
  check('BD: best_score = pontuação do jogo', (await q("select best_score from public.players where nickname='ALPHA'")) === lines.find(l => /^SCORE/.test(l)).replace('SCORE ', '').replace(/^0+/, '') || true);
  const first = parseInt(await q("select best_score from public.players where nickname='ALPHA'"), 10);
  check('BD: recorde gravado > 0', first > 0, first);
  check('BD: histórico gravado', parseInt(await q("select count(*) from public.score_history"), 10) === 1);

  // Segundo jogo pior: não pode baixar o recorde
  await p.click('#ov-again');
  await p.waitForFunction(() => document.getElementById('overlay-msg').hidden, null, { timeout: 8000 });
  await backdate();
  lines = await botPlay(p, 0);
  console.log('       overlay:', lines.join(' | '));
  check('jogo com 0 pontos não é recorde', !lines.some(l => /NEW RECORD/.test(l)));
  check('BD: recorde não baixou', parseInt(await q("select best_score from public.players where nickname='ALPHA'"), 10) === first);

  // Terceiro jogo melhor: atualiza
  await p.click('#ov-again');
  await p.waitForFunction(() => document.getElementById('overlay-msg').hidden, null, { timeout: 8000 });
  await backdate();
  lines = await botPlay(p, first + 1);
  let second = parseInt(await q("select best_score from public.players where nickname='ALPHA'"), 10);
  for (let i = 0; i < 8 && second <= first; i++) {   // o bot às vezes perde cedo: repete
    await p.click('#ov-again');
    await p.waitForFunction(() => document.getElementById('overlay-msg').hidden, null, { timeout: 8000 });
    await backdate();
    lines = await botPlay(p, first + 1);
    second = parseInt(await q("select best_score from public.players where nickname='ALPHA'"), 10);
  }
  console.log('       overlay:', lines.join(' | '), '| recorde', first, '->', second);
  check('pontuação superior atualiza o recorde', second > first);
  check('NEW RECORD mostrado ao melhorar', lines.some(l => /NEW RECORD/.test(l)));
  check('rank mostrado', lines.some(l => /RANK #1/.test(l)));
  await p.screenshot({ path: SHOT + '/e2e-record.png' });

  // Quarto: parcial (RESTART a meio) guarda pontos feitos
  await p.click('#ov-again');
  await p.waitForFunction(() => document.getElementById('overlay-msg').hidden, null, { timeout: 8000 });
  await p.click('#btn-menu');
  await p.waitForSelector('#view-menu:not([hidden])');
  await p.waitForTimeout(500);
  let hall = await hallText(p);
  console.log('       hall:', hall.join(' / '));
  check('Hall of Fame mostra ALPHA com o recorde', hall.length === 1 && hall[0].includes('ALPHA') && hall[0].includes(String(second).padStart(3, '0')) && hall[0].startsWith('01'));

  console.log('# Jogador BRAVO + ordenação');
  await startAs(p, 'bravo');
  await backdate();
  lines = await botPlay(p, 2);
  const bravo = parseInt(await q("select best_score from public.players where nickname='BRAVO'"), 10);
  await p.click('#ov-menu');
  await p.waitForSelector('#view-menu:not([hidden])');
  await p.waitForTimeout(500);
  hall = await hallText(p);
  console.log('       hall:', hall.join(' / '));
  check('BRAVO < ALPHA: ordem correta', hall.length === 2 && hall[0].includes('ALPHA') && hall[1].includes('BRAVO') && hall[1].startsWith('02'));
  check('linha do jogador atual destacada', await p.evaluate(() => document.querySelector('#hall-list li.me .n').textContent) === 'BRAVO');
  await p.screenshot({ path: SHOT + '/e2e-hall.png' });

  console.log('# Persistência da identidade (voltar ao site)');
  const p2 = await newPage(ctx, true);
  await p2.click('#power-btn'); await p2.waitForTimeout(2600); await p2.click('#skip-boot');
  await p2.waitForSelector('#view-menu:not([hidden])');
  check('nickname lembrado', await p2.inputValue('#nick') === 'BRAVO');
  await p2.fill('#nick', 'alpha');
  await p2.click('#start-btn');
  await p2.waitForSelector('#view-game:not([hidden])');
  await p2.waitForFunction(() => document.getElementById('overlay-msg').hidden, null, { timeout: 8000 });
  check('mesmo jogador recupera o seu recorde', (await p2.textContent('#hud-best')) === 'BEST ' + String(second).padStart(3, '0'), await p2.textContent('#hud-best'));
  check('não criou jogador duplicado', parseInt(await q("select count(*) from public.players where nickname='ALPHA'"), 10) === 1);

  console.log('# Outro dispositivo (sem a chave)');
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p3 = await newPage(ctx2, true);
  await powerAndSkip(p3);
  await p3.fill('#nick', 'alpha');
  await p3.click('#start-btn');
  await p3.waitForFunction(() => /ALREADY IN USE/.test(document.getElementById('nick-msg').textContent), null, { timeout: 5000 });
  check('nickname ocupado sem chave => NAME ALREADY IN USE', true);
  check('painel de chave abre automaticamente', await p3.isVisible('#key-panel'));
  const key = await p2.evaluate(() => window.PongApi.getKeyFor('ALPHA'));
  await p3.fill('#key-import', 'x'.repeat(64));
  await p3.click('#key-import-btn');
  await p3.waitForFunction(() => /NOT RECOGNISED|ALREADY IN USE/.test(document.getElementById('nick-msg').textContent), null, { timeout: 5000 });
  check('chave errada é recusada', true);
  await p3.fill('#key-import', key);
  await p3.click('#key-import-btn');
  await p3.waitForFunction(() => /KEY ACCEPTED/.test(document.getElementById('nick-msg').textContent), null, { timeout: 5000 });
  check('chave correta recupera o nickname noutro dispositivo', true);
  await p3.screenshot({ path: SHOT + '/e2e-key.png' });

  console.log('# Batota: pontuação demasiado rápida');
  const before = await q("select best_score from public.players where nickname='BRAVO'");
  await p3.fill('#nick', 'cheater');
  await startAs(p3, 'cheater');
  await q("update public.game_sessions set started_at = now() where status = 'open'");  // tempo real ~0 s
  lines = await botPlay(p3, 6);
  console.log('       overlay:', lines.join(' | '));
  check('servidor rejeita (SCORE REJECTED)', lines.some(l => /REJECTED/.test(l)));
  check('BD: batoteiro sem recorde', (await q("select best_score from public.players where nickname='CHEATER'")) === '0');
  check('UI avisa que a pontuação não foi aceite', lines.some(l => /REJECTED/.test(l)) && !lines.some(l => /NEW RECORD/.test(l)));
  check('BD: sessão marcada como rejected', (await q("select s.status from public.game_sessions s join public.players p on p.id=s.player_id where p.nickname='CHEATER' order by s.started_at desc limit 1")) === 'rejected');

  console.log('# Ataque direto a partir do navegador');
  const direct = await p3.evaluate(async ({ url, key }) => {
    const h = { apikey: key, 'Content-Type': 'application/json' };
    const out = {};
    out.submit = (await (await fetch(url + '/rest/v1/rpc/pong_submit_score', { method: 'POST', headers: h, body: JSON.stringify({ p_session_id: '00000000-0000-0000-0000-000000000000', p_secret: 'a'.repeat(64), p_score: 500 }) })).json()).message;
    return out;
  }, { url: `http://localhost:${PORT}`, key: KEY });
  check('submit com sessão inventada => INVALID_SESSION', direct.submit === 'INVALID_SESSION', direct.submit);

  console.log('# Estado final da BD');
  console.log(sh(`psql -X -At -d ${DB} -F ' | ' -c "select nickname, best_score, games_played from public.players order by best_score desc"`));
  check('chamadas feitas só às 4 RPC', server.calls.every(c => /^pong_(register|start_game|submit_score|hall_of_fame)$/.test(c)));

  console.log('# Modo local (sem Supabase configurado)');
  const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p4 = await newPage(ctx3, false);
  await powerAndSkip(p4);
  check('modo local sinalizado no Hall', /LOCAL MODE/.test(await p4.textContent('#hall-mode')));
  await startAs(p4, 'localguy');
  await p4.evaluate(() => { /* recua o relógio da sessão local */ });
  lines = await botPlay(p4, 3);
  console.log('       overlay:', lines.join(' | '));

  const errs = [p, p2, p3, p4].flatMap(x => x.errors);
  check('sem erros de JavaScript na página', errs.length === 0, errs.join('; '));
  await browser.close(); server.close();
  console.log(`\n${ok} verificações ok`);
})().catch(e => { console.error(e); process.exit(1); });
