// The only way out for Chrome: a proxy on this machine that sends traffic on, directly or through the
// person's own proxy. Changing the address needs no Chrome restart, and private networks stay out of reach.
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import { BlockList, connect as tcp, isIP } from 'node:net';
import { connect as tls } from 'node:tls';

const blocked = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3],
]) blocked.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) blocked.addSubnet(ip, bits, 'ipv6');
export const isPrivate = (ip) => blocked.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');

const allowPrivate = () => process.env.ALLOW_PRIVATE === '1';
const TIMEOUT = 20_000;

function opened(socket, event) {
  return new Promise((resolve, reject) => {
    const stop = (e) => { socket.destroy(); reject(e); };
    socket.setTimeout(TIMEOUT, () => stop(new Error('no answer')));
    socket.once('error', stop);
    socket.once(event, () => { socket.setTimeout(0); socket.off('error', stop); resolve(socket); });
  });
}

// Reads bytes until `done` returns the length of the reply, and puts back what follows.
function read(socket, done) {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    const end = (e, value) => { clearTimeout(timer); socket.off('data', onData); socket.off('close', onClose); socket.off('error', onClose); socket.pause(); e ? (socket.destroy(), reject(e)) : resolve(value); };
    const timer = setTimeout(() => end(new Error('no answer')), TIMEOUT);
    const onClose = () => end(new Error('the proxy closed the connection'));
    const onData = (part) => {
      data = Buffer.concat([data, part]);
      let size;
      try { size = done(data); } catch (e) { return end(e); }
      if (size) { const rest = data.subarray(size); end(null, data.subarray(0, size)); if (rest.length) socket.unshift(rest); } else if (data.length > 65536) end(new Error('bad answer'));
    };
    socket.on('data', onData); socket.on('close', onClose); socket.on('error', onClose); socket.resume();
  });
}

async function direct(host, port) {
  const list = isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: false });
  const good = allowPrivate() ? list : list.filter((a) => !isPrivate(a.address));
  if (!good.length) throw new Error('Private network addresses are blocked');
  let error;
  // Connect to the address that was checked, not to the name, so it cannot change in between.
  for (const { address } of good.slice(0, 3)) try { return await opened(tcp({ host: address, port }), 'connect'); } catch (e) { error = e; }
  throw error;
}

async function socks(socket, proxy, host, port) {
  const user = Buffer.from(proxy.username || ''), pass = Buffer.from(proxy.password || '');
  socket.write(Buffer.from(user.length ? [5, 2, 0, 2] : [5, 1, 0]));
  const [, method] = await read(socket, (d) => d.length >= 2 && 2);
  if (method === 2) {
    socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
    if ((await read(socket, (d) => d.length >= 2 && 2))[1]) throw new Error('wrong user name or password');
  } else if (method) throw new Error('the proxy wants a password');
  const name = Buffer.from(host);
  socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 255])]));
  const reply = await read(socket, (d) => {
    if (d.length < 5) return 0;
    const size = 6 + ({ 1: 4, 4: 16 }[d[3]] ?? 1 + d[4]);
    return d.length >= size && size;
  });
  if (reply[1]) throw new Error(`the proxy could not connect (${reply[1]})`);
}

export async function connectVia(proxy, host, port) {
  if (!proxy) return direct(host, port);
  if (!allowPrivate() && (isIP(host) ? isPrivate(host) : /(^|\.)(localhost|local|internal)$/i.test(host))) throw new Error('Private network addresses are blocked');
  const url = new URL(proxy.server.replace(/^\w+:/, 'http:'));
  const where = { host: url.hostname, port: Number(url.port || 80) };
  const kind = proxy.server.split(':')[0];
  const socket = kind === 'https' ? await opened(tls({ ...where, servername: isIP(where.host) ? undefined : where.host }), 'secureConnect') : await opened(tcp(where), 'connect');
  try {
    if (kind === 'socks5') await socks(socket, proxy, host, port);
    else {
      const target = `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
      const auth = proxy.username ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}\r\n` : '';
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
      const head = String(await read(socket, (d) => { const i = d.indexOf('\r\n\r\n'); return i >= 0 && i + 4; }));
      const status = Number(/^HTTP\/1\.\d (\d{3})/.exec(head)?.[1]);
      if (status === 407) throw new Error('wrong user name or password');
      if (status !== 200) throw new Error(`the proxy answered ${status || 'with something else'}`);
    }
  } catch (e) { socket.destroy(); throw e; }
  return socket;
}

export class Gateway {
  proxy = null;
  sockets = new Set();

  constructor() {
    this.server = http.createServer((req, res) => this.#plain(req, res));
    this.server.on('connect', (req, client, head) => this.#tunnel(req, client, head));
    this.server.on('clientError', (e, socket) => socket.destroy());
  }

  listen(port) { return new Promise((r) => this.server.listen(port, '127.0.0.1', () => r(this.server.address().port))); }

  // Connections through the old address are closed, so pages cannot mix two addresses.
  use(proxy) {
    this.proxy = proxy;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
  }

  #track(...sockets) {
    for (const s of sockets) { this.sockets.add(s); s.on('error', () => {}); s.once('close', () => this.sockets.delete(s)); }
  }

  async #tunnel(req, client, head) {
    client.on('error', () => {});
    const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url);
    if (!m) return client.destroy();
    const proxy = this.proxy;
    let remote;
    try { remote = await connectVia(proxy, m[1], Number(m[2])); } catch (e) {
      return client.end(`HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    }
    if (client.destroyed || proxy !== this.proxy) { remote.destroy(); return client.destroy(); }
    this.#track(client, remote);
    client.write('HTTP/1.1 200 Connection established\r\n\r\n');
    if (head.length) remote.write(head);
    client.pipe(remote); remote.pipe(client);
    client.once('close', () => remote.destroy()); remote.once('close', () => client.destroy());
  }

  async #plain(req, res) {
    const fail = (text) => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }); res.end(text); };
    let url;
    try { url = new URL(req.url); } catch { return fail('Bad address'); }
    if (url.protocol !== 'http:') return fail('Bad address');
    const headers = { ...req.headers, connection: 'close' };
    delete headers['proxy-connection']; delete headers['proxy-authorization'];
    try {
      const proxy = this.proxy;
      const socket = await connectVia(proxy, url.hostname.replace(/^\[|\]$/g, ''), Number(url.port || 80));
      if (proxy !== this.proxy) { socket.destroy(); return fail('The address changed'); }
      this.#track(socket);
      const out = http.request({ createConnection: () => socket, method: req.method, path: url.pathname + url.search, headers }, (reply) => {
        const h = { ...reply.headers }; delete h.connection; delete h['keep-alive'];
        res.writeHead(reply.statusCode, reply.statusMessage, h);
        reply.pipe(res);
      });
      out.on('socket', (s) => setImmediate(() => s.resume())); // It was paused while the proxy was asked
      out.on('error', () => (res.headersSent ? res.destroy() : fail('Connection failed')));
      out.on('upgrade', () => { out.destroy(); });
      res.on('close', () => out.destroy());
      req.pipe(out);
    } catch (e) { fail(e.message); }
  }
}

const CHECK = () => new URL(process.env.IP_CHECK_URL || 'https://api.ipify.org/');

// Which address websites see through this proxy.
export async function publicIp(proxy) {
  const url = CHECK(), secure = url.protocol === 'https:';
  const raw = await connectVia(proxy, url.hostname, Number(url.port || (secure ? 443 : 80)));
  const socket = secure ? await opened(tls({ socket: raw, servername: url.hostname }), 'secureConnect') : raw;
  return new Promise((resolve, reject) => {
    const req = http.request({ createConnection: () => socket, path: url.pathname, headers: { host: url.host, connection: 'close' }, timeout: TIMEOUT }, (res) => {
      let body = '';
      res.on('data', (d) => { body = (body + d).slice(0, 200); });
      res.on('end', () => (res.statusCode === 200 && isIP(body.trim()) ? resolve(body.trim()) : reject(new Error(`status ${res.statusCode}`))));
    });
    req.on('socket', (s) => setImmediate(() => s.resume()));
    req.on('timeout', () => req.destroy(new Error('no answer')));
    req.on('error', reject);
    req.end();
  });
}
