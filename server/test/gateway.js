// Direct, HTTP and SOCKS5 routes, wrong passwords, private addresses and address changes.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { connectVia, Gateway, isPrivate, publicIp } from '../gateway.js';
import { canRotate, parseProxy, sessionOf, withSession } from '../proxy.js';

assert.deepEqual(parseProxy('1.2.3.4:80:me:p@ss'), { server: 'http://1.2.3.4:80', username: 'me', password: 'p@ss' });
assert.deepEqual(parseProxy('socks5://me:x@a.example:1080'), { server: 'socks5://a.example:1080', username: 'me', password: 'x' });
assert.equal(parseProxy(' '), null);
for (const bad of ['host', 'ftp://a:1', 'a:99999', 'http://a b:1']) assert.throws(() => parseProxy(bad), bad);
const evo = parseProxy('rp.evomi.com:1000:me:pw_country-FR_session-abc12345_lifetime-60');
assert(canRotate(evo) && !canRotate(parseProxy('evomi.com.evil.example:1:a:b')) && !canRotate(null));
assert.equal(sessionOf(evo), 'abc12345'); assert.equal(withSession(evo, 'zz99zz99').password, 'pw_country-FR_hardsession-zz99zz99');
for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert(isPrivate(ip), ip);
for (const ip of ['8.8.8.8', '2606:4700::1']) assert(!isPrivate(ip), ip);
console.log('ok  proxy addresses understood, private ranges known');

const site = await new Promise((r) => { const s = http.createServer((q, w) => w.end(q.url === '/ip' ? (q.socket.viaProxy ? '' : '198.51.100.1') : `hello ${q.url}`)).listen(0, '127.0.0.1', () => r(s)); });
const S = site.address().port, base = `http://127.0.0.1:${S}`;
const G = new Gateway(), P = await G.listen(0);
const get = (url) => new Promise((r, j) => http.get({ host: '127.0.0.1', port: P, path: url, headers: { host: new URL(url).host } }, (w) => { let b = ''; w.on('data', (d) => { b += d; }); w.on('end', () => r([w.statusCode, b])); }).on('error', j));
for (const u of [`${base}/`, 'http://localhost:1/', 'http://169.254.169.254/latest']) { const [c, b] = await get(u); assert.equal(c, 502); assert.match(b, /Private/); }
const c = await new Promise((r) => { const s = net.connect(P, '127.0.0.1', () => s.write(`CONNECT 127.0.0.1:${S} HTTP/1.1\r\n\r\n`)); s.once('data', (d) => r(String(d))); });
assert.match(c, /502/);
await assert.rejects(connectVia({ server: 'http://1.1.1.1:1' }, '127.0.0.1', 80), /Private/);
console.log('ok  Chrome cannot reach private addresses');

process.env.ALLOW_PRIVATE = '1'; process.env.IP_CHECK_URL = `${base}/ip`;
assert.deepEqual(await get(`${base}/x?y=1`), [200, 'hello /x?y=1']);
assert.equal(await publicIp(null), '198.51.100.1');

const used = [];
const forward = (client, host, port, ok) => { const o = net.connect(port, host, () => { client.write(ok); client.pipe(o).pipe(client); }); o.on('error', () => client.destroy()); client.on('error', () => o.destroy()); client.on('close', () => o.destroy()); };
const web = await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => r(s)); s.on('connect', (q, k) => {
  if (q.headers['proxy-authorization'] !== `Basic ${btoa('me:secret')}`) return k.end('HTTP/1.1 407 No\r\n\r\n');
  used.push('http'); const [h, p] = q.url.split(':'); forward(k, h, +p, 'HTTP/1.1 200 OK\r\n\r\n'); }); });
const sock = await new Promise((r) => { const s = net.createServer((k) => { k.on('error', () => {}); k.once('data', (a) => { assert.deepEqual([...a], [5, 2, 0, 2]); k.write(Buffer.from([5, 2])); k.once('data', (b) => {
  const u = b.subarray(2, 2 + b[1]), pw = b.subarray(3 + b[1]); const good = `${u}:${pw}` === 'me:secret'; k.write(Buffer.from([1, good ? 0 : 1])); if (!good) return k.end();
  k.once('data', (d) => { used.push('socks'); const n = d[4]; forward(k, String(d.subarray(5, 5 + n)), d.readUInt16BE(5 + n), Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); }); }); }); }).listen(0, '127.0.0.1', () => r(s)); });
for (const [name, port] of [['http', web.address().port], ['socks5', sock.address().port]]) {
  G.use(parseProxy(`${name}://me:secret@127.0.0.1:${port}`));
  assert.deepEqual(await get(`${base}/${name}`), [200, `hello /${name}`]);
  await assert.rejects(publicIp(parseProxy(`${name}://me:wrong@127.0.0.1:${port}`)), /wrong user name or password/);
}
assert(used.includes('http') && used.includes('socks'));
console.log('ok  HTTP and SOCKS5 proxies with passwords, wrong passwords explained');

const held = net.connect(P, '127.0.0.1'); held.on('error', () => {});
held.write(`CONNECT 127.0.0.1:${S} HTTP/1.1\r\n\r\n`); await new Promise((r) => held.once('data', r));
const closed = new Promise((r) => held.once('close', r)); G.use(null); await closed;
console.log('ok  old connections close when the address changes\nAll passed'); process.exit(0);
