// Plays a recorded screen to the app, for the simulator test.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { WebSocketServer } = createRequire(new URL('../server/index.js', import.meta.url))('ws');
const file = readFileSync(process.argv[2]), items = [];
for (let i = 0; i < file.length;) { const size = file.readUInt32BE(i); items.push([file.readUInt32BE(i + 4), file[i + 8], file.subarray(i + 9, i + 9 + size)]); i += 9 + size; }
let confirmed = 0;
new WebSocketServer({ port: 8099 }).on('connection', (ws) => {
  console.log('connected'); let n = 0, timers = [];
  const send = (m) => ws.send(JSON.stringify(m));
  send({ type: 'screen', width: 500, height: 814 });
  send({ type: 'proxy', server: 'http://rp.evomi.com:1000', on: true, canRotate: true, current: 'a', ips: [{ id: 'a', ip: '203.0.113.7', at: Date.now() }] });
  const play = () => { timers.forEach(clearTimeout); timers = items.map(([at, kind, body]) => setTimeout(() => { const h = Buffer.alloc(5); h[0] = kind; h.writeUInt32BE(kind === 1 ? n : ++n, 1); ws.send(Buffer.concat([h, body])); }, at)); timers.push(setTimeout(play, items.at(-1)[0] + 3000)); };
  play();
  const stats = setInterval(() => send({ type: 'stats', ping: 42, fps: 30, kbps: 2900, load: 40 }), 2000);
  ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'ack') { if (++confirmed % 50 === 0) console.log('confirmed', confirmed); } else console.log(String(d).slice(0, 200)); });
  ws.on('close', () => { timers.forEach(clearTimeout); clearInterval(stats); console.log('closed'); });
});
