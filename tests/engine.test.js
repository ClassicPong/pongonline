// Testes do motor do jogo:  node tests/engine.test.js
const assert = require('assert');
const E = require('../js/engine.js');
const C = E.C;

let n = 0;
function t(name, fn) { fn(); n++; console.log('  ok  ', name); }

// RNG determinístico (mulberry32)
function rng(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/** Bot "humano": segue a bola com velocidade limitada e algum atraso/erro. */
function botDir(s, skill) {
  const b = s.ball;
  let target = C.H / 2;
  if (b.vx < 0) target = b.y + C.BALL / 2 + skill.err;
  const c = s.playerY + C.PADDLE_H / 2;
  const d = target - c;
  return Math.abs(d) < 6 ? 0 : (d > 0 ? 1 : -1);
}

function playGame(seed, skill, maxSeconds) {
  const s = E.create(rng(seed));
  const counts = { hit: 0, wall: 0, point: 0, cpupoint: 0 };
  const dt = 1 / 60;
  let guard = 0, minPointGap = Infinity, last = 0;
  while (s.phase !== 'over' && s.time < maxSeconds) {
    const ev = E.update(s, dt, { dir: botDir(s, skill) });
    for (const e of ev) {
      if (counts[e.type] !== undefined) counts[e.type]++;
      if (e.type === 'point') { minPointGap = Math.min(minPointGap, s.time - last); }
      if (e.type === 'point' || e.type === 'cpupoint') last = s.time;
    }
    // Invariantes
    assert(s.ball.y >= -0.01 && s.ball.y + C.BALL <= C.H + 0.01, 'bola fora do campo vertical');
    assert(s.playerY >= 0 && s.playerY <= C.H - C.PADDLE_H, 'raquete do jogador fora');
    assert(s.cpuY >= 0 && s.cpuY <= C.H - C.PADDLE_H, 'raquete do CPU fora');
    assert(Math.hypot(s.ball.vx, s.ball.vy) <= C.MAX_SPEED + 0.5, 'bola acima da velocidade máxima');
    if (++guard > 1e6) throw new Error('loop');
  }
  return { s, counts, minPointGap };
}

console.log('# Motor');

t('estado inicial: contagem e bola parada', () => {
  const s = E.create(rng(1));
  assert.strictEqual(s.phase, 'countdown');
  assert.strictEqual(s.ball.vx, 0);
  assert.strictEqual(s.score, 0);
});

t('após a contagem a bola é lançada', () => {
  const s = E.create(rng(1));
  E.update(s, C.COUNTDOWN + 0.1, {});
  assert.strictEqual(s.phase, 'play');
  assert(Math.abs(s.ball.vx) > 100);
});

t('raquete do jogador respeita limites e velocidade', () => {
  const s = E.create(rng(1));
  E.update(s, 5, { dir: -1 });
  assert.strictEqual(s.playerY, 0);
  E.update(s, 0.1, { dir: 1 });
  assert(Math.abs(s.playerY - C.PLAYER_SPEED * 0.1) < 1.5, 'velocidade ' + s.playerY);
});

t('toque: posição absoluta move a raquete para o alvo', () => {
  const s = E.create(rng(1));
  E.update(s, 1, { targetY: 350 });
  assert(Math.abs(s.playerY + C.PADDLE_H / 2 - 350) < 1);
});

t('colisão com a raquete reflete a bola e acelera', () => {
  const s = E.create(rng(2));
  s.phase = 'play';
  s.speed = 300;
  s.ball.x = C.PLAYER_X + C.PADDLE_W + 2; s.ball.y = s.playerY + C.PADDLE_H / 2 - 5;
  s.ball.vx = -300; s.ball.vy = 0;
  const ev = E.update(s, 0.02, {});
  assert(ev.some(e => e.type === 'hit' && e.who === 'player'));
  assert(s.ball.vx > 300, 'deveria acelerar e ir para a direita: ' + s.ball.vx);
});

t('batida no topo da raquete devolve a bola para cima', () => {
  const s = E.create(rng(2));
  s.phase = 'play'; s.speed = 300;
  s.ball.x = C.PLAYER_X + C.PADDLE_W + 1; s.ball.y = s.playerY - 2;
  s.ball.vx = -300; s.ball.vy = 0;
  E.update(s, 0.02, {});
  assert(s.ball.vy < 0, 'vy=' + s.ball.vy);
});

t('bola não atravessa a raquete à velocidade máxima (sem tunneling)', () => {
  for (let i = 0; i < 200; i++) {
    const s = E.create(rng(i));
    s.phase = 'play'; s.speed = C.MAX_SPEED;
    s.ball.x = 200; s.ball.y = s.playerY + C.PADDLE_H / 2 - 5;
    s.ball.vx = -C.MAX_SPEED; s.ball.vy = 0;
    let hit = false;
    for (let k = 0; k < 120 && !hit; k++) hit = E.update(s, 1 / 30, {}).some(e => e.type === 'hit');
    assert(hit, 'a bola atravessou a raquete (i=' + i + ')');
  }
});

t('falhar a bola dá ponto ao CPU; 3 pontos do CPU = GAME OVER', () => {
  const s = E.create(rng(3));
  let over = false;
  for (let i = 0; i < 3; i++) {
    s.phase = 'play';
    s.ball.x = 60; s.ball.y = 5; s.ball.vx = -300; s.ball.vy = 0; s.playerY = C.H - C.PADDLE_H;
    const ev = E.update(s, 1, {});
    assert(ev.some(e => e.type === 'cpupoint'));
    over = ev.some(e => e.type === 'over');
    if (i < 2) { assert(!over); assert.strictEqual(s.phase, 'serve'); assert.strictEqual(s.serveDir, -1); }
  }
  assert(over && s.phase === 'over' && s.cpuPoints === 3);
});

t('bola que passa o CPU dá ponto ao jogador e serve para o CPU', () => {
  const s = E.create(rng(3));
  s.phase = 'play'; s.cpuY = C.H - C.PADDLE_H;
  s.ball.x = 600; s.ball.y = 5; s.ball.vx = 400; s.ball.vy = 0;
  const ev = E.update(s, 1, {});
  assert(ev.some(e => e.type === 'point'));
  assert.strictEqual(s.score, 1);
  assert.strictEqual(s.serveDir, 1);
});

t('dificuldade progressiva: CPU mais rápido, mais preciso, serviço mais rápido', () => {
  assert(E.cpuSpeed(0) < E.cpuSpeed(10) && E.cpuSpeed(10) < E.cpuSpeed(30));
  assert(E.cpuError(0) > E.cpuError(10) && E.cpuError(10) > E.cpuError(30));
  assert(E.serveSpeed(0) < E.serveSpeed(10) && E.serveSpeed(10) < E.serveSpeed(30));
  assert(E.cpuSpeed(1000) <= 340 && E.serveSpeed(1000) <= C.MAX_SPEED);
  assert(E.cpuSpeed(0) < C.PLAYER_SPEED, 'CPU inicial deve ser mais lento que o jogador');
});

t('estado "over" não evolui', () => {
  const s = E.create(rng(1)); s.phase = 'over';
  assert.deepStrictEqual(E.update(s, 1, {}), []);
});

console.log('# Simulações de partidas completas (bots)');

t('um jogador razoável consegue marcar e a partida termina', () => {
  const results = [];
  for (let seed = 1; seed <= 30; seed++) {
    const { s, counts } = playGame(seed, { err: (seed % 7 - 3) * 6 }, 3600);
    assert.strictEqual(s.phase, 'over', 'partida não terminou (seed ' + seed + ')');
    assert.strictEqual(s.cpuPoints, 3);
    assert.strictEqual(counts.point, s.score);
    results.push(s.score);
  }
  const avg = results.reduce((a, b) => a + b, 0) / results.length;
  console.log('       pontuações dos bots:', results.join(' '), '| média', avg.toFixed(1));
  assert(results.some(r => r >= 3), 'jogadores deviam marcar pelo menos alguns pontos');
  assert(Math.max(...results) < 500);
});

t('CPU acaba por vencer sempre (a dificuldade sobe)', () => {
  // bot perfeito: segue o centro da bola sem erro
  const { s } = playGame(7, { err: 0 }, 7200);
  assert.strictEqual(s.phase, 'over', 'o CPU nunca ganhou: pontuação ' + s.score);
  console.log('       bot perfeito perdeu com', s.score, 'pontos em', s.time.toFixed(0), 's');
});

t('tempo mínimo entre pontos do jogador >= 1,0 s (compatível com a validação do servidor)', () => {
  let min = Infinity;
  for (let seed = 1; seed <= 40; seed++) {
    const r = playGame(seed, { err: 0 }, 7200);
    min = Math.min(min, r.minPointGap);
  }
  console.log('       menor intervalo entre pontos observado:', min.toFixed(2), 's');
  assert(min >= 1.0);
});

t('tempo total de jogo >= pontos x 1,0 s para qualquer partida', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { s } = playGame(seed, { err: seed % 5 * 5 }, 7200);
    assert(s.time >= s.score * 1.0, 'seed ' + seed + ': ' + s.time + 's para ' + s.score + ' pontos');
  }
});

console.log('\n' + n + ' testes ok');
