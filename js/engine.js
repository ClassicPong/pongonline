/* =====================================================================
 *  PONG.EXE — motor do jogo (lógica pura, sem DOM)
 * =====================================================================
 *  Este ficheiro não toca no ecrã nem no teclado: recebe o estado, o
 *  input e o tempo, e devolve eventos. Por isso pode ser testado em
 *  Node (ver tests/engine.test.js) e é determinístico com um RNG fixo.
 *
 *  Regras
 *   - O jogador (esquerda) enfrenta o CPU (direita).
 *   - Cada vez que o CPU falha, o jogador ganha 1 PONTO (= a pontuação).
 *   - Cada vez que o jogador falha, o CPU ganha 1 ponto. Quando o CPU
 *     chega a MAX_CPU_POINTS (3), é GAME OVER.
 *   - Dificuldade progressiva: a cada ponto a bola serve mais depressa,
 *     o CPU move-se mais depressa e erra menos. Cada batida também
 *     acelera a bola um pouco, até um limite.
 * ===================================================================== */
(function (root) {
  'use strict';

  var C = {
    W: 640, H: 400,
    PADDLE_W: 10, PADDLE_H: 64,
    PLAYER_X: 24,
    BALL: 10,
    PLAYER_SPEED: 400,       // px/s
    MAX_CPU_POINTS: 3,       // "vidas" do jogador
    SERVE_DELAY: 0.9,        // s de pausa antes de cada serviço
    COUNTDOWN: 3,            // s de contagem no início do jogo
    BASE_SPEED: 270,         // velocidade inicial da bola (px/s)
    SPEED_PER_POINT: 14,     // +px/s por ponto marcado
    HIT_BOOST: 1.045,        // multiplicador por batida
    MAX_SPEED: 760,          // limite absoluto da bola
    MAX_BOUNCE_ANGLE: 62 * Math.PI / 180,
    STEP: 1 / 120,           // passo fixo da simulação (s)
    MAX_LEVEL: 40            // a dificuldade deixa de subir aqui
  };
  C.CPU_X = C.W - C.PLAYER_X - C.PADDLE_W;

  /** Nível de dificuldade (0..MAX_LEVEL) a partir dos pontos do jogador. */
  function level(score) { return Math.min(score, C.MAX_LEVEL); }

  /** Velocidade máxima do CPU: 140 px/s no início até 340 px/s. */
  function cpuSpeed(score) { return Math.min(140 + level(score) * 5, 340); }

  /** Erro de pontaria do CPU (px) — diminui com o nível. */
  function cpuError(score) { return Math.max(46 - level(score) * 1.2, 6); }

  /** Velocidade base da bola num serviço. */
  function serveSpeed(score) { return Math.min(C.BASE_SPEED + level(score) * C.SPEED_PER_POINT, C.MAX_SPEED * 0.8); }

  function create(rng) {
    rng = rng || Math.random;
    var s = {
      rng: rng,
      score: 0,              // pontos do jogador (pontuação)
      cpuPoints: 0,
      playerY: (C.H - C.PADDLE_H) / 2,
      cpuY: (C.H - C.PADDLE_H) / 2,
      ball: { x: C.W / 2, y: C.H / 2, vx: 0, vy: 0 },
      speed: C.BASE_SPEED,
      phase: 'countdown',    // countdown | serve | play | over
      timer: C.COUNTDOWN,
      serveDir: 1,           // 1 = para o CPU, -1 = para o jogador
      cpuTarget: C.H / 2,
      cpuAim: 0,             // erro de pontaria atual
      rallyHits: 0,
      totalHits: 0,
      time: 0                // segundos de jogo simulados
    };
    resetBall(s);
    return s;
  }

  function resetBall(s) {
    s.ball.x = C.W / 2 - C.BALL / 2;
    s.ball.y = C.H / 2 - C.BALL / 2;
    s.ball.vx = 0;
    s.ball.vy = 0;
    s.rallyHits = 0;
  }

  function launch(s) {
    var spd = serveSpeed(s.score);
    var ang = (s.rng() * 2 - 1) * (30 * Math.PI / 180);
    s.speed = spd;
    s.ball.vx = Math.cos(ang) * spd * s.serveDir;
    s.ball.vy = Math.sin(ang) * spd;
    s.cpuAim = (s.rng() * 2 - 1) * cpuError(s.score);
  }

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  /** Reflexão numa raquete: o ângulo depende de onde a bola bate. */
  function paddleBounce(s, paddleY, dir) {
    var b = s.ball;
    var rel = ((b.y + C.BALL / 2) - (paddleY + C.PADDLE_H / 2)) / (C.PADDLE_H / 2 + C.BALL / 2);
    rel = clamp(rel, -1, 1);
    var ang = rel * C.MAX_BOUNCE_ANGLE;
    s.speed = Math.min(s.speed * C.HIT_BOOST, C.MAX_SPEED);
    b.vx = Math.cos(ang) * s.speed * dir;
    b.vy = Math.sin(ang) * s.speed;
    s.rallyHits++;
    s.totalHits++;
    if (dir < 0) s.cpuAim = (s.rng() * 2 - 1) * cpuError(s.score); // nova "pontaria" para o próximo ataque
  }

  /** Prevê onde a bola chega à linha do CPU (com ressaltos nas paredes). */
  function predictY(s) {
    var b = s.ball;
    if (b.vx <= 0) return C.H / 2;
    var t = (C.CPU_X - (b.x + C.BALL)) / b.vx;
    var y = b.y + b.vy * t;
    var span = C.H - C.BALL;
    var m = ((y % (2 * span)) + 2 * span) % (2 * span);
    return (m > span ? 2 * span - m : m) + C.BALL / 2;
  }

  function moveCpu(s, dt) {
    var target;
    if (s.phase === 'play' && s.ball.vx > 0) {
      // Só reage quando a bola vem na sua direção; a pontaria falha um pouco.
      target = predictY(s) + s.cpuAim;
    } else {
      target = C.H / 2; // volta ao centro
    }
    s.cpuTarget = target;
    var center = s.cpuY + C.PADDLE_H / 2;
    var diff = target - center;
    var maxMove = cpuSpeed(s.score) * dt;
    if (Math.abs(diff) < 4) return;                        // zona morta
    s.cpuY = clamp(s.cpuY + clamp(diff, -maxMove, maxMove), 0, C.H - C.PADDLE_H);
  }

  /**
   * Avança a simulação dt segundos.
   * input.dir: -1 (cima), 0, +1 (baixo)  |  input.targetY: posição absoluta opcional (toque)
   * Devolve a lista de eventos: 'hit', 'wall', 'point', 'cpupoint', 'serve', 'tick', 'over'
   */
  function update(s, dt, input) {
    var events = [];
    input = input || {};
    if (s.phase === 'over') return events;

    var remaining = dt;
    while (remaining > 1e-9) {
      var h = Math.min(remaining, C.STEP);
      remaining -= h;
      step(s, h, input, events);
      if (s.phase === 'over') break;
    }
    return events;
  }

  function step(s, dt, input, events) {
    s.time += dt;

    // --- Raquete do jogador (teclado ou posição absoluta por toque/rato)
    if (typeof input.targetY === 'number') {
      var want = clamp(input.targetY - C.PADDLE_H / 2, 0, C.H - C.PADDLE_H);
      var d = want - s.playerY, m = C.PLAYER_SPEED * 1.6 * dt;
      s.playerY += clamp(d, -m, m);
    } else if (input.dir) {
      s.playerY = clamp(s.playerY + input.dir * C.PLAYER_SPEED * dt, 0, C.H - C.PADDLE_H);
    }

    moveCpu(s, dt);

    // --- Contagem / pausa de serviço
    if (s.phase === 'countdown' || s.phase === 'serve') {
      var before = Math.ceil(s.timer);
      s.timer -= dt;
      if (s.phase === 'countdown' && Math.ceil(s.timer) !== before && s.timer > 0) events.push({ type: 'tick' });
      if (s.timer <= 0) {
        s.phase = 'play';
        launch(s);
        events.push({ type: 'serve' });
      }
      return;
    }

    // --- Bola
    var b = s.ball;
    b.x += b.vx * dt;
    b.y += b.vy * dt;

    // Paredes superior/inferior
    if (b.y <= 0) { b.y = 0; b.vy = Math.abs(b.vy); events.push({ type: 'wall' }); }
    else if (b.y + C.BALL >= C.H) { b.y = C.H - C.BALL; b.vy = -Math.abs(b.vy); events.push({ type: 'wall' }); }

    // Raquete do jogador
    if (b.vx < 0 &&
        b.x <= C.PLAYER_X + C.PADDLE_W && b.x + C.BALL >= C.PLAYER_X &&
        b.y + C.BALL >= s.playerY && b.y <= s.playerY + C.PADDLE_H) {
      b.x = C.PLAYER_X + C.PADDLE_W;
      paddleBounce(s, s.playerY, +1);
      events.push({ type: 'hit', who: 'player' });
    }
    // Raquete do CPU
    else if (b.vx > 0 &&
        b.x + C.BALL >= C.CPU_X && b.x <= C.CPU_X + C.PADDLE_W &&
        b.y + C.BALL >= s.cpuY && b.y <= s.cpuY + C.PADDLE_H) {
      b.x = C.CPU_X - C.BALL;
      paddleBounce(s, s.cpuY, -1);
      events.push({ type: 'hit', who: 'cpu' });
    }

    // Golo: a bola saiu pelo lado do CPU (ponto do jogador) ou do jogador
    if (b.x + C.BALL < 0) {
      s.cpuPoints++;
      events.push({ type: 'cpupoint' });
      afterPoint(s, -1, events);
    } else if (b.x > C.W) {
      s.score++;
      events.push({ type: 'point' });
      afterPoint(s, +1, events);
    }
  }

  function afterPoint(s, dir, events) {
    resetBall(s);
    if (s.cpuPoints >= C.MAX_CPU_POINTS) {
      s.phase = 'over';
      events.push({ type: 'over' });
      return;
    }
    s.phase = 'serve';
    s.timer = C.SERVE_DELAY;
    s.serveDir = dir > 0 ? 1 : -1;   // serve para quem acabou de perder o ponto
  }

  var api = {
    C: C, create: create, update: update,
    level: level, cpuSpeed: cpuSpeed, cpuError: cpuError, serveSpeed: serveSpeed,
    predictY: predictY
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PongEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
