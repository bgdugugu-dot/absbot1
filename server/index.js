import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { Agent } from './agent.js';
import { Browser } from './browser.js';
import { canRotate, loadProxy, parseProxy, sameAccount, saveProxy, sessionOf, withSession } from './proxy.js';

const TOKEN = process.env.ACCESS_TOKEN || '';
if (TOKEN.length < 24) {
  console.error('Set ACCESS_TOKEN to at least 24 characters (openssl rand -hex 32).');
  process.exit(1);
}

const hash = (s) => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(hash(a), hash(b));
// The web app gets a cookie made from the token, so changing the token signs every device out.
const SESSION = createHmac('sha256', TOKEN).update('web-session').digest('hex');
const COOKIE = '__Host-session';
const hasCookie = (req) => same(/(?:^|; )__Host-session=([^;]*)/.exec(req.headers.cookie || '')?.[1] || '', SESSION);
const sameOrigin = (req) => { try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; } };
// The native app sends the token and no Origin. A web page must be our own and signed in.
const allowed = (req) => (req.headers.origin ? sameOrigin(req) && hasCookie(req) : same(req.headers.authorization || '', `Bearer ${TOKEN}`));

const PROFILE = process.env.PROFILE_DIR || './profile';
const PROXY_FILE = `${PROFILE}-proxy.json`;
const browser = new Browser();
let kept = null; // The proxy in Settings, also while it is switched off
function startProxy() {
  const { ips: _, off, ...stored } = loadProxy(PROXY_FILE) || {};
  const proxy = stored.server ? stored : parseProxy(process.env.BROWSER_PROXY);
  kept = canRotate(proxy) && !sessionOf(proxy) ? withSession(proxy) : proxy;
  return off ? null : kept;
}
browser.on('gone', () => process.exit(1)); // Docker restarts it
await browser.start({
  profileDir: PROFILE,
  sandbox: process.env.CHROMIUM_SANDBOX !== '0',
  proxy: startProxy(),
});

const clients = new Set();
const history = [];
const broadcast = (msg) => {
  const text = JSON.stringify(msg);
  for (const ws of clients) ws.send(text);
};
const agent = new Agent(browser, (msg) => {
  if (msg.event === 'reset') history.length = 0;
  else if (msg.event !== 'status') { history.push(msg); if (history.length > 200) history.shift(); }
  broadcast(msg);
});

browser.on('state', broadcast);
browser.on('frame', (jpeg) => {
  // A slow phone skips frames instead of falling behind.
  for (const ws of clients) if (ws.bufferedAmount < 300_000) ws.send(jpeg);
});

// Addresses used before, newest first. Neither they nor the app ever get the password.
const saved = loadProxy(PROXY_FILE);
let ips = saved?.ips || [];
let proxyInfo;
const tell = (extra) => {
  proxyInfo = {
    type: 'proxy', server: kept?.server ?? null, on: !!browser.proxy, canRotate: canRotate(kept),
    current: sessionOf(kept), ips, ...extra,
  };
  broadcast(proxyInfo);
};
tell();

async function setProxy(getProxy, on = true) {
  if (agent.running) throw new Error('Stop the AI first.');
  if (browser.restarting) throw new Error('The address is already being changed.');
  try {
    const old = kept;
    const proxy = getProxy(old);
    tell({ running: true });
    const ip = await browser.setProxy(on ? proxy : null);
    kept = proxy;
    if (!sameAccount(old, proxy)) ips = [];
    let message;
    if (on && canRotate(proxy)) {
      const id = sessionOf(proxy);
      const before = ips.find((x) => x.id === id);
      if (before && before.ip !== ip) message = `${before.ip} is no longer available. You got ${ip} instead.`;
      ips = [{ id, ip, at: Date.now() }, ...ips.filter((x) => x.id !== id)].slice(0, 20);
    }
    saveProxy(PROXY_FILE, proxy && { ...proxy, ips, ...(on ? {} : { off: true }) });
    tell({ ip, message });
  } catch (e) { tell({ message: e.message.split('\n')[0] }); }
}
const enterProxy = (raw) => {
  const proxy = parseProxy(raw);
  return canRotate(proxy) && !sessionOf(proxy) ? withSession(proxy) : proxy;
};
const evomi = (old) => { if (!canRotate(old)) throw new Error('Enter your Evomi proxy in Settings first.'); return old; };

const KEYS = new Set(['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const inside = (m) => [
  Math.min(browser.viewport.width - 1, Math.max(0, Number(m.x) || 0)),
  Math.min(browser.viewport.height - 1, Math.max(0, Number(m.y) || 0)),
];
const ACTIONS = {
  navigate: (m) => browser.navigate(String(m.url)),
  back: () => browser.page.goBack({ waitUntil: 'commit' }),
  forward: () => browser.page.goForward({ waitUntil: 'commit' }),
  reload: () => browser.page.reload({ waitUntil: 'commit' }),
  tap: (m) => browser.page.mouse.click(...inside(m)),
  scroll: async (m) => { await browser.page.mouse.move(...inside(m)); await browser.page.mouse.wheel(Number(m.dx) || 0, Number(m.dy) || 0); },
  text: (m) => browser.page.keyboard.insertText(String(m.text).slice(0, 10_000)),
  key: (m) => { if (KEYS.has(m.key)) return browser.page.keyboard.press(m.key); },
  resize: (m) => browser.resize(m.width, m.height),
  newTab: () => browser.newTab(),
  selectTab: (m) => browser.select(m.id),
  closeTab: (m) => browser.closeTab(m.id),
  agent: (m) => agent.send(m.text),
  agentStop: () => agent.stop(),
  agentReset: () => agent.reset(),
  proxy: (m) => setProxy(() => enterProxy(m.url)),
  proxySwitch: (m) => setProxy((old) => {
    if (!old) throw new Error('Enter a proxy in Settings first.');
    return old;
  }, !!m.on),
  proxyNew: () => setProxy((old) => withSession(evomi(old))),
  proxyUse: (m) => setProxy((old) => {
    if (!ips.some((x) => x.id === m.id)) throw new Error('That address is not in the list any more.');
    return withSession(evomi(old), m.id);
  }),
  control: (m) => agent.setControl(m.on),
};
// Only input has to stay in order; slow things must not hold it up.
const ORDERED = new Set(['tap', 'scroll', 'text', 'key']);
// While the AI works, the page is view-only until the person takes control.
const HANDS = new Set([...ORDERED, 'navigate', 'back', 'forward', 'reload', 'newTab', 'selectTab', 'closeTab']);

const FILES = Object.fromEntries([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8'],
  ['/icon.png', 'icon.png', 'image/png'],
  ['/manifest.webmanifest', 'manifest.webmanifest', 'application/manifest+json'],
].map(([path, file, type]) => [path, { type, body: readFileSync(new URL(`./public/${file}`, import.meta.url)) }]));

const http = createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-cache');
  const end = (code, body = '') => res.writeHead(code).end(body);
  const path = req.url.split('?')[0];
  if (path === '/health') return end(200, 'ok');
  if (path === '/session') return end(hasCookie(req) ? 204 : 401);
  if (path === '/login' && req.method === 'POST') {
    let body = '';
    try { for await (const part of req) if ((body += part).length > 1024) return end(413); } catch { return; }
    if (!sameOrigin(req) || !same(body, TOKEN)) return end(401);
    res.setHeader('Set-Cookie', `${COOKIE}=${SESSION}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`);
    return end(204);
  }
  if (req.method !== 'GET' || !Object.hasOwn(FILES, path)) return end(404);
  res.setHeader('Content-Type', FILES[path].type);
  end(200, FILES[path].body);
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

http.on('upgrade', (req, socket, head) => {
  if (!allowed(req)) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});

wss.on('connection', async (ws) => {
  let queue = Promise.resolve();
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('close', () => clients.delete(ws));
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || !Object.hasOwn(ACTIONS, msg.type)) return;
    const run = async () => {
      try {
        if (HANDS.has(msg.type) && agent.running && !agent.humanControl) throw new Error('Tap Take control first.');
        await ACTIONS[msg.type](msg);
      } catch (e) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'error', message: e.message.split('\n')[0] }));
      }
    };
    if (ORDERED.has(msg.type)) queue = queue.then(run); else run();
  });
  ws.send(JSON.stringify(agent.status()));
  ws.send(JSON.stringify({ type: 'history', items: history }));
  ws.send(JSON.stringify(proxyInfo));
  ws.send(JSON.stringify(await browser.state()));
  if (browser.lastFrame) ws.send(browser.lastFrame);
  clients.add(ws);
});

setInterval(() => {
  for (const ws of clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 20_000).unref();

const port = Number(process.env.PORT || 8080);
http.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Listening on ${port}`));

let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 8000).unref();
  await browser.close();
  process.exit(0);
});
