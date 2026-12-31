import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus, loadavg } from 'node:os';
import { WebSocketServer } from 'ws';
import { Desktop } from './desktop.js';
import { Gateway, publicIp } from './gateway.js';
import { canRotate, loadProxy, parseProxy, sameAccount, saveProxy, sessionOf, withSession } from './proxy.js';
import { LEVELS } from './video.js';

const TOKEN = process.env.ACCESS_TOKEN || '';
if (TOKEN.length < 24) {
  console.error('Set ACCESS_TOKEN to at least 24 characters (openssl rand -hex 32).');
  process.exit(1);
}
const hash = (s) => createHash('sha256').update(s).digest();
// The app sends the token and no Origin. A web page always sends one, so pages cannot connect.
const allowed = (req) => !req.headers.origin && timingSafeEqual(hash(req.headers.authorization || ''), hash(`Bearer ${TOKEN}`));

const { version: VERSION } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)));
const DATA = process.env.DATA_DIR || './data';
const PROXY_FILE = `${DATA}/profile-proxy.json`;

const clients = new Set();
const broadcast = (msg) => { const text = JSON.stringify(msg); for (const ws of clients) ws.send(text); };

// --- Proxy: kept while it is switched off; its password never leaves this machine ---
const { ips: savedIps, off, ...stored } = loadProxy(PROXY_FILE) || {};
let ips = savedIps || [];
const firstProxy = stored.server ? stored : parseProxy(process.env.BROWSER_PROXY);
let kept = canRotate(firstProxy) && !sessionOf(firstProxy) ? withSession(firstProxy) : firstProxy;
const gateway = new Gateway();
gateway.proxy = off ? null : kept;
const gatewayPort = await gateway.listen(Number(process.env.GATEWAY_PORT || 3128));

let proxyInfo, changing = false;
const tell = (extra) => {
  proxyInfo = { type: 'proxy', server: kept?.server ?? null, on: !!gateway.proxy, canRotate: canRotate(kept), current: sessionOf(kept), ips, ...extra };
  broadcast(proxyInfo);
};
tell();

async function setProxy(getProxy, on = true) {
  if (changing) throw new Error('The address is already being changed.');
  changing = true;
  try {
    const proxy = getProxy(kept);
    tell({ running: true });
    let ip;
    try { ip = await publicIp(on ? proxy : null); } catch (e) {
      if (on && proxy) throw new Error(`The proxy did not work, so nothing changed (${e.message}).`);
    }
    gateway.use(on ? proxy : null);
    if (!sameAccount(kept, proxy)) ips = [];
    kept = proxy;
    let message;
    if (on && canRotate(proxy)) {
      const id = sessionOf(proxy);
      const before = ips.find((x) => x.id === id);
      if (before && before.ip !== ip) message = `${before.ip} is no longer available. You got ${ip} instead.`;
      ips = [{ id, ip, at: Date.now() }, ...ips.filter((x) => x.id !== id)].slice(0, 20);
    }
    saveProxy(PROXY_FILE, proxy && { ...proxy, ips, ...(on ? {} : { off: true }) });
    tell({ ip, message });
  } catch (e) { tell({ message: e.message.split('\n')[0] }); } finally { changing = false; }
}
const enterProxy = (raw) => { const p = parseProxy(raw); return canRotate(p) && !sessionOf(p) ? withSession(p) : p; };
const evomi = (p) => { if (!canRotate(p)) throw new Error('Enter your Evomi proxy in Settings first.'); return p; };

// --- Screen ---
const desktop = new Desktop({
  profileDir: `${DATA}/chrome`, proxyPort: gatewayPort, display: process.env.SCREEN || ':50',
  chrome: process.env.CHROME || 'google-chrome-stable', args: (process.env.CHROME_ARGS || '').split(' ').filter(Boolean),
});
desktop.on('gone', () => process.exit(1)); // Docker restarts it
desktop.on('size', (size) => broadcast({ type: 'screen', ...size }));

// --- Video: the app confirms every picture. When confirmations come late the recorder waits for them, so the
// delay stays short and the picture never stops for long. The connection opened last sets the pace.
const CONFIG = 1, FULL = 2, CHANGE = 3, MAX_WAITING = 60, PERIOD = 4000;
let number = 0, viewer = null, startedAt = 0, heldAt = 0, heldFor = 0, changedAt = 0, patience = 20_000;
const pack = (kind, body) => { const head = Buffer.alloc(5); head[0] = kind; head.writeUInt32BE(number, 1); return Buffer.concat([head, body]); };
function restartVideo(change = 0) {
  desktop.video.level = Math.min(LEVELS.length - 1, Math.max(0, desktop.video.level + change));
  startedAt = Date.now();
  release();
  desktop.video.start(desktop.pixels);
}
function release() { if (heldAt) { heldFor += Date.now() - heldAt; heldAt = 0; } desktop.video.hold(false); }
function pace() {
  const oldest = viewer?.waiting[0];
  // Up to 200 ms more than this connection needs at best.
  const late = !!oldest && viewer.waiting.length > 1 && performance.now() - oldest[1] > Math.min(viewer.best, 1000) + 200;
  if (!late) release(); else if (!heldAt) { heldAt = Date.now(); desktop.video.hold(true); }
}
desktop.video.on('config', (body) => { for (const ws of clients) ws.send(pack(CONFIG, body)); });
desktop.video.on('picture', (body, full) => {
  number = (number + 1) >>> 0;
  let message;
  for (const ws of clients) {
    if (full) ws.ready = true; else if (!ws.ready) continue;
    if (ws !== viewer && ws.waiting.length >= MAX_WAITING) { ws.ready = false; continue; }
    ws.waiting.push([number, performance.now()]);
    ws.send(message ??= pack(full ? FULL : CHANGE, body));
    ws.sent++; ws.bytes += body.length;
  }
  pace();
});
function confirmed(ws, n) {
  const i = ws.waiting.findIndex(([id]) => id === n);
  if (i < 0) return;
  const trip = performance.now() - ws.waiting[i][1];
  ws.trip = ws.trip ? ws.trip * 0.8 + trip * 0.2 : trip;
  ws.best = Math.min(ws.best * 1.002, trip); // Rises slowly, in case the phone moves to a slower network
  ws.waiting.splice(0, i + 1);
  if (ws === viewer) pace();
}
// A lighter picture when the recorder had to wait for much of the time, and a better one after a calm while.
setInterval(() => {
  const now = Date.now();
  if (heldAt) { heldFor += now - heldAt; heldAt = now; }
  const share = heldFor / PERIOD;
  heldFor = 0;
  if (!viewer || now - startedAt < PERIOD) return;
  if (share > 0.4 && desktop.video.level < LEVELS.length - 1) {
    if (now - changedAt < 30_000) patience = Math.min(patience * 2, 600_000); // The better setting did not last
    changedAt = now; restartVideo(+1);
  } else if (share > 0.05) changedAt = Math.max(changedAt, now - patience / 2);
  else if (desktop.video.level > 1 && now - changedAt > patience) { changedAt = now; restartVideo(-1); }
}, PERIOD).unref();
// Goes out even when the page is still: it is also how the app knows that the connection is alive.
setInterval(() => {
  const load = Math.round(100 * loadavg()[0] / cpus().length);
  for (const ws of clients) {
    ws.send(JSON.stringify({ type: 'stats', ping: Math.round(ws.trip || 0), fps: Math.round(ws.sent / 2), kbps: Math.round(ws.bytes * 8 / 2000), load, level: desktop.video.level }));
    ws.sent = ws.bytes = 0;
  }
}, 2000).unref();
await desktop.start();

const ACTIONS = {
  tap: (m) => desktop.tap(m), press: (m) => desktop.press(m), move: (m) => desktop.move(m), release: (m) => desktop.release(m),
  scroll: (m) => desktop.scroll(m), text: (m) => desktop.text(m.text), key: (m) => desktop.key(m.key), command: (m) => desktop.command(m.name),
  resize: (m) => desktop.resize(m.width, m.height),
  pageAddress: async (m, ws) => {
    const url = await desktop.pageAddress();
    if (!url) throw new Error('This page has no web address.');
    ws.send(JSON.stringify({ type: 'pageAddress', url }));
  },
  proxy: (m) => setProxy(() => enterProxy(m.url)),
  proxySwitch: (m) => setProxy((p) => { if (!p) throw new Error('Enter a proxy in Settings first.'); return p; }, !!m.on),
  proxyNew: () => setProxy((p) => withSession(evomi(p))),
  proxyUse: (m) => setProxy((p) => {
    if (!ips.some((x) => x.id === m.id)) throw new Error('That address is not in the list any more.');
    return withSession(evomi(p), m.id);
  }),
};
const ASIDE = new Set(['proxy', 'proxySwitch', 'proxyNew', 'proxyUse']); // Slow, and must not hold up the hands
let hands = Promise.resolve(), queued = null; // The last scroll or move that has not been carried out yet

const http = createServer((req, res) => {
  if (req.url === '/version') return res.end(VERSION);
  // For the updater on this machine only: Caddy marks everything that comes from outside.
  if (req.url === '/idle' && !req.headers['x-forwarded-for']) return res.writeHead(clients.size ? 503 : 200).end();
  if (req.url !== '/health') return res.writeHead(404).end();
  res.writeHead(desktop.healthy ? 200 : 503).end(desktop.healthy ? 'ok' : 'starting');
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
http.on('upgrade', (req, socket, head) => {
  if (!allowed(req)) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});
wss.on('connection', (ws) => {
  Object.assign(ws, { alive: true, waiting: [], ready: false, sent: 0, bytes: 0, trip: 0, best: 1000 });
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('close', () => { clients.delete(ws); if (ws === viewer) { viewer = [...clients].at(-1) || null; if (viewer) restartVideo(); else pace(); } if (ws.holding) hands = hands.then(() => desktop.release(ws.holding)).catch(() => {}); });
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (msg?.type === 'ack') return confirmed(ws, msg.n);
    if (msg?.type === 'picture') return Date.now() - startedAt > 500 ? restartVideo() : undefined; // The app's decoder needs a full one
    if (!msg || !Object.hasOwn(ACTIONS, msg.type)) return;
    if (msg.type === 'press' || (msg.type === 'move' && ws.holding)) ws.holding = msg;
    if (msg.type === 'release') ws.holding = null;
    // Many small moves become one, so the hand never lags behind the finger.
    if (queued && queued.type === msg.type && (msg.type === 'scroll' || msg.type === 'move')) {
      if (msg.type === 'scroll') { queued.dx = (+queued.dx || 0) + (+msg.dx || 0); queued.dy = (+queued.dy || 0) + (+msg.dy || 0); } else Object.assign(queued, { x: msg.x, y: msg.y });
      return;
    }
    if (!ASIDE.has(msg.type)) queued = msg;
    const act = async () => {
      if (queued === msg) queued = null;
      try { await ACTIONS[msg.type](msg, ws); } catch (e) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'error', message: e.message.split('\n')[0].slice(0, 200) }));
      }
    };
    if (ASIDE.has(msg.type)) act(); else hands = hands.then(act);
  });
  ws.send(JSON.stringify({ type: 'screen', beat: true, ...desktop.size }));
  ws.send(JSON.stringify(proxyInfo));
  clients.add(ws);
  viewer = ws;
  restartVideo();
});
setInterval(() => {
  for (const ws of clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
}, 20_000).unref();

const port = Number(process.env.PORT || 8080);
http.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Listening on ${port}`));
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 8000).unref();
  await desktop.close();
  process.exit(0);
});
