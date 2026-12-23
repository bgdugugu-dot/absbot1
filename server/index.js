import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { Agent } from './agent.js';
import { Browser } from './browser.js';

const TOKEN = process.env.ACCESS_TOKEN || '';
if (TOKEN.length < 24) {
  console.error('Set ACCESS_TOKEN to at least 24 characters (openssl rand -hex 32).');
  process.exit(1);
}

const hash = (s) => createHash('sha256').update(s).digest();
const allowed = (req) => timingSafeEqual(hash(req.headers.authorization || ''), hash(`Bearer ${TOKEN}`));

const browser = new Browser();
await browser.start({
  profileDir: process.env.PROFILE_DIR || './profile',
  sandbox: process.env.CHROMIUM_SANDBOX !== '0',
  proxy: process.env.BROWSER_PROXY,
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
  control: (m) => agent.setControl(m.on),
};
// Only input has to stay in order; slow things must not hold it up.
const ORDERED = new Set(['tap', 'scroll', 'text', 'key']);
// While the AI works, the page is view-only until the person takes control.
const HANDS = new Set([...ORDERED, 'navigate', 'back', 'forward', 'reload', 'newTab', 'selectTab', 'closeTab']);

const http = createServer((req, res) => {
  res.writeHead(req.url === '/health' ? 200 : 404).end(req.url === '/health' ? 'ok' : '');
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

http.on('upgrade', (req, socket, head) => {
  // Browsers always send Origin; the app does not. This keeps web pages out.
  if (!allowed(req) || req.headers.origin) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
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

browser.context.on('close', () => { if (!browser.closing) process.exit(1); }); // Docker restarts it
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  if (browser.closing) return;
  setTimeout(() => process.exit(1), 8000).unref();
  await browser.close();
  process.exit(0);
});
