/* =====================================================================
 *  PONG.EXE — áudio retro (Web Audio API, tudo sintetizado)
 * =====================================================================
 *  Não há ficheiros de som: cada efeito é gerado com osciladores e
 *  ruído. Os navegadores só permitem áudio depois de um clique, por isso
 *  o contexto é criado no primeiro gesto do utilizador (botão POWER).
 *  O som pode ser silenciado a qualquer momento (botão SOUND ou tecla M)
 *  e a escolha fica guardada no navegador.
 * ===================================================================== */
(function (root) {
  'use strict';

  var ctx = null, master = null, noiseBuf = null;
  var muted = false;

  try { muted = localStorage.getItem('pong.muted') === '1'; } catch (e) { /* storage indisponível */ }

  /** Cria o AudioContext (tem de ser chamado a partir de um gesto do utilizador). */
  function init() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return true; }
    var AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return false;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.5;
      // Filtro passa-baixo: tira a aspereza e dá um tom de "altifalante pequeno".
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 7000;
      master.connect(lp); lp.connect(ctx.destination);
      // 1 s de ruído branco reutilizável
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      var d = noiseBuf.getChannelData(0);
      for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    } catch (e) { ctx = null; return false; }
    return true;
  }

  function ready() { return ctx && !muted; }

  function setMuted(m) {
    muted = !!m;
    try { localStorage.setItem('pong.muted', muted ? '1' : '0'); } catch (e) { /* ignora */ }
    if (master) master.gain.setTargetAtTime(muted ? 0 : 0.5, ctx.currentTime, 0.02);
    return muted;
  }
  function isMuted() { return muted; }

  /** Tom simples com envelope. */
  function tone(freq, dur, type, vol, when, slideTo) {
    if (!ready()) return;
    var t = ctx.currentTime + (when || 0);
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type || 'square';
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol || 0.15, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + dur + 0.02);
  }

  /** Rajada de ruído filtrado (cliques, disco, estática). */
  function noise(dur, vol, when, freq, q) {
    if (!ready()) return;
    var t = ctx.currentTime + (when || 0);
    var s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf; s.loop = true;
    f.type = 'bandpass'; f.frequency.value = freq || 1500; f.Q.value = q || 0.8;
    g.gain.setValueAtTime(vol || 0.1, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(master);
    s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
  }

  // ---------------------------------------------------------------- CRT
  /** Ligar o monitor: relé + desmagnetização (degauss) + assobio agudo. */
  function crtOn() {
    if (!ready()) return;
    var t = ctx.currentTime;
    // 1) "clunk" do interruptor / relé
    tone(110, 0.16, 'sine', 0.35, 0, 40);
    noise(0.05, 0.25, 0, 900, 1.2);
    // 2) degauss: zumbido de 50 Hz que oscila e decai (~1 s)
    var o = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sawtooth'; o2.type = 'sine';
    o.frequency.setValueAtTime(50, t + 0.1); o2.frequency.setValueAtTime(100, t + 0.1);
    var lfo = ctx.createOscillator(), lg = ctx.createGain();
    lfo.frequency.value = 9; lg.gain.value = 0.5;
    lfo.connect(lg); lg.connect(g.gain);
    g.gain.setValueAtTime(0.0001, t + 0.1);
    g.gain.exponentialRampToValueAtTime(0.28, t + 0.16);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.5);
    var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 400;
    o.connect(lp); o2.connect(lp); lp.connect(g); g.connect(master);
    o.start(t + 0.1); o2.start(t + 0.1); lfo.start(t + 0.1);
    o.stop(t + 1.6); o2.stop(t + 1.6); lfo.stop(t + 1.6);
    // 3) assobio do transformador de linhas: sobe e fica ténue
    var w = ctx.createOscillator(), wg = ctx.createGain();
    w.type = 'sine';
    w.frequency.setValueAtTime(900, t + 0.35);
    w.frequency.exponentialRampToValueAtTime(5200, t + 1.6);
    wg.gain.setValueAtTime(0.0001, t + 0.35);
    wg.gain.exponentialRampToValueAtTime(0.05, t + 1.0);
    wg.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
    w.connect(wg); wg.connect(master);
    w.start(t + 0.35); w.stop(t + 2.7);
  }

  /** Desligar: o "pop" característico e um zumbido que cai. */
  function crtOff() {
    if (!ready()) return;
    tone(800, 0.28, 'sine', 0.14, 0, 60);
    noise(0.08, 0.2, 0.22, 3000, 1);
    tone(70, 0.25, 'sine', 0.3, 0.2, 35);
  }

  // ---------------------------------------------------------------- Arranque
  function post() { tone(1000, 0.22, 'square', 0.14); }               // beep do BIOS
  function key() { noise(0.018, 0.05, 0, 2600 + Math.random() * 800, 2); } // tecla mecânica
  function disk() {                                                    // cabeça da drive
    noise(0.05, 0.08, 0, 500 + Math.random() * 500, 3);
    tone(120 + Math.random() * 60, 0.04, 'square', 0.03);
  }
  function ok() { tone(1320, 0.07, 'square', 0.08); }
  function ready_() { tone(660, 0.08, 'square', 0.12); tone(990, 0.12, 'square', 0.12, 0.09); }

  // ---------------------------------------------------------------- Jogo
  function hit(isPlayer) { tone(isPlayer ? 480 : 380, 0.06, 'square', 0.18); }
  function wall() { tone(220, 0.05, 'square', 0.14); }
  function point() { tone(880, 0.09, 'square', 0.16); tone(1320, 0.16, 'square', 0.16, 0.09); }
  function cpuPoint() { tone(160, 0.28, 'sawtooth', 0.18, 0, 80); }
  function tick() { tone(660, 0.07, 'square', 0.12); }
  function serve() { tone(990, 0.12, 'square', 0.14); }
  function gameOver() {
    tone(392, 0.2, 'square', 0.16, 0);
    tone(330, 0.2, 'square', 0.16, 0.22);
    tone(262, 0.2, 'square', 0.16, 0.44);
    tone(196, 0.6, 'sawtooth', 0.16, 0.66, 98);
  }
  function record() {
    var n = [523, 659, 784, 1047, 784, 1047, 1319];
    for (var i = 0; i < n.length; i++) tone(n[i], i === n.length - 1 ? 0.5 : 0.11, 'square', 0.14, i * 0.12);
  }
  function click() { tone(1800, 0.025, 'square', 0.07); }
  function error() { tone(140, 0.2, 'sawtooth', 0.16); }

  root.PongAudio = {
    init: init, isMuted: isMuted, setMuted: setMuted,
    crtOn: crtOn, crtOff: crtOff,
    post: post, key: key, disk: disk, ok: ok, ready: ready_,
    hit: hit, wall: wall, point: point, cpuPoint: cpuPoint, tick: tick, serve: serve,
    gameOver: gameOver, record: record, click: click, error: error
  };
})(window);
