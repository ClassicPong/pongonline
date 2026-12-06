/* =====================================================================
 *  PONG.EXE — jogo (canvas, ciclo de animação, controlos, HUD)
 * =====================================================================
 *  A física vive em engine.js. Aqui só desenhamos o estado no <canvas>,
 *  lemos teclado / toque e mostramos as mensagens (PAUSED, GAME OVER...).
 *
 *  Quem decide o que acontece ao terminar (gravar o recorde, voltar ao
 *  menu...) é main.js: este módulo avisa através dos callbacks `on`.
 * ===================================================================== */
(function (root) {
  'use strict';

  var E = root.PongEngine, C = E.C, A = root.PongAudio;

  // Cores do fósforo (iguais às variáveis CSS)
  var GREEN = '#3dff72', GREEN_HI = '#c9ffd8', DIM = '#1d8f40', BG = 'rgba(1, 11, 4, 0.42)';

  // Fonte de píxeis 3x5 para os números (independente de fontes do sistema)
  var DIGITS = {
    '0': ['111', '101', '101', '101', '111'], '1': ['010', '110', '010', '010', '111'],
    '2': ['111', '001', '111', '100', '111'], '3': ['111', '001', '111', '001', '111'],
    '4': ['101', '101', '111', '001', '001'], '5': ['111', '100', '111', '001', '111'],
    '6': ['111', '100', '111', '101', '111'], '7': ['111', '001', '010', '010', '010'],
    '8': ['111', '101', '111', '101', '111'], '9': ['111', '101', '111', '001', '111']
  };

  var el = {}, ctx, st = null, raf = 0, last = 0;
  var paused = false, over = false, active = false, awaiting = false;
  var keys = { up: false, down: false };
  var pad = { up: false, down: false };
  var pointerY = null;                      // posição do toque/rato em coordenadas do campo
  var info = { nickname: '', best: 0 };
  var on = { over: null, restart: null, menu: null };
  var overlayMode = '';                     // '', 'pause', 'over', 'wait'

  /* ------------------------------------------------------------ inicialização */
  function init(handlers) {
    on = handlers || on;
    el.view = document.getElementById('view-game');
    el.canvas = document.getElementById('pong-canvas');
    el.name = document.getElementById('hud-name');
    el.level = document.getElementById('hud-level');
    el.best = document.getElementById('hud-best');
    el.ov = document.getElementById('overlay-msg');
    el.ovTitle = document.getElementById('overlay-title');
    el.ovL = [1, 2, 3].map(function (i) { return document.getElementById('overlay-l' + i); });
    el.ovActions = document.getElementById('overlay-actions');
    el.btnPause = document.getElementById('btn-pause');
    el.btnRestart = document.getElementById('btn-restart');
    el.btnMenu = document.getElementById('btn-menu');
    el.btnSound = document.getElementById('btn-sound');
    ctx = el.canvas.getContext('2d');

    el.btnPause.addEventListener('click', function () { A.click(); togglePause(); });
    el.btnRestart.addEventListener('click', function () { A.click(); requestRestart(); });
    el.btnMenu.addEventListener('click', function () { A.click(); requestMenu(); });
    el.btnSound.addEventListener('click', function () { if (on.sound) on.sound(); });

    // Teclado
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    root.addEventListener('blur', function () { clearKeys(); if (active && !over && !paused) pause(); });
    document.addEventListener('visibilitychange', function () { if (document.hidden && active && !over && !paused) pause(); });

    // Toque / rato: arrastar sobre o campo move a raquete
    el.canvas.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      el.canvas.setPointerCapture && el.canvas.setPointerCapture(e.pointerId);
      setPointer(e);
    });
    el.canvas.addEventListener('pointermove', function (e) { if (pointerY !== null) setPointer(e); });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (n) {
      el.canvas.addEventListener(n, function () { pointerY = null; });
    });
    bindPad('pad-up', 'up'); bindPad('pad-down', 'down');

    draw();
  }

  function setPointer(e) {
    var r = el.canvas.getBoundingClientRect();
    pointerY = ((e.clientY - r.top) / r.height) * C.H;
  }

  function bindPad(id, dir) {
    var b = document.getElementById(id);
    function down(e) { e.preventDefault(); pad[dir] = true; b.classList.add('down'); }
    function up() { pad[dir] = false; b.classList.remove('down'); }
    b.addEventListener('pointerdown', down);
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (n) { b.addEventListener(n, up); });
    b.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }

  function clearKeys() { keys.up = keys.down = false; pad.up = pad.down = false; pointerY = null; }

  function typing(e) {
    var t = e.target && e.target.tagName;
    return t === 'INPUT' || t === 'TEXTAREA';
  }

  function onKeyDown(e) {
    if (!active || el.view.hidden || typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    var k = e.key;
    var handled = true;
    if (k === 'ArrowUp' || k === 'w' || k === 'W') keys.up = true;
    else if (k === 'ArrowDown' || k === 's' || k === 'S') keys.down = true;
    else if (k === 'p' || k === 'P' || k === 'Escape') { if (!over && !awaiting) togglePause(); }
    else if (k === 'r' || k === 'R') requestRestart();
    else if (k === 'm' || k === 'M') { if (on.sound) on.sound(); }
    else if (k === ' ' || k === 'Enter') {
      if (e.target && e.target.tagName === 'BUTTON') handled = false;     // deixa o botão focado reagir
      else if (over) requestRestart();
      else if (paused) resume();
      else handled = false;
    } else handled = false;
    if (handled) e.preventDefault();
  }
  function onKeyUp(e) {
    var k = e.key;
    if (k === 'ArrowUp' || k === 'w' || k === 'W') keys.up = false;
    else if (k === 'ArrowDown' || k === 's' || k === 'S') keys.down = false;
  }

  /* ------------------------------------------------------------ ciclo de vida */
  /** Mostra o ecrã de jogo com uma mensagem de espera (ex.: a abrir sessão). */
  function open(nickname, best) {
    info.nickname = nickname; info.best = best || 0;
    el.name.textContent = 'PLAYER: ' + nickname;
    setBest(info.best);
    el.view.hidden = false;
    active = true; over = false; paused = false; awaiting = true;
    st = E.create();
    clearKeys();
    updateHud();
    updatePauseButton();
    showOverlay('wait', 'LOADING', ['OPENING GAME SESSION...']);
    cancelLoop();
    draw(true);
  }

  /** Começa de facto a partida (contagem 3-2-1 e serviço). */
  function begin() {
    awaiting = false; over = false; paused = false;
    st = E.create();
    hideOverlay();
    updateHud(); updatePauseButton();
    last = 0;
    cancelLoop();
    raf = requestAnimationFrame(loop);
  }

  function stop() { cancelLoop(); active = false; awaiting = false; clearKeys(); hideOverlay(); }
  function cancelLoop() { if (raf) cancelAnimationFrame(raf); raf = 0; }

  function loop(ts) {
    raf = requestAnimationFrame(loop);
    if (!last) last = ts;
    var dt = Math.min(0.05, (ts - last) / 1000);
    last = ts;
    if (!paused && !over) advance(dt);
    draw();
  }

  function currentInput() {
    var dir = (keys.down || pad.down ? 1 : 0) - (keys.up || pad.up ? 1 : 0);
    if (dir) return { dir: dir };
    if (pointerY !== null) return { targetY: pointerY };
    return { dir: 0 };
  }

  function advance(dt, input) {
    var ev = E.update(st, dt, input || currentInput());
    for (var i = 0; i < ev.length; i++) handleEvent(ev[i]);
  }

  function handleEvent(e) {
    switch (e.type) {
      case 'hit': A.hit(e.who === 'player'); break;
      case 'wall': A.wall(); break;
      case 'tick': A.tick(); break;
      case 'serve': A.serve(); break;
      case 'point': A.point(); updateHud(); break;
      case 'cpupoint': A.cpuPoint(); updateHud(); break;
      case 'over': finish(); break;
    }
  }

  function finish() {
    over = true; paused = false;
    A.gameOver();
    updatePauseButton();
    showOverlay('over', 'GAME OVER', ['SCORE ' + pad3(st.score), 'SAVING SCORE...'], [
      { label: '[ PLAY AGAIN ]', fn: requestRestart, id: 'ov-again', disabled: true },
      { label: '[ MENU ]', fn: requestMenu, id: 'ov-menu' }
    ]);
    if (on.over) on.over(st.score);
  }

  /** main.js chama isto quando o servidor responde. lines: [{t, cls}] */
  function setOverResult(lines) {
    if (!over) return;
    el.ovL.forEach(function (n, i) {
      var l = lines[i];
      n.textContent = l ? l.t : '';
      n.className = 'overlay-line' + (l && l.cls ? ' ' + l.cls : '');
    });
    var again = document.getElementById('ov-again');
    if (again) again.disabled = false;
  }

  function pause() {
    if (over || paused || awaiting) return;
    paused = true; updatePauseButton();
    showOverlay('pause', 'PAUSED', ['PRESS P OR SPACE TO RESUME'], [
      { label: '[ RESUME ]', fn: resume, id: 'ov-resume' }
    ]);
  }
  function resume() {
    if (!paused) return;
    paused = false; last = 0; updatePauseButton(); hideOverlay();
  }
  function togglePause() { paused ? resume() : pause(); }

  function requestRestart() { if (awaiting) return; if (on.restart) on.restart({ score: st ? st.score : 0, over: over }); }
  function requestMenu() { if (on.menu) on.menu({ score: st ? st.score : 0, over: over }); }

  /* ------------------------------------------------------------ interface */
  function pad3(n) { return ('00' + n).slice(-3); }
  function setBest(b) { info.best = b; el.best.textContent = 'BEST ' + pad3(b); }
  function updateHud() {
    if (!st) return;
    el.level.textContent = 'LEVEL ' + ('0' + (E.level(st.score) + 1)).slice(-2);
    if (st.score > info.best && !over) { /* o melhor só muda depois de gravado */ }
  }
  function updatePauseButton() {
    el.btnPause.textContent = paused ? '[ RESUME ]' : '[ PAUSE ]';
    el.btnPause.disabled = over || awaiting;
  }
  function setSoundLabel(muted) { el.btnSound.textContent = muted ? '[ SOUND OFF ]' : '[ SOUND ON ]'; }

  function showOverlay(mode, title, lines, actions) {
    overlayMode = mode;
    el.ovTitle.textContent = title;
    el.ovL.forEach(function (n, i) { n.textContent = lines && lines[i] ? lines[i] : ''; n.className = 'overlay-line'; });
    el.ovActions.textContent = '';
    (actions || []).forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'term-btn'; b.textContent = a.label; b.id = a.id; b.disabled = !!a.disabled;
      b.addEventListener('click', function () { A.click(); a.fn(); });
      el.ovActions.appendChild(b);
    });
    el.ov.hidden = false;
    var first = el.ovActions.querySelector('button:not(:disabled)');
    if (first && mode === 'pause') first.focus({ preventScroll: true });
  }
  function hideOverlay() { overlayMode = ''; el.ov.hidden = true; el.ovActions.textContent = ''; }

  /* ------------------------------------------------------------ desenho */
  function drawDigits(text, rightX, y, px) {
    // Desenha `text` alinhado à direita em rightX
    var w = text.length * 4 * px - px;
    var x = rightX - w;
    for (var i = 0; i < text.length; i++) {
      var g = DIGITS[text[i]];
      for (var r = 0; r < 5; r++) for (var c = 0; c < 3; c++)
        if (g[r][c] === '1') ctx.fillRect(x + (i * 4 + c) * px, y + r * px, px, px);
    }
  }
  function textWidth(text, px) { return text.length * 4 * px - px; }

  function draw(hard) {
    if (!ctx) return;
    // Persistência do fósforo: em vez de apagar, escurece o quadro anterior.
    ctx.globalAlpha = 1;
    ctx.fillStyle = hard ? 'rgb(1,11,4)' : BG;
    ctx.fillRect(0, 0, C.W, C.H);
    if (!st) return;

    ctx.shadowColor = 'rgba(61,255,114,.9)';
    ctx.shadowBlur = 10;
    ctx.fillStyle = GREEN;

    // Paredes
    ctx.fillRect(0, 0, C.W, 4);
    ctx.fillRect(0, C.H - 4, C.W, 4);

    // Rede central tracejada
    for (var y = 10; y < C.H - 10; y += 20) ctx.fillRect(C.W / 2 - 2, y, 4, 10);

    // Marcadores (jogador à esquerda, CPU à direita)
    ctx.fillStyle = GREEN;
    drawDigits(String(st.score), C.W / 2 - 40, 22, 10);
    ctx.fillStyle = DIM;
    ctx.shadowBlur = 6;
    drawDigits(String(st.cpuPoints), C.W / 2 + 40 + textWidth(String(st.cpuPoints), 10), 22, 10);

    // Raquetes
    ctx.shadowBlur = 12; ctx.fillStyle = GREEN;
    ctx.fillRect(C.PLAYER_X, Math.round(st.playerY), C.PADDLE_W, C.PADDLE_H);
    ctx.fillStyle = GREEN_HI;
    ctx.fillRect(C.CPU_X, Math.round(st.cpuY), C.PADDLE_W, C.PADDLE_H);

    // Bola (pisca durante a pausa antes do serviço)
    var showBall = st.phase === 'play' || (st.phase === 'serve' && Math.floor(st.time * 8) % 2 === 0) || st.phase === 'over';
    if (showBall) {
      ctx.fillStyle = '#e6ffee'; ctx.shadowBlur = 14;
      ctx.fillRect(Math.round(st.ball.x), Math.round(st.ball.y), C.BALL, C.BALL);
    }

    // Contagem inicial 3-2-1
    if (st.phase === 'countdown') {
      var n = String(Math.max(1, Math.ceil(st.timer)));
      ctx.fillStyle = GREEN_HI; ctx.shadowBlur = 16;
      var px = 18;
      drawDigits(n, C.W / 2 + textWidth(n, px) / 2, C.H / 2 - 5 * px / 2, px);
    }
    ctx.shadowBlur = 0;
  }

  /* ------------------------------------------------------------ API */
  root.PongGame = {
    init: init, open: open, begin: begin, stop: stop,
    pause: pause, resume: resume, setBest: setBest, setOverResult: setOverResult,
    setSoundLabel: setSoundLabel,
    isActive: function () { return active; },
    isOver: function () { return over; },
    isPaused: function () { return paused; },
    score: function () { return st ? st.score : 0; },
    // Auxiliares para testes automáticos (não são usados pelo jogo)
    _state: function () { return st; },
    _advance: function (sec, input) { if (st && !over) { advance(sec, input || { dir: 0 }); } }
  };
})(window);
