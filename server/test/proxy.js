// Changes the proxy while the server runs: a good one, a bad one, and none.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { parseProxy } from '../proxy.js';

assert.deepEqual(parseProxy('1.2.3.4:80:me:p@ss'), { server: 'http://1.2.3.4:80', username: 'me', password: 'p@ss' });
assert.deepEqual(parseProxy('http://me:p%40ss@a.example:8080'), { server: 'http://a.example:8080', username: 'me', password: 'p@ss' });
assert.deepEqual(parseProxy('socks5://10.0.0.1:1080'), { server: 'socks5://10.0.0.1:1080' });
assert.equal(parseProxy(' '), null);
for (const bad of ['host', 'ftp://a:1', 'socks5://u:p@a:1', 'a:99999', 'http://a b:1']) assert.throws(() => parseProxy(bad), bad);

const listen = (h) => new Promise((r) => { const s = http.createServer(h).listen(0, '127.0.0.1', () => r(s)); });
const site = await listen((q, r) => { if (q.url === '/ip') return r.end(q.headers['x-via'] ? '203.0.113.9' : '198.51.100.1'); r.setHeader('content-type', 'text/html'); r.end(`<title>${q.headers['x-via'] || 'direct'}</title>hi`); });
const proxy = await listen((q, r) => {
  if (q.headers['proxy-authorization'] !== `Basic ${btoa('me:secret')}`) { r.writeHead(407, { 'proxy-authenticate': 'Basic realm="p"' }); return r.end(); }
  const u = new URL(q.url); q.headers['x-via'] = 'proxied';
  q.pipe(http.request({ host: u.hostname, port: u.port, path: u.pathname, headers: q.headers }, (x) => { r.writeHead(x.statusCode, x.headers); x.pipe(r); }).on('error', () => r.destroy()));
});
const base = `http://127.0.0.1:${site.address().port}`, p = proxy.address().port, token = 'p'.repeat(32), port = 18083;
const PROFILE_DIR = join(mkdtempSync(join(tmpdir(), 'cb-')), 'profile'), file = `${PROFILE_DIR}-proxy.json`;
const boot = async () => { const s = spawn(process.execPath, ['index.js'], { env: { ...process.env, ACCESS_TOKEN: token, PORT: port, PROFILE_DIR, ALLOW_PRIVATE: '1', ANTHROPIC_API_KEY: '', BROWSER_PROXY: '', IP_CHECK_URL: `${base}/ip` }, stdio: ['ignore', 'pipe', 'inherit'] }); await new Promise((r, j) => { s.stdout.once('data', r); s.once('exit', () => j(new Error('exited'))); }); return s; };
let srv = await boot(), info, state;
const join_ = () => new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { authorization: `Bearer ${token}` } }); w.on('message', (d, b) => { if (b) return; const m = JSON.parse(d); if (m.type === 'proxy') info = m; if (m.type === 'state') state = m; }); w.on('open', () => r(w)); });
const until = async (f, what) => { for (let i = 0; i < 250; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`Timed out: ${what} ${JSON.stringify({ info, state })}`); };
try {
  let ws = await join_(); const send = (m) => ws.send(JSON.stringify(m)); const title = (t) => state?.tabs.some((x) => x.title === t);
  send({ type: 'navigate', url: `${base}/a` }); await until(() => title('direct'), 'direct');
  send({ type: 'proxy', url: `127.0.0.1:${p}:me:secret` }); await until(() => info.ip === '203.0.113.9' && title('proxied'), 'proxied');
  assert.equal(info.server, `http://127.0.0.1:${p}`); assert(!JSON.stringify(info).includes('secret')); assert.equal(statSync(file).mode & 0o777, 0o600);
  console.log('ok  proxy with password used, tab reopened, password not sent back');
  send({ type: 'proxy', url: `127.0.0.1:${p}:me:wrong` }); await until(() => info.message, 'refusal');
  assert.match(info.message, /did not work/); assert.equal(info.server, `http://127.0.0.1:${p}`); assert(readFileSync(file, 'utf8').includes('secret'));
  console.log('ok  bad proxy refused, old one kept:', info.message);
  ws.close(); srv.kill(); await new Promise((r) => srv.once('exit', r)); srv = await boot(); info = null; ws = await join_(); await until(() => info, 'info');
  assert.equal(info.server, `http://127.0.0.1:${p}`); console.log('ok  proxy kept after a restart');
  ws.send(JSON.stringify({ type: 'proxy', url: '' })); await until(() => info.ip === '198.51.100.1' && info.server === null, 'removed'); assert(!existsSync(file));
  console.log('ok  proxy removed');
} finally { srv.kill(); site.close(); proxy.close(); }
console.log('All passed'); process.exit(0);
