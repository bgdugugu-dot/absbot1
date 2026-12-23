import { EventEmitter } from 'node:events';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { chromium } from 'playwright';

// Addresses that would let a page or the AI reach your VPS or private network.
const blocked = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16],
]) blocked.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]]) blocked.addSubnet(ip, bits, 'ipv6');

export async function checkUrl(raw) {
  let text = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    text = /^[^\s/]+\.[^\s/]+/.test(text) && !/\s/.test(text)
      ? `https://${text}`
      : `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
  }
  const url = new URL(text);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http and https addresses are allowed');
  if (process.env.ALLOW_PRIVATE === '1') return url.href;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (ips.some((ip) => blocked.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4'))) {
    throw new Error('Private network addresses are blocked');
  }
  return url.href;
}

// Runs in the page: tags what can be used and returns a compact text outline.
function outline(prefix) {
  const usable = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=combobox],[role=textbox],[contenteditable=true],[onclick]';
  const lines = [];
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  window.__cbNext ??= 1;
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = clean(node.textContent);
      if (t) lines.push(t.slice(0, 400));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|IFRAME)$/i.test(node.tagName)) return;
    const contents = getComputedStyle(node).display === 'contents';
    if (!contents && getComputedStyle(node).display === 'none') return;
    if (node.matches(usable) && visible(node)) {
      if (!node.dataset.cbRef) node.dataset.cbRef = String(window.__cbNext++);
      const secret = node.type === 'password';
      const label = clean(node.getAttribute('aria-label') || node.labels?.[0]?.innerText || node.innerText
        || node.placeholder || node.title || node.querySelector('img')?.alt || node.name).slice(0, 150);
      const kind = node.getAttribute('role') || (node.tagName === 'INPUT' ? `input:${node.type}` : node.tagName.toLowerCase());
      let extra = '';
      if (secret) extra = node.value ? ' (filled)' : ' (empty)';
      else if (node.tagName === 'SELECT') extra = ` options=${JSON.stringify([...node.options].slice(0, 30).map((o) => clean(o.text)))} selected=${JSON.stringify(clean(node.selectedOptions[0]?.text))}`;
      else if (/^(checkbox|radio)$/.test(node.type)) extra = node.checked ? ' (checked)' : ' (unchecked)';
      else if ('value' in node && node.tagName !== 'BUTTON' && node.value) extra = ` value=${JSON.stringify(node.value.slice(0, 200))}`;
      lines.push(`[${prefix}e${node.dataset.cbRef}] ${kind} "${label}"${extra}`);
      return;
    }
    if (/^H[1-6]$/.test(node.tagName)) { lines.push(`${'#'.repeat(+node.tagName[1])} ${clean(node.innerText)}`); if (!node.querySelector(usable)) return; }
    for (const child of (node.shadowRoot || node).childNodes) walk(child);
  };
  if (document.body) walk(document.body);
  return lines.join('\n');
}

const IP_CHECK = process.env.IP_CHECK_URL || 'https://api.ipify.org/';

export class Browser extends EventEmitter {
  pages = new Map();
  nextId = 1;
  active = null;
  viewport = { width: 390, height: 700 };
  lastFrame = null;
  reopening = new Map();
  unopened = [];

  async start({ profileDir, headless = true, sandbox = true, proxy }) {
    this.options = { profileDir, headless, sandbox };
    this.proxy = proxy || null;
    this.context = await chromium.launchPersistentContext(profileDir, {
      headless,
      chromiumSandbox: sandbox,
      viewport: this.viewport,
      deviceScaleFactor: 2,
      args: ['--force-device-scale-factor=2', ...(process.env.TEST_CHROMIUM_ARGS ? [process.env.TEST_CHROMIUM_ARGS] : [])], // Without this the stream is 1x and blurry
      acceptDownloads: false,
      proxy: proxy || undefined,
    });
    this.context.setDefaultTimeout(10_000);
    this.context.setDefaultNavigationTimeout(30_000);
    const context = this.context;
    context.on('close', () => { if (!this.closing) this.emit('gone'); });
    this.context.on('page', (p) => this.#adopt(p, true).catch((e) => console.error('tab:', e.message)));
    for (const p of this.context.pages()) await this.#adopt(p, true);
    if (!this.pages.size) await this.newTab();
    if (this.watching) return;
    this.watching = true;
    // Pages can change their title at any time without an event, so look for it.
    setInterval(async () => {
      const state = await this.state().catch(() => null);
      const text = JSON.stringify(state);
      if (!state || text === this.lastState) return;
      this.lastState = text;
      this.emit('state', state);
    }, 1000).unref();
  }

  get page() {
    const page = this.pages.get(this.active);
    if (!page) throw new Error('No open tab');
    return page;
  }

  async #adopt(page, select) {
    for (const p of this.pages.values()) if (p === page) return;
    const id = this.nextId++;
    this.pages.set(id, page);
    page.on('load', () => this.#changed());
    page.on('domcontentloaded', () => this.#changed());
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) this.#changed(); });
    page.on('close', async () => {
      this.pages.delete(id);
      if (this.closing) return;
      if (this.active !== id) return this.#changed();
      this.active = null;
      const next = [...this.pages.keys()].pop();
      try { next ? await this.select(next) : await this.newTab(); } catch { /* browser is closing */ }
    });
    if (select) await this.select(id);
  }

  #changed() {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => this.emit('state', await this.state()), 80);
  }

  async state() {
    const tabs = await Promise.all([...this.pages].map(async ([id, p]) => ({
      id, url: p.url(), title: await Promise.race([p.title().catch(() => ''), new Promise((r) => setTimeout(r, 500, ''))]),
    })));
    return { type: 'state', active: this.active, tabs, viewport: this.viewport };
  }

  async newTab() { await this.context.newPage(); }
  async closeTab(id) { await this.pages.get(id)?.close(); }

  async select(id) {
    const page = this.pages.get(id);
    if (!page) return;
    this.active = id;
    await page.bringToFront();
    await page.setViewportSize(this.viewport);
    await this.#cast();
    this.#changed();
  }

  // Serialised so that quick tab changes cannot leave two streams running.
  #cast(tries = 6) {
    this.casting = (this.casting || Promise.resolve()).then(async () => {
      await this.cdp?.detach().catch(() => {});
      const page = this.pages.get(this.active);
      if (!page) return;
      const cdp = await this.context.newCDPSession(page);
      this.cdp = cdp;
      cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
        cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
        if (this.cdp !== cdp) return;
        this.lastFrame = Buffer.from(data, 'base64');
        this.emit('frame', this.lastFrame);
      });
      await cdp.send('Page.startScreencast', {
        format: 'jpeg', quality: Number(process.env.JPEG_QUALITY || 65),
        maxWidth: this.viewport.width * 2, maxHeight: this.viewport.height * 2,
      });
    }).catch((e) => {
      // Chromium can refuse while it is still switching tabs.
      if (tries > 1 && !this.closing) setTimeout(() => this.#cast(tries - 1), 300);
      else if (!this.closing) console.error('screencast:', e.message);
    });
    return this.casting;
  }

  async resize(width, height) {
    const clamp = (v, lo, hi) => Math.round(Math.min(hi, Math.max(lo, Number(v) || lo)));
    const next = { width: clamp(width, 280, 1600), height: clamp(height, 280, 1600) };
    if (next.width === this.viewport.width && next.height === this.viewport.height) return;
    this.viewport = next;
    await this.page.setViewportSize(next);
    await this.#cast();
  }

  async navigate(raw) {
    const url = await checkUrl(raw);
    await this.page.goto(url, { waitUntil: 'domcontentloaded' });
  }

  async snapshot() {
    const page = this.page;
    const parts = [`Title: ${await page.title()}`, `URL: ${page.url()}`];
    const frames = page.frames();
    for (let i = 0; i < frames.length; i++) {
      const text = await frames[i].evaluate(outline, `f${i}`).catch(() => '');
      if (text) parts.push(i ? `--- frame ${i} ---\n${text}` : text);
    }
    const all = parts.join('\n');
    return all.length > 30_000 ? `${all.slice(0, 30_000)}\n[cut: page is longer]` : all;
  }

  locate(ref) {
    const m = /^f(\d+)e(\d+)$/.exec(ref);
    const frame = m && this.page.frames()[Number(m[1])];
    if (!frame) throw new Error(`Unknown ref ${ref}; take a new snapshot`);
    return frame.locator(`[data-cb-ref="${m[2]}"]`);
  }

  async screenshot() { return (await this.page.screenshot({ type: 'jpeg', quality: 60, scale: 'css' })).toString('base64'); }
  // Chromium reads its proxy only at start, so changing it restarts the browser with the same tabs.
  async setProxy(proxy) {
    if (this.restarting) throw new Error('The proxy is already being changed');
    this.restarting = true;
    const old = this.proxy;
    // A tab that is still being reopened from the last change is not on its own address yet.
    const urls = [...this.pages.values()].map((p) => this.reopening.get(p) ?? p.url())
      .concat(this.unopened).filter((u) => /^https?:/.test(u) && u !== IP_CHECK);
    this.unopened = [];
    this.reopening.clear();
    try {
      await this.#restart(proxy);
      try {
        const ip = await this.publicIp();
        this.#reopen(urls);
        return ip;
      } catch (e) {
        if (!proxy) { this.#reopen(urls); return null; }
        await this.#restart(old);
        this.#reopen(urls);
        throw new Error(`The proxy did not work, so it was not kept (${e.message.split('\n')[0].replace(/^.*?: /, '')})`);
      }
    } finally { this.restarting = false; }
  }

  async #restart(proxy) {
    this.closing = true;
    await this.context.close();
    this.pages.clear();
    this.active = null;
    this.lastFrame = null;
    this.closing = false;
    await this.start({ ...this.options, proxy });
  }

  #reopen(urls) {
    if (!urls.length) urls = ['about:blank']; // Leave the page that showed the address
    const context = this.context;
    this.unopened = urls.slice(1);
    const first = this.page;
    urls.forEach(async (url, i) => {
      let page = first;
      try {
        if (i) {
          page = await context.newPage();
          if (context !== this.context) return;
          this.unopened.splice(this.unopened.indexOf(url), 1);
        }
        this.reopening.set(page, url);
        await page.goto(url, { waitUntil: 'commit' });
      } catch { /* the tab shows its own error */ } finally {
        if (context === this.context) this.reopening.delete(page);
      }
    });
  }

  async publicIp() {
    const page = this.page;
    const reply = await page.goto(IP_CHECK, { timeout: 20_000 });
    const ip = (await reply.text()).trim();
    if (!reply.ok() || !isIP(ip)) throw new Error(`x: status ${reply.status()}`);
    return ip;
  }

  async close() { this.closing = true; await this.context?.close(); }
}
