/* =====================================================================
 *  PONG.EXE — sequência de arranque (BIOS / POST)
 * =====================================================================
 *  Não é só texto a aparecer: a linha "HALL OF FAME LINK" faz mesmo um
 *  pedido à base de dados enquanto o "computador" arranca, e o resultado
 *  (OK / OFFLINE) depende da ligação real. A barra de carregamento avança
 *  de forma irregular, com pausas como uma drive de disquetes.
 *
 *  Pode ser interrompida com SKIP BOOT (botão, Esc, Enter ou Espaço).
 * ===================================================================== */
(function (root) {
  'use strict';

  var A = root.PongAudio, API = root.PongApi;
  var SKIP = { skip: true };

  var el = {}, lines = [], skipped = false, running = false, wake = null;

  function init() {
    el.view = document.getElementById('view-boot');
    el.text = document.getElementById('boot-text');
    el.bar = document.getElementById('boot-bar');
    el.fill = document.getElementById('boot-bar-fill');
    el.pct = document.getElementById('boot-bar-pct');
    el.skip = document.getElementById('skip-boot');
    el.skip.addEventListener('click', skip);
    document.addEventListener('keydown', function (e) {
      if (!running) return;
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); skip(); }
    });
  }

  function skip() {
    if (!running) return;
    skipped = true;
    if (wake) wake();              // acorda qualquer espera em curso
  }

  /** Espera ms milissegundos; lança SKIP se o utilizador saltar a animação. */
  function sleep(ms) {
    return new Promise(function (res, rej) {
      if (skipped) return rej(SKIP);
      var t = setTimeout(function () { wake = null; skipped ? rej(SKIP) : res(); }, ms);
      wake = function () { clearTimeout(t); wake = null; rej(SKIP); };
    });
  }

  /* ------------------------------------------------------------ desenho */
  function render(cursor) {
    el.text.textContent = lines.join('\n') + (cursor === false ? '' : '█');
  }

  /** Escreve texto letra a letra na última linha, com som de teclas. */
  async function type(text, cps) {
    var delay = 1000 / (cps || 38);
    for (var i = 0; i < text.length; i++) {
      lines[lines.length - 1] += text[i];
      render();
      if (text[i] !== ' ' && i % 2 === 0) A.key();
      await sleep(delay * (0.7 + Math.random() * 0.8));
    }
  }
  function newline() { lines.push(''); render(); }

  function dots(label) { return label + new Array(Math.max(2, 20 - label.length)).join('.') + ' '; }

  /* ------------------------------------------------------------ passos */
  async function stepMemory() {
    await type(dots('MEMORY CHECK'), 60);
    var base = lines[lines.length - 1];
    for (var k = 64; k <= 640; k += 64) {          // contagem de memória em curso
      lines[lines.length - 1] = base + k + 'K';
      render(); A.key();
      await sleep(70 + Math.random() * 40);
    }
    lines[lines.length - 1] = base + 'OK';
    render(); A.ok();
    await sleep(160);
    A.post();                                      // beep do BIOS
    await sleep(280);
  }

  async function stepSimple(label, res) {
    newline();
    await type(dots(label), 60);
    await sleep(260 + Math.random() * 240);
    lines[lines.length - 1] += res;
    render(); A.ok();
    await sleep(160);
  }

  /** Teste real à base de dados, com pontinhos animados enquanto espera. */
  async function stepNetwork(result) {
    newline();
    await type(dots('HALL OF FAME LINK'), 60);
    var t0 = Date.now();
    // Espera pelo menos ~0,8 s (para se ver) e no máximo ~5 s.
    var done = false;
    result.promise.then(function () { done = true; }, function () { done = true; });
    while (!(done && Date.now() - t0 > 800) && Date.now() - t0 < 5000) {
      A.disk();
      await sleep(180);
    }
    var label = !API.isRemote() ? 'LOCAL MODE' : (result.ok ? 'OK' : 'OFFLINE');
    lines[lines.length - 1] += label;
    render();
    if (result.ok || !API.isRemote()) A.ok(); else A.error();
    await sleep(240);
  }

  async function stepLoad() {
    newline(); newline();
    await type('LOADING PONG.EXE...', 40);
    el.bar.hidden = false;
    var p = 0;
    function set(v) {
      p = Math.min(100, v);
      el.fill.style.setProperty('--p', (p / 100).toFixed(3));
      el.pct.textContent = Math.floor(p) + '%';
    }
    set(0);
    while (p < 100) {
      // Avança aos solavancos: blocos pequenos, com pausas ("seek" da drive)
      var step = 2 + Math.random() * 9;
      if (p > 40 && p < 48) step = 1;
      set(p + step);
      A.disk();
      var pause = 50 + Math.random() * 90;
      if (Math.random() < 0.12) pause += 280 + Math.random() * 260;
      await sleep(pause);
    }
    await sleep(380);
  }

  /* ------------------------------------------------------------ principal */
  /**
   * Corre o arranque. Devolve { skipped, hall } onde `hall` é a lista já
   * obtida do servidor (ou null) para o menu a mostrar logo.
   */
  async function run() {
    running = true; skipped = false; lines = [''];
    el.bar.hidden = true; el.fill.style.setProperty('--p', '0'); el.pct.textContent = '0%';
    el.view.hidden = false;
    render();

    // O pedido ao servidor começa já, em paralelo com a animação.
    var net = { ok: false, hall: null, error: null };
    net.promise = API.hallOfFame().then(
      function (h) { net.ok = true; net.hall = h; },
      function (e) { net.ok = false; net.error = e; }
    );

    try {
      await sleep(500);
      await type('PERSONAL COMPUTER SYSTEM', 34);
      newline();
      await type('BIOS VERSION 1.0', 34);
      newline();
      await sleep(350);
      newline();
      await stepMemory();
      await stepSimple('KEYBOARD', 'OK');
      await stepSimple('VIDEO SYSTEM', 'OK');
      await stepNetwork(net);
      await stepLoad();
    } catch (e) {
      if (e !== SKIP) { running = false; throw e; }
    }

    running = false; wake = null;
    var wasSkipped = skipped;
    el.view.hidden = true;
    // Se saltou o arranque, ainda esperamos (um pouco) pela resposta do servidor.
    if (wasSkipped) {
      await Promise.race([net.promise, new Promise(function (r) { setTimeout(r, 1500); })]);
    }
    return { skipped: wasSkipped, hall: net.ok ? net.hall : null, error: net.error };
  }

  root.PongBoot = { init: init, run: run, skip: skip, isRunning: function () { return running; } };
})(window);
