/* =====================================================================
 *  PONG.EXE — camada de dados (Supabase via REST/RPC, sem bibliotecas)
 * =====================================================================
 *  O navegador NUNCA escreve nas tabelas. Só chama 4 funções do servidor
 *  (ver supabase/schema.sql):
 *      pong_register · pong_start_game · pong_submit_score · pong_hall_of_fame
 *
 *  Identidade: cada nickname tem uma "chave de jogador" aleatória (256 bit)
 *  criada neste navegador e guardada em localStorage. A base de dados
 *  guarda apenas o hash. É isso que permite ao jogador regressar e manter
 *  o seu recorde, e impede que outros gravem pontos com o mesmo nickname.
 *
 *  Modo local: se config.js estiver vazio, tudo funciona com localStorage
 *  (só para testes — o ranking NÃO é global).
 * ===================================================================== */
(function (root) {
  'use strict';

  var CFG = root.PONG_CONFIG || {};
  var REMOTE = !!(CFG.SUPABASE_URL && CFG.SUPABASE_KEY);
  var BASE = REMOTE ? CFG.SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/rpc/' : '';
  var TIMEOUT_MS = 8000;

  // Mesmas regras do servidor (o servidor repete sempre a validação).
  var NICK_RE = /^[A-Z0-9_-]{3,12}$/;
  var MIN_SEC_PER_POINT = 1.0;

  // Estado em memória
  var player = null;     // { nickname, playerId, secret }
  var sessionId = null;  // sessão de jogo aberta (modo remoto)
  var localSession = null;

  /* ------------------------------------------------------------ storage */
  function sget(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function sset(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignora */ } }
  function jget(k, d) { try { return JSON.parse(sget(k)) || d; } catch (e) { return d; } }

  /** Chaves por nickname: { "ANA": { secret, playerId } } */
  function keyring() { return jget('pong.keys', {}); }
  function saveKey(nick, entry) { var k = keyring(); k[nick] = entry; sset('pong.keys', JSON.stringify(k)); }

  function randomKey() {
    var a = new Uint8Array(32);
    (root.crypto || root.msCrypto).getRandomValues(a);
    var s = '';
    for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
    return s; // 64 caracteres hex
  }

  function normNick(n) { return String(n || '').trim().toUpperCase(); }
  function validNick(n) { return NICK_RE.test(normNick(n)); }

  /* ------------------------------------------------------------ erros */
  function ApiError(code, msg) {
    var e = new Error(msg || code);
    e.code = code;
    return e;
  }

  /** Texto para mostrar no terminal. */
  function describe(err) {
    var map = {
      INVALID_NICKNAME: 'INVALID NAME. USE 3-12 LETTERS, NUMBERS, _ OR -',
      NICKNAME_TAKEN: 'NAME ALREADY IN USE. USE YOUR PLAYER KEY TO RECOVER IT',
      INVALID_KEY: 'PLAYER KEY NOT RECOGNISED',
      RATE_LIMITED: 'TOO MANY REQUESTS. WAIT A MOMENT',
      NETWORK: 'NO CONNECTION TO HALL OF FAME SERVER',
      SCORE_REJECTED: 'SCORE REJECTED BY SERVER (IMPLAUSIBLE)',
      SESSION_EXPIRED: 'SESSION EXPIRED. SCORE NOT SAVED',
      SESSION_CLOSED: 'SESSION ALREADY CLOSED',
      INVALID_SESSION: 'INVALID SESSION',
      NOT_CONFIGURED: 'SERVER NOT CONFIGURED'
    };
    return map[err && err.code] || 'UNEXPECTED ERROR';
  }

  /* ------------------------------------------------------------ RPC */
  /** Chama uma função do Supabase. O servidor devolve JSON; erros => ApiError(código). */
  function rpc(fn, args) {
    var headers = { 'Content-Type': 'application/json', 'apikey': CFG.SUPABASE_KEY };
    // A chave legada "anon" é um JWT e pode seguir também em Authorization.
    // As novas chaves "sb_publishable_..." NÃO são JWT: só vão em "apikey".
    if (/^eyJ/.test(CFG.SUPABASE_KEY)) headers['Authorization'] = 'Bearer ' + CFG.SUPABASE_KEY;

    var ctl = ('AbortController' in root) ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, TIMEOUT_MS) : null;

    return fetch(BASE + fn, {
      method: 'POST', headers: headers, body: JSON.stringify(args || {}),
      signal: ctl ? ctl.signal : undefined, cache: 'no-store'
    }).then(function (res) {
      if (timer) clearTimeout(timer);
      return res.text().then(function (txt) {
        var body = null;
        try { body = txt ? JSON.parse(txt) : null; } catch (e) { /* corpo não-JSON */ }
        if (!res.ok) {
          var code = (body && (body.message || body.error)) || 'HTTP_' + res.status;
          // Função inexistente => esquema SQL ainda não foi executado
          if (res.status === 404) code = 'NOT_CONFIGURED';
          throw ApiError(String(code).trim());
        }
        return body;
      });
    }, function () {
      if (timer) clearTimeout(timer);
      throw ApiError('NETWORK');
    });
  }

  /* ------------------------------------------------------------ MODO LOCAL */
  function localPlayers() { return jget('pong.local.players', {}); }
  function localSave(p) { sset('pong.local.players', JSON.stringify(p)); }
  function localSorted() {
    var p = localPlayers();
    return Object.keys(p).filter(function (n) { return p[n].best > 0; })
      .map(function (n) { return { nickname: n, best_score: p[n].best, best_score_at: p[n].at }; })
      .sort(function (a, b) {
        return b.best_score - a.best_score || (a.best_score_at < b.best_score_at ? -1 : 1);
      });
  }
  function localRank(nick) {
    var l = localSorted();
    for (var i = 0; i < l.length; i++) if (l[i].nickname === nick) return i + 1;
    return null;
  }

  /* ------------------------------------------------------------ API pública */

  /**
   * Entra / regista o jogador. `importKey` (opcional) é uma chave guardada
   * noutro dispositivo para recuperar um nickname existente.
   */
  function login(nickname, importKey) {
    var nick = normNick(nickname);
    if (!validNick(nick)) return Promise.reject(ApiError('INVALID_NICKNAME'));

    var ring = keyring();
    var entry = ring[nick];
    var secret = importKey ? String(importKey).trim() : (entry && entry.secret) || randomKey();

    if (!REMOTE) {
      var lp = localPlayers();
      if (!lp[nick]) lp[nick] = { best: 0, at: null, games: 0 };
      localSave(lp);
      saveKey(nick, { secret: secret, playerId: 'local-' + nick });
      player = { nickname: nick, playerId: 'local-' + nick, secret: secret };
      sset('pong.nick', nick);
      return Promise.resolve({ nickname: nick, best_score: lp[nick].best, rank: localRank(nick), created: false });
    }

    return rpc('pong_register', { p_nickname: nick, p_secret: secret }).then(function (r) {
      saveKey(r.nickname, { secret: secret, playerId: r.player_id });
      player = { nickname: r.nickname, playerId: r.player_id, secret: secret };
      sset('pong.nick', r.nickname);
      return r;
    });
  }

  /** Abre uma sessão de jogo no servidor. Devolve true/false (false => partida sem ranking). */
  function startSession() {
    sessionId = null;
    if (!player) return Promise.resolve(false);
    if (!REMOTE) { localSession = Date.now(); return Promise.resolve(true); }
    return rpc('pong_start_game', { p_player_id: player.playerId, p_secret: player.secret })
      .then(function (r) { sessionId = r.session_id; return true; });
  }

  /**
   * Envia a pontuação final. A sessão só pode ser usada uma vez; o servidor
   * decide se aceita e se é recorde.
   */
  function submitScore(score) {
    if (!player) return Promise.reject(ApiError('INVALID_KEY'));

    if (!REMOTE) {
      if (!localSession) return Promise.reject(ApiError('INVALID_SESSION'));
      var elapsed = (Date.now() - localSession) / 1000;
      localSession = null;
      if (score * MIN_SEC_PER_POINT > elapsed) return Promise.resolve({ accepted: false, reason: 'SCORE_REJECTED' });
      var lp = localPlayers(), me = lp[player.nickname] || { best: 0, at: null, games: 0 };
      var prev = me.best, rec = score > prev;
      if (rec) { me.best = score; me.at = new Date().toISOString(); }
      me.games++;
      lp[player.nickname] = me; localSave(lp);
      return Promise.resolve({
        accepted: true, new_record: rec, score: score, previous_best: prev,
        best_score: me.best, rank: localRank(player.nickname)
      });
    }

    if (!sessionId) return Promise.reject(ApiError('INVALID_SESSION'));
    var sid = sessionId; sessionId = null; // uso único
    return rpc('pong_submit_score', { p_session_id: sid, p_secret: player.secret, p_score: score });
  }

  /** Top N do Hall of Fame. */
  function hallOfFame(limit) {
    limit = limit || CFG.HALL_SIZE || 20;
    if (!REMOTE) {
      return Promise.resolve(localSorted().slice(0, limit).map(function (r, i) {
        return { rank: i + 1, nickname: r.nickname, best_score: r.best_score, best_score_at: r.best_score_at };
      }));
    }
    return rpc('pong_hall_of_fame', { p_limit: limit });
  }

  function getKeyFor(nickname) { var e = keyring()[normNick(nickname)]; return e ? e.secret : null; }

  root.PongApi = {
    isRemote: function () { return REMOTE; },
    normNick: normNick, validNick: validNick,
    lastNick: function () { return sget('pong.nick') || ''; },
    current: function () { return player; },
    login: login, startSession: startSession, submitScore: submitScore, hallOfFame: hallOfFame,
    getKeyFor: getKeyFor, describe: describe
  };
})(window);
