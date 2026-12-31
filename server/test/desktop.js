// The whole path: app connection, screen, Chrome, touch, typing, scrolling, tabs and Evomi addresses.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { Viewer } from './view.js';

const seen = [];
const site = await new Promise((r) => { const s = http.createServer((q, w) => {
  if (q.url === '/ip') return w.end('198.51.100.1');
  if (q.url.startsWith('/log/')) { seen.push(decodeURIComponent(q.url.slice(5))); return w.end(); }
  if (q.url === '/e') { seen.push(`cookie ${q.headers.cookie || 'none'}`); w.setHeader('set-cookie', 'login=yes; Max-Age=86400; Path=/'); }
  w.setHeader('content-type', 'text/html'); w.setHeader('cache-control', 'no-store');
  w.end(`<title>${q.url}</title><body style="margin:0;font:20px sans-serif"><input id=i style="position:absolute;left:20px;top:20px;width:300px;height:50px;font:inherit"><button id=b style="position:absolute;left:20px;top:90px;width:200px;height:60px">OK</button>
  <div id=d style="position:absolute;left:20px;top:170px;width:60px;height:60px;background:#0b6b5d"></div><div style="height:6000px;background:linear-gradient(#cde,#edc)"></div><script>
  const L=(s)=>fetch('/log/'+encodeURIComponent(s));b.onclick=(e)=>L('click '+e.isTrusted);i.oninput=()=>L('in:'+i.value);i.onkeydown=(e)=>{if(e.key==='Enter')L('enter')};
  let t;onscroll=()=>{clearTimeout(t);t=setTimeout(()=>L('y:'+Math.round(scrollY)),250)};let g=null;d.onpointerdown=(e)=>{g=e.clientX;d.setPointerCapture(e.pointerId)};d.onpointerup=(e)=>L('drag:'+Math.round(e.clientX-g));
  onresize=()=>L('size '+innerWidth+' '+innerHeight);L('open '+location.pathname+' '+innerWidth+' '+innerHeight+' '+outerHeight+' '+navigator.webdriver)</script>`);
}).listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${site.address().port}`;
// Stand-in for Evomi: one address per session key. The real host name leads here through EVOMI_HOST below.
const given = new Map(); let gone = null;
const evomi = await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => r(s)); s.on('connect', (q, k) => {
  k.on('error', () => {});
  const [user, pass] = atob((q.headers['proxy-authorization'] || '').replace('Basic ', '')).split(':');
  const key = /^pw_country-FR_hardsession-(\w{8})$/.exec(pass || '')?.[1];
  if (user !== 'me' || !key) return k.end('HTTP/1.1 407 No\r\n\r\n');
  if (!given.has(key) || gone === key) { given.set(key, `203.0.113.${100 + given.size + (gone === key ? 50 : 0)}`); gone = null; }
  k.write('HTTP/1.1 200 OK\r\n\r\n');
  k.once('data', (d) => { if (/^GET \/ip /.test(String(d))) return k.end(`HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n${given.get(key)}`); seen.push(`via ${given.get(key)}`); const [h, p] = q.url.split(':'); const o = net.connect(+p, h, () => { o.write(d); k.pipe(o).pipe(k); }); o.on('error', () => k.destroy()); k.on('close', () => o.destroy()); });
}); });
const DATA_DIR = mkdtempSync(join(tmpdir(), 'cb-')), token = 'd'.repeat(32), port = 18090, file = join(DATA_DIR, 'profile-proxy.json');
const env = { ...process.env, ACCESS_TOKEN: token, PORT: port, GATEWAY_PORT: 0, DATA_DIR, SCREEN: ':78', ALLOW_PRIVATE: '1', BROWSER_PROXY: '', IP_CHECK_URL: `${base}/ip`, NODE_OPTIONS: `--import=${new URL('./hosts.js', import.meta.url).href}` };
const boot = async () => { const s = spawn(process.execPath, ['index.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] }); await new Promise((r, j) => { s.stdout.once('data', r); s.once('exit', (c) => j(new Error(`server exited ${c}`))); }); return s; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let srv = await boot(), ws, info, screen, error, address, view;
const until = async (f, what, s = 15) => { for (let i = 0; i < s * 20; i++) { if (f()) return; await wait(50); } try { view.picture('/tmp/cb-fail.jpg'); } catch { /* no picture */ } throw new Error(`Timed out: ${what} ${JSON.stringify({ info, screen, error, seen: seen.slice(-6) })}`); };
const join_ = (headers = { authorization: `Bearer ${token}` }) => new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}`, { headers }); view = new Viewer((m) => w.readyState === 1 && w.send(JSON.stringify(m))); w.on('error', () => r(null)); w.on('open', () => r(w)); w.on('message', (d, bin) => { if (bin) { view.take(d); return; } const m = JSON.parse(d); if (m.type === 'proxy') info = m; if (m.type === 'screen') screen = m; if (m.type === 'error') error = m.message; if (m.type === 'pageAddress') address = m.url; }); });
const send = (type, v) => ws.send(JSON.stringify({ type, ...v }));
const visit = async (path) => { send('command', { name: 'address' }); send('text', { text: base + path }); send('key', { key: 'Enter' }); await until(() => seen.some((x) => x.startsWith(`open ${path} `)), `open ${path}`); await wait(400); };
const showing = () => view.picture('/tmp/cb-view.jpg');
try {
  assert.equal(await join_({}), null); assert.equal(await join_({ authorization: `Bearer ${token}`, origin: 'https://evil.example' }), null);
  ws = await join_(); send('resize', { width: 393, height: 640 }); await until(() => screen?.width === 500 && screen.height === 814 && view.pictures, 'screen');
  await wait(4000);
  await visit('/a'); const o = seen.find((x) => x.startsWith('open /a')).split(' '); const inner = +o[3], top = 814 - inner;
  assert.equal(o[2], '500'); assert.equal(o[5], 'false'); assert.equal(showing(), '1000,1628');
  console.log(`ok  sign-in enforced, sharp picture, Chrome bars take ${top} of 814 points`);
  send('tap', { x: 100, y: top + 120 }); await until(() => seen.includes('click true'), 'tap');
  send('tap', { x: 100, y: top + 45 }); for (const x of 'Zo') send('text', { text: x }); send('text', { text: 'é' }); send('text', { text: '!' }); send('key', { key: 'Backspace' }); send('key', { key: 'Enter' });
  await until(() => seen.includes('enter'), 'enter'); await wait(300); assert.equal(seen.filter((x) => x.startsWith('in:')).at(-1), 'in:Zoé');
  send('text', { text: ' ça marche 🎉 日本' }); await until(() => seen.includes('in:Zoé ça marche 🎉 日本'), 'paste');
  send('press', { x: 50, y: top + 200 }); for (let x = 60; x <= 200; x += 20) send('move', { x, y: top + 200 }); send('release', { x: 200, y: top + 200 }); await until(() => seen.includes('drag:150'), 'drag');
  console.log('ok  tap, accents, emoji, paste, delete and drag');
  for (let i = 0; i < 20; i++) send('scroll', { x: 250, y: 500, dx: 0, dy: 20 }); await until(() => seen.some((x) => x.startsWith('y:')), 'scroll'); await wait(700);
  const y = +seen.filter((x) => x.startsWith('y:')).at(-1).slice(2); console.log(`    a 400-point drag moved the page ${y}`); assert(y >= 280 && y <= 480, `scroll ${y}`);
  await wait(700); const still = view.bytes; await wait(2000); assert(view.bytes - still < 40_000, `idle bytes ${view.bytes - still}`);
  send('pageAddress'); await until(() => address === `${base}/a`, 'page address');
  send('command', { name: 'newTab' }); await wait(500); await visit('/b'); send('command', { name: 'closeTab' }); await wait(500); send('command', { name: 'reload' }); const n = seen.length; await until(() => seen.slice(n).some((x) => x.startsWith('open /a')), 'back on first tab');
  console.log('ok  scroll distance, no data while still, address, tabs, reload');
  send('resize', { width: 844, height: 300 }); await until(() => screen.width === 844, 'landscape'); await wait(1200); assert.match(showing(), /^1688,/); send('resize', { width: 393, height: 640 }); await until(() => screen.width === 500, 'portrait'); await wait(1200); assert.match(showing(), /^1000,/); assert.equal(view.bad, 0);
  console.log('ok  rotation');

  error = null; send('proxyNew'); await until(() => /Evomi proxy/.test(info.message), 'needs a proxy');
  send('proxy', { url: `rp.evomi.com:${evomi.address().port}:me:pw_country-FR` }); await until(() => info.ips.length === 1 && info.on, 'evomi'); const first = info.ips[0];
  await visit('/c'); assert(seen.includes(`via ${first.ip}`)); const began = Date.now();
  send('proxyNew'); await until(() => info.ips.length === 2 && info.ip, 'new address'); console.log(`    new address in ${Date.now() - began} ms`); await visit('/d'); assert(seen.includes(`via ${info.ip}`)); assert.notEqual(info.ip, first.ip);
  send('proxyUse', { id: first.id }); await until(() => info.current === first.id && info.ip === first.ip, 'back'); const second = info.ips[1]; gone = second.id;
  send('proxyUse', { id: second.id }); await until(() => /no longer available/.test(info.message), 'lost address');
  send('proxy', { url: `rp.evomi.com:${evomi.address().port}:me:nope` }); await until(() => /wrong user name/.test(info.message), 'bad password'); assert.equal(info.ips.length, 2);
  send('proxySwitch', { on: false }); await until(() => !info.on && info.ip === '198.51.100.1', 'off'); const v = seen.filter((x) => x.startsWith('via')).length; await visit('/e'); assert.equal(seen.filter((x) => x.startsWith('via')).length, v);
  assert.equal(statSync(file).mode & 0o777, 0o600); assert(readFileSync(file, 'utf8').includes('pw_')); assert(!JSON.stringify(info).includes('pw_'));
  console.log('ok  Evomi: new address, back to an earlier one, lost address, wrong password, off');

  await wait(3000); // Chrome writes its open tabs down every few seconds
  ws.close(); srv.kill(); const k = seen.length; await new Promise((r) => srv.once('exit', r)); info = null; srv = await boot(); ws = await join_(); await until(() => info, 'info'); assert.equal(info.on, false); assert.equal(info.ips.length, 2);
  await until(() => seen.slice(k).some((x) => x.startsWith('open /e')), 'tab restored', 20); assert(seen.slice(k).includes('cookie login=yes'), 'cookie lost');
  console.log('ok  tab, sign-in cookie and proxy settings kept after a restart\nAll passed');
} finally { srv.kill(); await Promise.race([new Promise((r) => srv.once('exit', r)), wait(9000)]); }
process.exit(0);
