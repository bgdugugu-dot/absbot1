// Changes the proxy while the server runs: a good one, a bad one, and none.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { canRotate, parseProxy, sessionOf, withSession } from '../proxy.js';

assert.deepEqual(parseProxy('1.2.3.4:80:me:p@ss'), { server: 'http://1.2.3.4:80', username: 'me', password: 'p@ss' });
assert.deepEqual(parseProxy('http://me:p%40ss@a.example:8080'), { server: 'http://a.example:8080', username: 'me', password: 'p@ss' });
assert.deepEqual(parseProxy('socks5://10.0.0.1:1080'), { server: 'socks5://10.0.0.1:1080' });
assert.equal(parseProxy(' '), null);
for (const bad of ['host', 'ftp://a:1', 'socks5://u:p@a:1', 'a:99999', 'http://a b:1']) assert.throws(() => parseProxy(bad), bad);

const evo = parseProxy('rp.evomi.com:1000:me:pw_country-FR_session-abc12345_lifetime-60');
assert(canRotate(evo) && !canRotate(parseProxy('evomi.com.evil.example:1:a:b')) && !canRotate(parseProxy('rp.evomi.com:1000')) && !canRotate(null));
assert.equal(sessionOf(evo), 'abc12345');
assert.equal(withSession(evo, 'zz99zz99').password, 'pw_country-FR_hardsession-zz99zz99');
assert.match(withSession(evo).password, /^pw_country-FR_hardsession-[a-f0-9]{8}$/);
console.log('ok  Evomi session keys');

const listen = (h) => new Promise((r) => { const s = http.createServer(h).listen(0, '127.0.0.1', () => r(s)); });
const site = await listen((q, r) => { if (q.url === '/ip') return r.end(q.headers['x-via'] ? '203.0.113.9' : '198.51.100.1'); r.setHeader('content-type', 'text/html'); r.end(`<title>${q.headers['x-via'] || 'direct'}</title>hi`); });
// Stand-in for Evomi: one address per session key.
const given = new Map(); let gone = null;
const evomi = await listen((q, r) => {
  const [user, pass] = atob((q.headers['proxy-authorization'] || '').replace('Basic ', '')).split(':');
  const key = /^pw_country-FR_hardsession-(\w{8})$/.exec(pass || '')?.[1];
  if (user !== 'me' || !key) { r.writeHead(407, { 'proxy-authenticate': 'Basic realm="p"' }); return r.end(); }
  if (!given.has(key) || gone === key) { given.set(key, `203.0.113.${100 + given.size + (gone === key ? 50 : 0)}`); gone = null; }
  r.setHeader('content-type', 'text/html'); r.end(q.url.endsWith('/ip') ? given.get(key) : `<title>${given.get(key)}</title>`);
});
const proxy = await listen((q, r) => {
  if (q.headers['proxy-authorization'] !== `Basic ${btoa('me:secret')}`) { r.writeHead(407, { 'proxy-authenticate': 'Basic realm="p"' }); return r.end(); }
  const u = new URL(q.url); q.headers['x-via'] = 'proxied';
  q.pipe(http.request({ host: u.hostname, port: u.port, path: u.pathname, headers: q.headers }, (x) => { r.writeHead(x.statusCode, x.headers); x.pipe(r); }).on('error', () => r.destroy()));
});
const base = `http://127.0.0.1:${site.address().port}`, p = proxy.address().port, token = 'p'.repeat(32), port = 18083;
const PROFILE_DIR = join(mkdtempSync(join(tmpdir(), 'cb-')), 'profile'), file = `${PROFILE_DIR}-proxy.json`;
const boot = async () => { const s = spawn(process.execPath, ['index.js'], { env: { ...process.env, ACCESS_TOKEN: token, PORT: port, PROFILE_DIR, ALLOW_PRIVATE: '1', ANTHROPIC_API_KEY: '', BROWSER_PROXY: '', TEST_CHROMIUM_ARGS: '--host-resolver-rules=MAP rp.evomi.com 127.0.0.1', IP_CHECK_URL: `${base}/ip` }, stdio: ['ignore', 'pipe', 'inherit'] }); await new Promise((r, j) => { s.stdout.once('data', r); s.once('exit', () => j(new Error('exited'))); }); return s; };
let srv = await boot(), info, state, frames = 0;
const join_ = () => new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { authorization: `Bearer ${token}` } }); w.on('message', (d, b) => { if (b) { frames++; return; } const m = JSON.parse(d); if (m.type === 'proxy') info = m; if (m.type === 'state') state = m; }); w.on('open', () => r(w)); });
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
  const tx = (m) => ws.send(JSON.stringify(m)), E = `rp.evomi.com:${evomi.address().port}:me:pw_country-FR`;
  tx({ type: 'proxyNew' }); await until(() => /Evomi proxy/.test(info.message || ''), 'needs proxy');
  tx({ type: 'proxy', url: E }); await until(() => info.ips?.length === 1 && info.canRotate, 'evomi set');
  await until(() => state.tabs[0].url === 'about:blank', 'blank tab');
  tx({ type: 'navigate', url: `${base}/a` });
  await until(() => title(info.ips[0].ip), 'tab through first address');
  const first = info.ips[0];
  tx({ type: 'proxyNew' }); await until(() => info.ips.length === 2 && info.ip, 'rotated'); assert.notEqual(info.ips[0].ip, first.ip); assert.equal(info.current, info.ips[0].id);
  await until(() => title(info.ips[0].ip), 'tab through second address');
  tx({ type: 'proxyUse', id: first.id }); await until(() => info.current === first.id && info.ip, 'back'); assert.equal(info.ip, first.ip); assert.equal(info.ips.length, 2); assert(!info.message);
  console.log('ok  new address and back to the earlier one');
  tx({ type: 'proxySwitch', on: false }); await until(() => info.on === false && info.ip === '198.51.100.1', 'off');
  assert.equal(info.ips.length, 2); assert(info.server); await until(() => title('direct'), 'direct tab');
  tx({ type: 'newTab' }); await until(() => state.tabs.length === 2, 'second tab'); tx({ type: 'navigate', url: `${base}/b` });
  await until(() => state.tabs.filter((x) => /\/[ab]$/.test(x.url)).length === 2, 'two pages');
  for (const on of [true, false, true, false]) { info = null; tx({ type: 'proxySwitch', on }); await until(() => info && !info.running && info.on === on, 'quick switch'); }
  await until(() => state.tabs.length === 2 && ['a', 'b'].every((x) => state.tabs.some((y) => y.url === `${base}/${x}`)), 'both tabs kept');
  frames = 0; tx({ type: 'scroll', x: 5, y: 5, dx: 0, dy: 1 }); tx({ type: 'reload' }); await until(() => frames > 0, 'picture after quick changes');
  console.log('ok  tabs and picture kept through quick changes');
  ws.close(); srv.kill(); await new Promise((r) => srv.once('exit', r)); srv = await boot(); info = null; ws = await join_(); await until(() => info, 'info off');
  assert.equal(info.on, false); assert.equal(info.ips.length, 2);
  ws.send(JSON.stringify({ type: 'proxySwitch', on: true })); await until(() => info.on && info.ip === first.ip, 'on again'); assert.equal(info.current, first.id);
  console.log('ok  proxy switched off and on, same address, kept after a restart');
  const second = info.ips[1]; gone = second.id;
  tx({ type: 'proxyUse', id: second.id }); await until(() => info.current === second.id && info.ip, 'gone'); assert.match(info.message, /no longer available/);
  tx({ type: 'proxyUse', id: 'nope' }); await until(() => /not in the list/.test(info.message), 'unknown id');
  assert(!JSON.stringify(info).includes('pw_'));
  ws.close(); srv.kill(); await new Promise((r) => srv.once('exit', r)); srv = await boot(); info = null; ws = await join_(); await until(() => info, 'info 2');
  assert.equal(info.ips.length, 2); assert.equal(info.current, second.id);
  console.log('ok  lost address reported, list kept after a restart');
} finally { srv.kill(); site.close(); proxy.close(); evomi.close(); }
console.log('All passed'); process.exit(0);
