// Data use and delay while scrolling, on a fast and on a slow connection.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { Viewer } from './view.js';
const words = Array.from({ length: 4000 }, (_, i) => ['cloud', 'navigateur', 'bonjour', 'serveur', 'image'][(i * 7) % 5] + i).join(' ');
const site = await new Promise((r) => { const s = http.createServer((q, w) => { w.setHeader('content-type', 'text/html'); w.end(`<title>P</title><body style="font:16px sans-serif;margin:20px">${Array.from({ length: 60 }, (_, i) => `<h2>Titre ${i}</h2><div style="height:160px;background:linear-gradient(${i * 30}deg,hsl(${i * 40} 70% 60%),hsl(${i * 70} 80% 30%))"></div><p>${words.slice(i * 300, i * 300 + 700)}</p>`).join('')}`); }).listen(0, '127.0.0.1', () => r(s)); });
const port = 18095, token = 's'.repeat(32), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const srv = spawn(process.execPath, ['index.js'], { env: { ...process.env, ACCESS_TOKEN: token, PORT: port, GATEWAY_PORT: 0, DATA_DIR: mkdtempSync(join(tmpdir(), 'cb-')), SCREEN: ':79', ALLOW_PRIVATE: '1', BROWSER_PROXY: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => srv.stdout.once('data', r));
// A line with a speed limit and a delay, with the deep buffers that real networks have.
const line = (kbps, delay) => new Promise((r) => { const s = net.createServer((c) => {
  const o = net.connect(port, '127.0.0.1'); let free = 0; const due = [];
  o.on('data', (d) => { const now = Date.now(); free = Math.max(free, now) + d.length * 8 / kbps; due.push(d); setTimeout(() => c.write(due.shift()), free - now + delay / 2); });
  c.on('data', (d) => setTimeout(() => o.write(d), delay / 2)); c.on('error', () => {}); o.on('error', () => {}); c.on('close', () => o.destroy());
}).listen(0, '127.0.0.1', () => r(s.address().port)); });
const join_ = async (p) => { const ws = new WebSocket(`ws://127.0.0.1:${p}`, { headers: { authorization: `Bearer ${token}` } }); const send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m)); const v = new Viewer(send, { keep: false }); let stats; ws.on('message', (d, b) => { if (b) v.take(d); else { const m = JSON.parse(d); if (m.type === 'stats') stats = m; } }); await new Promise((r) => ws.on('open', r)); return { ws, send, v, stats: () => stats }; };
const scroll = async (c, s) => { const t = Date.now(); let down = true, n = 0; while (Date.now() - t < s * 1000) { c.send({ type: 'scroll', x: 200, y: 500, dx: 0, dy: down ? 60 : -60 }); if (++n % 40 === 0) down = !down; await wait(33); } };
try {
  let c = await join_(await line(50_000, 30)); c.send({ type: 'resize', width: 393, height: 700 }); await wait(5000);
  c.send({ type: 'command', name: 'address' }); c.send({ type: 'text', text: `http://127.0.0.1:${site.address().port}/` }); c.send({ type: 'key', key: 'Enter' }); await wait(3000);
  await scroll(c, 2); c.v.pictures = c.v.bytes = 0; await scroll(c, 6);
  const fps = c.v.pictures / 6, mbps = c.v.bytes * 8 / 6e6; console.log(`    fast line: ${fps.toFixed(0)} pictures/s, ${mbps.toFixed(1)} Mb/s, delay ${c.stats().ping} ms, load ${c.stats().load}%`);
  assert(fps > 15 && mbps < 7 && c.stats().ping < 200 && !c.v.bad); await wait(2000);
  // The best of three: a change of setting sends one full picture.
  let still = Infinity; for (let i = 0; i < 3; i++) { c.v.bytes = 0; await wait(1500); still = Math.min(still, c.v.bytes * 8 / 1500); }
  console.log(`    still page: ${still.toFixed(0)} kb/s`); assert(still < 100); c.ws.close(); await wait(300);
  for (const [kbps, delay, least, most] of [[2500, 80, 10, 700], [900, 120, 6, 1200]]) {
    c = await join_(await line(kbps, delay)); await scroll(c, 14); c.v.pictures = 0; await scroll(c, 6); const s = c.stats();
    console.log(`    ${kbps / 1000} Mb/s line: ${(c.v.pictures / 6).toFixed(0)} pictures/s, delay ${s.ping} ms, setting ${s.level}`);
    assert(c.v.pictures / 6 >= least && s.ping < most && !c.v.bad); c.ws.close(); await wait(300);
  }
  console.log('All passed');
} finally { srv.kill(); await Promise.race([new Promise((r) => srv.once('exit', r)), wait(9000)]); }
process.exit(0);
