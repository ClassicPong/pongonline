// Servidor de teste: imita o PostgREST do Supabase (POST /rest/v1/rpc/<função>)
// e executa as funções SQL REAIS num PostgreSQL local, com o papel "anon".
const http = require('http');
const { execFile } = require('child_process');

function lit(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return '$q$' + String(v).replace(/\$q\$/g, '') + '$q$';
}
function psql(db, sql, env) {
  return new Promise((res, rej) => execFile('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', sql],
    { env: Object.assign({}, process.env, env) }, (err, out, errout) => err ? rej(new Error(errout || err.message)) : res(out.trim())));
}

function start(port, db, env, key) {
  const server = http.createServer(async (req, res) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST,OPTIONS' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    const m = req.url.match(/^\/rest\/v1\/rpc\/(pong_[a-z_]+)$/);
    let body = ''; for await (const c of req) body += c;
    if (!m || req.method !== 'POST') { res.writeHead(404, cors); return res.end('{}'); }
    if (req.headers['apikey'] !== key) { res.writeHead(401, cors); return res.end('{"message":"Invalid API key"}'); }
    server.calls.push(m[1]);
    try {
      const args = JSON.parse(body || '{}');
      const list = Object.keys(args).map(k => `${k} => ${lit(args[k])}`).join(', ');
      const hdr = lit(JSON.stringify({ 'x-forwarded-for': '1.2.3.4' }));
      const out = await psql(db, `set role anon; select set_config('request.headers', ${hdr}, false) \\g /dev/null\nselect public.${m[1]}(${list});`.replace('\\g /dev/null\n', ';'), env);
      const last = out.split('\n').filter(Boolean).pop();
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors)); res.end(last);
    } catch (e) {
      const mm = String(e.message).match(/ERROR:\s+([A-Z_]+)/);
      res.writeHead(400, Object.assign({ 'Content-Type': 'application/json' }, cors));
      res.end(JSON.stringify({ code: 'P0001', message: mm ? mm[1] : 'ERROR', details: null, hint: null }));
    }
  });
  server.calls = [];
  return new Promise(r => server.listen(port, () => r(server)));
}
module.exports = { start, psql };
