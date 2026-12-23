import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

// Accepts scheme://user:pass@host:port, host:port and host:port:user:pass.
export function parseProxy(raw) {
  let text = String(raw || '').trim();
  if (!text) return null;
  const parts = /^(?:(https?|socks5):\/\/)?([^\s:@/]+):(\d+):([^:\s]+):(\S+)$/i.exec(text);
  let url;
  try {
    if (parts) {
      url = new URL(`${parts[1] || 'http'}://${parts[2]}:${parts[3]}`);
      return check({ protocol: url.protocol, host: url.hostname, port: parts[3], username: parts[4], password: parts[5] });
    }
    if (!text.includes('://')) text = `http://${text}`;
    const port = /:(\d+)\/?$/.exec(text)?.[1]; // URL drops default ports such as 80
    url = new URL(text);
    return check({ protocol: url.protocol, host: url.hostname, port, username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) });
  } catch (e) {
    throw e.shown ? e : fail('Write the proxy as host:port, host:port:user:password or scheme://user:password@host:port');
  }
}

const fail = (message) => Object.assign(new Error(message), { shown: true });

function check({ protocol, host, port, username, password }) {
  if (!['http:', 'https:', 'socks5:'].includes(protocol)) throw fail('Use an http, https or socks5 proxy');
  if (!host || !port || Number(port) < 1 || Number(port) > 65535) throw fail('The proxy needs a host and a port');
  if (protocol === 'socks5:' && username) throw fail('Chromium cannot use a SOCKS5 proxy with a password. Use its HTTP address instead.');
  return { server: `${protocol}//${host}:${port}`, ...(username ? { username, password } : {}) };
}

// Evomi keeps one address per session key, which is written at the end of the password.
// Without a key every request leaves from another address, which breaks many sites.
const SESSION = /_(?:hard|locked)?session-([a-z0-9]+)/i;
export const canRotate = (proxy) => !!proxy?.username && /(^|\.)evomi(-proxy)?\.com$/.test(new URL(proxy.server.replace(/^\w+:/, 'http:')).hostname);
export const sessionOf = (proxy) => SESSION.exec(proxy?.password || '')?.[1] ?? null;
export function withSession(proxy, id = randomBytes(4).toString('hex')) {
  const password = proxy.password.replace(SESSION, '').replace(/_lifetime-\d+/i, '');
  return { ...proxy, password: `${password}_hardsession-${id}` };
}
export const sameAccount = (a, b) => !!a && !!b && a.server === b.server && a.username === b.username
  && withSession(a, 'x').password === withSession(b, 'x').password;

export const loadProxy = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

export function saveProxy(file, proxy) {
  if (!proxy) return rmSync(file, { force: true });
  writeFileSync(`${file}.new`, JSON.stringify(proxy), { mode: 0o600 });
  renameSync(`${file}.new`, file);
}
