/* =====================================================================
 *  PONG.EXE — aplicação (liga tudo: monitor, arranque, menu, jogo, ranking)
 * =====================================================================
 *  Fluxo:  OFF ──[POWER]──▶ feixe CRT ──▶ BOOT ──▶ MENU ──[START]──▶ JOGO
 *                                                    ▲                 │
 *                                                    └──── [MENU] ◀────┘
 * ===================================================================== */
(function (root) {
  'use strict';

  var A = root.PongAudio, API = root.PongApi, Boot = root.PongBoot, Game = root.PongGame;
  var CFG = root.PONG_CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };

  var monitor, screen, content, beam;
  var epoch = 0;                    // incrementa a cada ligar/desligar para cancelar passos antigos
  var transitioning = false;
  var hallTimer = 0, hallCache = null, hallError = null;
  var rankedSession = false;        // a partida atual tem sessão válida no servidor?
  var reduced = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var T = reduced ? 0.35 : 1;       // fator de tempo das animações

  /* ------------------------------------------------------------ utilitários */
  function sget(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function sset(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* ignora */ } }
  function lget(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lset(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignora */ } }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }

  /** Anima com a Web Animations API e devolve uma promessa. */
  function anim(elm, frames, opts) {
    opts = opts || {};
    if (!elm.animate) { return Promise.resolve(); }
    var a = elm.animate(frames, { duration: (opts.duration || 300) * T, easing: opts.easing || 'linear', fill: 'forwards' });
    return a.finished.catch(function () { /* cancelada */ }).then(function () { return a; });
  }

  function showView(name) {
    ['boot', 'menu', 'game'].forEach(function (v) { $('view-' + v).hidden = (v !== name); });
  }

  /* ------------------------------------------------------------ ECRÃ CRT: ligar / desligar */

  /** Ponto -> linha -> ecrã cheio, com estabilização da imagem. */
  async function beamOn(my) {
    content.style.opacity = '0';
    beam.style.opacity = '0';
    A.crtOn();

    // 1) Ponto luminoso no centro
    await anim(beam, [
      { width: '1.3cqw', height: '1.3cqw', opacity: 0 },
      { width: '1.3cqw', height: '1.3cqw', opacity: 1, offset: .35 },
      { width: '1.1cqw', height: '1.1cqw', opacity: .85, offset: .6 },
      { width: '1.3cqw', height: '1.3cqw', opacity: 1 }
    ], { duration: 650 });
    if (my !== epoch) return false;

    // 2) O ponto estica-se numa linha horizontal
    await anim(beam, [
      { width: '1.3cqw', height: '1.3cqw', opacity: 1 },
      { width: '104cqw', height: '.55cqw', opacity: 1 }
    ], { duration: 650, easing: 'cubic-bezier(.75,0,.85,.35)' });
    if (my !== epoch) return false;
    await wait(160 * T);

    // 3) A linha abre-se na vertical até preencher o ecrã; o conteúdo aparece com ela
    content.style.opacity = '';
    content.animate([{ clipPath: 'inset(49.6% 0 49.6% 0)' }, { clipPath: 'inset(0% 0 0% 0)' }],
                    { duration: 720 * T, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' });
    screen.classList.add('stabilize');
    setTimeout(function () { screen.classList.remove('stabilize'); }, 1150 * T);
    await anim(beam, [
      { width: '104cqw', height: '.55cqw', opacity: 1, background: '#e6ffee' },
      { width: '104cqw', height: '112cqh', opacity: .9, background: '#7dffa0', offset: .75 },
      { width: '104cqw', height: '112cqh', opacity: 0, background: '#3dff72' }
    ], { duration: 820, easing: 'cubic-bezier(.2,.7,.2,1)' });
    beam.getAnimations().forEach(function (a) { a.cancel(); });
    beam.style.opacity = '0';
    return my === epoch;
  }

  /** Imagem colapsa numa linha, depois num ponto que se apaga devagar (persistência do fósforo). */
  async function beamOff(my) {
    A.crtOff();
    content.animate([
      { clipPath: 'inset(0% 0 0% 0)', filter: 'brightness(1)' },
      { clipPath: 'inset(48.8% 0 48.8% 0)', filter: 'brightness(3)', offset: .85 },
      { clipPath: 'inset(49.7% 0 49.7% 0)', filter: 'brightness(4)' }
    ], { duration: 300 * T, easing: 'cubic-bezier(.6,0,.9,.4)', fill: 'forwards' });
    beam.style.background = '#e6ffee';
    await anim(beam, [
      { width: '104cqw', height: '0cqw', opacity: 0 },
      { width: '104cqw', height: '.55cqw', opacity: 1, offset: .12 },
      { width: '104cqw', height: '.55cqw', opacity: 1 }
    ], { duration: 300, easing: 'ease-out' });
    if (my !== epoch) return;
    monitor.dataset.power = 'off';                       // o ecrã passa a "vidro apagado"
    content.getAnimations().forEach(function (a) { a.cancel(); });
    await anim(beam, [
      { width: '104cqw', height: '.55cqw', opacity: 1 },
      { width: '1.5cqw', height: '1.5cqw', opacity: 1, offset: .75 },
      { width: '1.2cqw', height: '1.2cqw', opacity: .9 }
    ], { duration: 380, easing: 'cubic-bezier(.6,0,.9,.5)' });
    if (my !== epoch) return;
    await anim(beam, [
      { width: '1.2cqw', height: '1.2cqw', opacity: .9 },
      { width: '.5cqw', height: '.5cqw', opacity: 0 }
    ], { duration: 1100, easing: 'ease-out' });
    if (my !== epoch) return;
    beam.getAnimations().forEach(function (a) { a.cancel(); });
    beam.style.opacity = '0';
  }

  /* ------------------------------------------------------------ POWER */
  function setPowerUi(state) {
    monitor.dataset.power = state;
    $('power-btn').setAttribute('aria-pressed', state === 'off' ? 'false' : 'true');
  }

  async function powerOn(opts) {
    opts = opts || {};
    if (transitioning && !opts.force) return;
    var my = ++epoch;
    transitioning = true;
    A.init();
    stopHallRefresh();
    Game.stop();
    showView('none');

    setPowerUi('booting');
    var ok = await beamOn(my);
    if (!ok) { transitioning = false; return; }

    var res = await Boot.run();
    if (my !== epoch) return;
    sset('pong.booted', '1');
    transitioning = false;
    await enterMenu(res);
  }

  /** Desliga. `silent` evita animações (usado pelo reboot rápido). */
  async function powerOff() {
    var my = ++epoch;
    transitioning = true;
    Boot.skip();
    stopHallRefresh();
    Game.stop();
    await beamOff(my);
    if (my !== epoch) return;
    showView('none');
    setPowerUi('off');
    $('power-tip').hidden = false;
    transitioning = false;
  }

  function onPowerPress() {
    A.init(); A.click();
    if (monitor.dataset.power === 'off') powerOn({ force: true }); else powerOff();
  }

  async function reboot() {
    A.init();
    sset('pong.booted', '');
    if (monitor.dataset.power !== 'off') await powerOff();
    await wait(650 * T);
    powerOn({ force: true });
  }

  /** Se já arrancou nesta visita, o monitor aparece ligado e sem a sequência. */
  function restoreOn() {
    setPowerUi('on');
    content.style.opacity = '';
    enterMenu({ skipped: true, hall: null, quiet: true });
  }

  /* ------------------------------------------------------------ MENU */
  var nickInput, nickMsg, statusText;

  async function enterMenu(res) {
    res = res || {};
    Game.stop();
    showView('menu');
    setPowerUi('on');
    setMsg('');
    setStatus('SYSTEM READY');
    if (!res.quiet) A.ready();

    var last = API.lastNick();
    if (!nickInput.value) nickInput.value = last;
    if (!(root.matchMedia && root.matchMedia('(pointer: coarse)').matches)) nickInput.focus({ preventScroll: true });

    if (res.hall) { hallCache = res.hall; hallError = null; renderHall(); }
    else { renderHall(); refreshHall(); }
    startHallRefresh();
    updateKeyPanel();
  }

  function setMsg(t, err) { nickMsg.textContent = t || ''; nickMsg.className = 'form-msg' + (err ? ' err' : ''); }
  function setStatus(t) { statusText.textContent = t; }

  /* --- Hall of Fame */
  function renderHall() {
    var list = $('hall-list'), mode = $('hall-mode'), foot = $('hall-foot');
    var me = (API.current() && API.current().nickname) || API.lastNick();
    list.textContent = '';

    if (!API.isRemote()) mode.textContent = 'LOCAL MODE - NOT GLOBAL';
    else if (hallError && !hallCache) mode.textContent = 'OFFLINE';
    else mode.textContent = 'GLOBAL RANKING';

    if (!hallCache) {
      list.appendChild(emptyRow(hallError ? API.describe(hallError) : 'LOADING...'));
    } else if (!hallCache.length) {
      list.appendChild(emptyRow('NO RECORDS YET. BE THE FIRST!'));
    } else {
      hallCache.forEach(function (r) {
        var li = document.createElement('li');
        if (r.rank <= 3) li.className = 'top';
        if (me && r.nickname === me) li.className += ' me';
        li.appendChild(span('r', pad(r.rank, 2)));
        li.appendChild(span('n', r.nickname));
        li.appendChild(span('d', ''));
        li.appendChild(span('s', pad(r.best_score, 3)));
        list.appendChild(li);
      });
    }
    foot.textContent = hallError && hallCache ? 'CONNECTION LOST - SHOWING LAST DATA' : 'TOP ' + (CFG.HALL_SIZE || 20) + ' - BEST SCORE PER PLAYER';
  }
  function span(c, t) { var s = document.createElement('span'); s.className = c; s.textContent = t; return s; }
  function emptyRow(t) { var li = document.createElement('li'); li.className = 'empty'; li.textContent = t; return li; }

  function refreshHall() {
    return API.hallOfFame().then(function (h) { hallCache = h; hallError = null; }, function (e) { hallError = e; })
      .then(function () { if (!$('view-menu').hidden) renderHall(); });
  }
  function startHallRefresh() {
    stopHallRefresh();
    hallTimer = setInterval(function () { if (!document.hidden && !$('view-menu').hidden) refreshHall(); }, CFG.HALL_REFRESH_MS || 30000);
  }
  function stopHallRefresh() { if (hallTimer) clearInterval(hallTimer); hallTimer = 0; }

  /* --- Chave de jogador */
  function updateKeyPanel() {
    var nick = API.normNick(nickInput.value) || API.lastNick() || '-';
    $('key-nick').textContent = nick;
    $('key-value').textContent = API.getKeyFor(nick) || 'NONE YET (START A GAME FIRST)';
  }

  async function importKey() {
    var nick = API.normNick(nickInput.value), key = $('key-import').value.trim();
    if (!API.validNick(nick)) { setMsg('TYPE YOUR NAME FIRST', true); A.error(); nickInput.focus(); return; }
    if (!key) { setMsg('PASTE YOUR PLAYER KEY', true); A.error(); return; }
    setMsg('CHECKING KEY...');
    try {
      var r = await API.login(nick, key);
      $('key-import').value = '';
      setMsg('KEY ACCEPTED. WELCOME BACK, ' + r.nickname, false);
      A.ok(); updateKeyPanel(); openKeyPanel(false); refreshHall();
    } catch (e) { setMsg(API.describe(e), true); A.error(); }
  }

  /* ------------------------------------------------------------ INÍCIO DE JOGO */
  var busy = false;

  async function onStart(ev) {
    ev.preventDefault();
    if (busy) return;
    var nick = API.normNick(nickInput.value);
    nickInput.value = nick;
    if (!API.validNick(nick)) {
      setMsg(API.describe({ code: 'INVALID_NICKNAME' }), true); A.error(); nickInput.focus(); return;
    }
    busy = true; $('start-btn').disabled = true;
    setMsg('CONNECTING...'); A.click();
    try {
      var p = await API.login(nick);
      setMsg('');
      await startGame(p);
    } catch (e) {
      // Servidor inacessível: deixa jogar sem ranking em vez de bloquear
      if (e && (e.code === 'NETWORK' || e.code === 'NOT_CONFIGURED' || /^HTTP_5/.test(e.code))) {
        setMsg(API.describe(e) + ' - PLAYING UNRANKED', true); A.error();
        await wait(900);
        await startGame({ nickname: nick, best_score: 0, offline: true });
      } else {
        setMsg(API.describe(e), true); A.error();
        if (e && e.code === 'NICKNAME_TAKEN') { openKeyPanel(true); }
      }
    }
    busy = false; $('start-btn').disabled = false;
  }

  /** Abre sessão no servidor e começa a partida. */
  async function startGame(p) {
    var my = epoch;
    stopHallRefresh();
    showView('game');
    Game.open(p.nickname, p.best_score);
    rankedSession = false;
    if (!p.offline) {
      try { rankedSession = await API.startSession(); }
      catch (e) { rankedSession = false; }
    }
    if (my !== epoch || !Game.isActive()) return;
    $('hud-best').textContent = rankedSession ? 'BEST ' + pad(p.best_score, 3) : 'UNRANKED';
    Game.begin();
  }

  /* ------------------------------------------------------------ FIM DE JOGO / GRAVAR */
  function fmtRank(r) { return r ? 'RANK #' + r : ''; }

  async function onGameOver(score) {
    var base = 'SCORE ' + pad(score, 3);
    if (!rankedSession) {
      Game.setOverResult([{ t: base }, { t: 'UNRANKED GAME - NOT SAVED', cls: 'warn' }]);
      return;
    }
    if (score === 0) { Game.setOverResult([{ t: base }, { t: 'SCORE SOMETHING TO ENTER THE HALL OF FAME' }]); return; }
    try {
      var r = await API.submitScore(score);
      if (!r.accepted) {
        A.error();
        Game.setOverResult([{ t: base }, { t: API.describe({ code: r.reason }), cls: 'warn' }]);
        return;
      }
      Game.setBest(r.best_score);
      if (r.new_record) {
        A.record();
        Game.setOverResult([{ t: base }, { t: '*** NEW RECORD ***', cls: 'blink' }, { t: fmtRank(r.rank) + ' IN THE HALL OF FAME' }]);
      } else {
        Game.setOverResult([{ t: base }, { t: 'YOUR BEST: ' + pad(r.best_score, 3) }, { t: fmtRank(r.rank) }]);
      }
      refreshHall();
    } catch (e) {
      A.error();
      Game.setOverResult([{ t: base }, { t: 'COULD NOT SAVE SCORE', cls: 'warn' }, { t: API.describe(e), cls: 'warn' }]);
    }
  }

  /** Sair a meio de uma partida (RESTART / MENU): guarda os pontos já feitos. */
  function submitQuiet(info) {
    if (info.over || !rankedSession || info.score <= 0) return Promise.resolve();
    rankedSession = false;
    return API.submitScore(info.score).then(function (r) { if (r && r.accepted) Game.setBest(r.best_score); }, function () { /* ignora */ });
  }

  async function onRestart(info) {
    var p = API.current();
    if (!p || busy) return;
    busy = true;
    await submitQuiet(info);
    var best = parseInt(($('hud-best').textContent.match(/\d+/) || [0])[0], 10) || 0;
    try { await startGame({ nickname: p.nickname, best_score: best }); } finally { busy = false; }
  }

  async function onMenu(info) {
    await submitQuiet(info);
    Game.stop();
    hallCache = hallCache || null;
    await enterMenu({ quiet: true });
    setStatus('SYSTEM READY');
  }

  /* ------------------------------------------------------------ SOM, BRILHO, CONTRASTE */
  function syncSoundUi() {
    var m = A.isMuted();
    $('btn-sound-main').textContent = 'SOUND: ' + (m ? 'OFF' : 'ON');
    Game.setSoundLabel(m);
  }
  function toggleSound() {
    A.init();
    A.setMuted(!A.isMuted());
    syncSoundUi();
    A.click();
  }

  var LEVELS = [0.72, 0.88, 1, 1.14, 1.3];
  var knob = { bright: 2, contrast: 2 };
  function applyKnobs() {
    var r = document.documentElement.style;
    r.setProperty('--bright', LEVELS[knob.bright]);
    r.setProperty('--contrast', LEVELS[knob.contrast]);
    $('knob-bright').style.setProperty('--rot', (knob.bright - 2) * 40 + 'deg');
    $('knob-contrast').style.setProperty('--rot', (knob.contrast - 2) * 40 + 'deg');
    lset('pong.knobs', JSON.stringify(knob));
  }
  function cycle(which) {
    A.init(); A.click();
    knob[which] = (knob[which] + 1) % LEVELS.length;
    applyKnobs();
  }

  /* ------------------------------------------------------------ Logótipo em píxeis */
  var FONT = {
    P: ['1111', '1001', '1001', '1111', '1000', '1000', '1000'],
    O: ['0110', '1001', '1001', '1001', '1001', '1001', '0110'],
    N: ['1001', '1101', '1101', '1011', '1011', '1001', '1001'],
    G: ['0111', '1000', '1000', '1011', '1001', '1001', '0111']
  };
  function drawLogo(text) {
    var svg = $('logo-svg'), x = 0, rects = '';
    for (var i = 0; i < text.length; i++) {
      var g = FONT[text[i]];
      for (var r = 0; r < g.length; r++) for (var c = 0; c < g[r].length; c++)
        if (g[r][c] === '1') rects += '<rect x="' + (x + c) + '" y="' + r + '" width="1" height="1"/>';
      x += 5;
    }
    svg.setAttribute('viewBox', '0 0 ' + (x - 1) + ' 7');
    svg.innerHTML = rects;
  }

  /* ------------------------------------------------------------ ARRANQUE DA APP */
  function openKeyPanel(open) {
    var panel = $('key-panel'), btn = $('key-toggle');
    var show = typeof open === 'boolean' ? open : panel.hidden;
    panel.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
    if (show) updateKeyPanel();
  }

  function init() {
    monitor = $('monitor'); screen = $('screen'); content = $('crt-content'); beam = $('beam');
    nickInput = $('nick'); nickMsg = $('nick-msg'); statusText = $('sys-status-text');

    drawLogo('PONG');
    Boot.init();
    Game.init({ over: onGameOver, restart: onRestart, menu: onMenu, sound: toggleSound });

    try { var k = JSON.parse(lget('pong.knobs')); if (k) { knob.bright = k.bright | 0; knob.contrast = k.contrast | 0; } } catch (e) { /* valores por omissão */ }
    applyKnobs();
    syncSoundUi();

    $('power-btn').addEventListener('click', onPowerPress);
    screen.addEventListener('click', function () { if (monitor.dataset.power === 'off') onPowerPress(); });
    $('knob-bright').addEventListener('click', function () { cycle('bright'); });
    $('knob-contrast').addEventListener('click', function () { cycle('contrast'); });
    $('btn-sound-main').addEventListener('click', toggleSound);
    $('btn-reboot').addEventListener('click', reboot);

    $('login-form').addEventListener('submit', onStart);
    nickInput.addEventListener('input', function () {
      // Só permite os caracteres válidos (o servidor valida outra vez)
      var v = nickInput.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      if (v !== nickInput.value) nickInput.value = v;
      if (nickMsg.textContent) setMsg('');
      updateKeyPanel();
    });
    nickInput.addEventListener('keydown', function () { A.key(); });
    $('key-toggle').addEventListener('click', function () { A.click(); openKeyPanel(); });
    $('key-close').addEventListener('click', function () { A.click(); openKeyPanel(false); $('key-toggle').focus(); });
    $('key-import-btn').addEventListener('click', importKey);
    $('key-import').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); importKey(); } });

    // Se já arrancou nesta visita, o computador aparece ligado (sem repetir o arranque).
    if (sget('pong.booted') === '1') restoreOn();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // Para testes automáticos
  root.__pong = { powerOn: powerOn, powerOff: powerOff, reboot: reboot };
})(window);
