// Starts a local page, the browser and a scripted model, then checks the whole path.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { Agent } from '../agent.js';
import { Browser, checkUrl } from '../browser.js';

const site = createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end(`<title>Test</title><style>body{margin:0}#b{position:absolute;left:0;top:0;width:200px;height:100px}#i{position:absolute;top:120px;left:0;width:200px;height:40px}#p{position:absolute;top:180px}</style>
    <button id=b onclick="document.title='clicked'">Press me</button><input id=i placeholder=Name oninput="document.title=this.value"><input id=p type=password placeholder=Secret>
    <a style="position:absolute;top:220px" href="/two" target=_blank>Second</a><div style="height:3000px"></div>`);
}).listen(0);
await new Promise((r) => site.once('listening', r));
const url = `http://127.0.0.1:${site.address().port}/`;
const until = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`Timed out: ${what}`); };

// 1. Address rules
for (const bad of ['http://127.0.0.1/', 'http://169.254.169.254/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://localhost/', 'file:///etc/passwd']) await assert.rejects(checkUrl(bad), bad);
console.log('ok  private addresses blocked');

// 2. Server over WebSocket
const token = 't'.repeat(32), port = 18080;
const env = { ...process.env, ACCESS_TOKEN: token, PORT: port, ALLOW_PRIVATE: '1', PROFILE_DIR: mkdtempSync(join(tmpdir(), 'cb-')), ANTHROPIC_API_KEY: '' };
const srv = spawn(process.execPath, ['index.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  await new Promise((r, j) => { srv.stdout.once('data', r); srv.once('exit', () => j(new Error('server exited'))); });
  const open = (headers) => new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}`, { headers }); w.on('open', () => r(w)); w.on('error', () => r(null)); });
  assert.equal(await open({}), null);
  assert.equal(await open({ authorization: `Bearer ${token}`, origin: 'https://evil.example' }), null);
  console.log('ok  wrong token and web origins refused');

  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { authorization: `Bearer ${token}` } });
  let state, frame, frames = 0, errors = [];
  ws.on('message', (d, bin) => { if (bin) { frame = d; frames++; } else { const m = JSON.parse(d); if (m.type === 'state') state = m; if (m.type === 'error') errors.push(m.message); } });
  await new Promise((r) => ws.on('open', r));
  const send = (m) => ws.send(JSON.stringify(m));
  const title = () => state?.tabs.find((t) => t.id === state.active)?.title;
  send({ type: 'resize', width: 400, height: 600 });
  send({ type: 'navigate', url });
  await until(() => title() === 'Test' && frame, 'page and frame');
  assert.equal(frame.readUInt16BE(0), 0xffd8);
  console.log(`ok  page streamed (${frames} frames, last ${frame.length} bytes)`);
  send({ type: 'tap', x: 100, y: 50 }); send({ type: 'reload' });
  await new Promise((r) => setTimeout(r, 500));
  send({ type: 'tap', x: 100, y: 140 }); send({ type: 'text', text: 'héllo' }); send({ type: 'key', key: 'Backspace' });
  await new Promise((r) => setTimeout(r, 300));
  const before = frames;
  send({ type: 'scroll', x: 100, y: 300, dx: 0, dy: 400 });
  await until(() => frames > before, 'frame after scroll');
  send({ type: 'newTab' });
  await until(() => state.tabs.length === 2 && state.tabs[0].title === 'héll', 'typing and new tab');
  console.log('ok  tap, typing, scroll and new tab');
  send({ type: 'closeTab', id: state.active });
  await until(() => state.tabs.length === 1, 'close tab');
  send({ type: 'agent', text: 'hi' });
  await until(() => errors.some((e) => e.includes('ANTHROPIC_API_KEY')), 'missing key message');
  console.log('ok  tabs close, clear message without API key');
  ws.close();
} finally { srv.kill(); await new Promise((r) => srv.once('exit', r)); }

// 3. Agent loop with a scripted model
process.env.ALLOW_PRIVATE = '1';
const browser = new Browser();
await browser.start({ profileDir: mkdtempSync(join(tmpdir(), 'cb-')), sandbox: process.env.CHROMIUM_SANDBOX !== '0' });
const events = [];
const agent = new Agent(browser, (e) => events.push(e));
const refs = {}; let n = 0; const seen = [];
const call = (name, input) => ({ content: [{ type: 'tool_use', id: `c${n}`, name, input }] });
agent.createMessage = async ({ messages }) => {
  const last = messages.at(-1).content;
  const text = Array.isArray(last) ? String(last[0].content) : last;
  seen.push(text);
  for (const [, ref, label] of text.matchAll(/\[(f\d+e\d+)\] \S+ "([^"]*)"/g)) refs[label] = ref;
  return [() => call('navigate', { url }), () => call('click', { ref: refs['Press me'] }), () => call('type', { ref: refs.Secret, text: 'x' }),
    () => call('ask_user', { question: 'Continue?' }), () => call('type', { ref: refs.Name, text: 'Ada' }), () => call('click', { ref: refs.Second }),
    () => ({ content: [{ type: 'text', text: 'Done.' }] })][n++]();
};
const run = agent.send('test');
await until(() => events.some((e) => e.event === 'question'), 'question');
agent.setControl(true);
await agent.send('yes');
await new Promise((r) => setTimeout(r, 400));
assert.equal(n, 4, 'must wait while the person has control');
agent.setControl(false);
await run;
assert.match(seen[2], /Title: clicked/);
assert.match(seen[3], /Password fields/);
assert.match(seen[4], /^yes/);
assert.match(seen[5], /Title: Ada/);
assert.match(seen[6], /\/two/);
assert.equal(events.filter((e) => e.event === 'text').at(-1).text, 'Done.');
console.log('ok  AI loop: navigate, click, type, ask, take control, popup');
n = 3; const p2 = agent.send('again'); await until(() => agent.status().waiting, 'waiting'); agent.stop(); await p2;
assert.equal(agent.running, false);
console.log('ok  AI stop');
await browser.close(); site.close(); console.log('All passed'); process.exit(0);
