// A virtual screen with an ordinary Chrome on it. The person's taps and keys arrive as mouse and keyboard
// input, the way remote desktop software works. Nothing scripts the browser.
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Video } from './video.js';

const run = promisify(execFile);
const SCALE = 2;
const MIN_WIDTH = 500; // Chrome cannot be narrower than this
const NOTCH = Number(process.env.SCROLL_STEP || 120); // How far Chrome moves for one step of a mouse wheel
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const KEYS = {
  Enter: 'Return', Backspace: 'BackSpace', Tab: 'Tab', Escape: 'Escape',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
};
const COMMANDS = { back: 'alt+Left', forward: 'alt+Right', reload: 'ctrl+r', newTab: 'ctrl+t', closeTab: 'ctrl+w', address: 'ctrl+l' };

export class Desktop extends EventEmitter {
  size = { width: 500, height: 900 };
  children = new Set();
  wheel = { x: 0, y: 0, steps: 0, axis: null, at: 0 };

  constructor({ display = ':50', profileDir, proxyPort, chrome = 'google-chrome-stable', args = [] }) {
    super();
    Object.assign(this, { display, profileDir, proxyPort, chrome, args });
    this.env = { ...process.env, DISPLAY: display };
    for (const secret of ['ACCESS_TOKEN', 'BROWSER_PROXY', 'ANTHROPIC_API_KEY']) delete this.env[secret];
    this.video = new Video({ display, env: this.env });
  }

  get healthy() { return !!this.chromeSince && Date.now() - this.chromeSince > 4000 && !!this.video.config; }
  get pixels() { return { width: this.size.width * SCALE, height: this.size.height * SCALE }; }

  #start(name, command, args, options = {}) {
    const child = spawn(command, args, { env: this.env, stdio: ['ignore', 'ignore', process.env.DEBUG ? 'inherit' : 'ignore'], ...options });
    this.children.add(child);
    child.once('error', (e) => { console.error(`${name}: ${e.message}`); });
    child.once('exit', () => this.children.delete(child));
    return child;
  }

  // One xdotool stays open for all input: starting a program for every tap is slow on a busy machine.
  #tool(...args) {
    if (this.closing) return;
    if (!this.hand) {
      const hand = this.hand = this.#start('input', 'xdotool', ['-'], { stdio: ['pipe', 'ignore', 'ignore'] });
      const lost = () => { if (this.hand === hand) this.hand = null; };
      hand.once('exit', lost); hand.once('error', lost); hand.stdin.on('error', lost);
    }
    this.hand.stdin.write(`${args.join(' ')}\n`);
  }

  async start() {
    const n = this.display.slice(1);
    rmSync(`/tmp/.X${n}-lock`, { force: true }); rmSync(`/tmp/.X11-unix/X${n}`, { force: true });
    const { width, height } = this.pixels;
    // Xvnc is used for its resizable screen only: it takes no network connections.
    const screen = this.#start('screen', 'Xvnc', [this.display, '-geometry', `${width}x${height}`, '-depth', '24', '-dpi', String(96 * SCALE),
      '-rfbport', '-1', '-rfbunixpath', `/tmp/screen-${n}.sock`, '-rfbunixmode', '0600', '-SecurityTypes', 'None', '-AcceptSetDesktopSize=0', '-nolisten', 'tcp', '-ac']);
    screen.once('exit', () => { if (!this.closing) this.emit('gone'); });
    for (let i = 0; ; i++) {
      try { await run('xrandr', ['--current'], { env: this.env }); break; } catch (e) { if (i > 50) throw new Error('The virtual screen did not start'); await wait(100); }
    }
    await run('xset', ['s', 'off'], { env: this.env }).catch(() => {});
    await run('xsetroot', ['-solid', 'white'], { env: this.env }).catch(() => {}); // Never black behind Chrome
    const keep = () => { if (this.closing) return; this.#start('windows', 'openbox', ['--config-file', new URL('./openbox.xml', import.meta.url).pathname]).once('exit', () => setTimeout(keep, 500)); };
    keep();
    mkdirSync(this.profileDir, { recursive: true });
    for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) rmSync(join(this.profileDir, f), { force: true });
    this.#browser();
    this.video.start(this.pixels);
  }

  #browser() {
    if (this.closing) return;
    const began = Date.now();
    const chrome = this.chromeProcess = this.#start('chrome', 'nice', ['-n', '5', this.chrome, // Taps and video go first
      `--user-data-dir=${this.profileDir}`, `--force-device-scale-factor=${SCALE}`, '--start-maximized',
      `--proxy-server=http://127.0.0.1:${this.proxyPort}`, '--proxy-bypass-list=<-loopback>',
      '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--restore-last-session', '--hide-crash-restore-bubble',
      '--disable-background-mode', ...this.args,
    ], { cwd: homedir(), detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    this.chromeSince = began;
    let words = '';
    chrome.stderr.on('data', (d) => { words = (words + d).slice(-3000); });
    chrome.once('exit', () => {
      this.chromeSince = null;
      if (this.closing) return;
      if (Date.now() - began < 5000) console.error(`Chrome stopped at once:\n${words}`);
      setTimeout(() => this.#browser(), Date.now() - began < 5000 ? 5000 : 300);
    });
  }

  // The app's space in points. Narrow phones get a 500-point-wide screen, shown smaller.
  async resize(width, height) {
    const w = Math.min(1400, Math.max(200, Number(width) || 0)), h = Math.min(1800, Math.max(200, Number(height) || 0));
    const zoom = Math.max(1, MIN_WIDTH / w);
    const next = { width: Math.round(w * zoom / 2) * 2, height: Math.round(Math.min(2000, h * zoom) / 2) * 2 };
    if (next.width === this.size.width && next.height === this.size.height) return;
    const px = { width: next.width * SCALE, height: next.height * SCALE };
    const mode = `${px.width}x${px.height}`;
    const x = (...a) => run('xrandr', a, { env: this.env, timeout: 5000 });
    const output = /^(\S+) connected/m.exec((await x('--current')).stdout)?.[1];
    // Timings mean nothing on a virtual screen, but a mode must have some.
    await x('--newmode', mode, '100', px.width, px.width + 8, px.width + 16, px.width + 24, px.height, px.height + 2, px.height + 4, px.height + 6).catch(() => {});
    await x('--addmode', output, mode).catch(() => {});
    await x('--output', output, '--mode', mode);
    this.size = next;
    this.video.start(this.pixels);
    this.emit('size', this.size);
  }

  #at(m) {
    const clamp = (v, max) => Math.round(Math.min(max - 1, Math.max(0, (Number(v) || 0))) * SCALE);
    return ['mousemove', clamp(m.x, this.size.width), clamp(m.y, this.size.height)];
  }

  tap(m) { return this.#tool(...this.#at(m), 'click', m.button === 'right' ? 3 : 1); }
  press(m) { return this.#tool(...this.#at(m), 'mousedown', 1); }
  move(m) { return this.#tool(...this.#at(m)); }
  release(m) { return this.#tool(...this.#at(m), 'mouseup', 1); }

  // Chrome only moves in whole wheel steps. The first one comes after a short way, so that a small or slow swipe
  // moves the page too. A swipe keeps to the direction it started in.
  scroll(m) {
    const w = this.wheel, now = Date.now(), d = { x: Number(m.dx) || 0, y: Number(m.dy) || 0 };
    if (now - w.at > 300) Object.assign(w, { x: 0, y: 0, steps: 0, axis: null });
    w.at = now;
    if (w.axis && d[w.axis] && w[w.axis] && Math.sign(d[w.axis]) !== Math.sign(w[w.axis])) Object.assign(w, { x: 0, y: 0, steps: 0 });
    w.x += d.x; w.y += d.y;
    const axis = w.axis || (Math.abs(w.x) > 1.5 * Math.abs(w.y) ? 'x' : 'y');
    const total = Math.min(30, Math.ceil((Math.abs(w[axis]) - NOTCH / 5) / NOTCH) - w.steps);
    if (total < 1) return;
    w.axis = axis; w.steps += total;
    const [less, more] = axis === 'y' ? [4, 5] : [6, 7];
    this.#tool(...this.#at(m), 'click', '--repeat', total, '--delay', 0, w[axis] < 0 ? less : more);
  }

  async text(value) {
    const text = String(value).slice(0, 10_000);
    if (!text) return;
    // Plain keys are typed. Everything else goes through the clipboard, which keeps every character right.
    if (text.length <= 20 && /^[\x20-\x7e]+$/.test(text)) return this.#tool('key', '--delay', 0, ...Array.from(text, (c) => `U${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
    await this.#copy(text);
    this.#tool('key', 'ctrl+v');
    await wait(60); // Chrome fetches the clipboard by itself; the next key must not overtake it
  }

  #copy(text) {
    return new Promise((resolve, reject) => {
      const clip = spawn('xclip', ['-selection', 'clipboard', '-in'], { env: this.env, stdio: ['pipe', 'ignore', 'ignore'] });
      clip.once('error', reject);
      clip.once('exit', () => resolve());
      clip.stdin.end(text);
    });
  }

  async clipboard() {
    try { return (await run('xclip', ['-selection', 'clipboard', '-out'], { env: this.env, timeout: 2000, maxBuffer: 1e6 })).stdout; } catch { return ''; }
  }

  async key(name) { if (Object.hasOwn(KEYS, name)) await this.#tool('key', KEYS[name]); }
  async command(name) { if (Object.hasOwn(COMMANDS, name)) { this.#tool('key', COMMANDS[name]); await wait(30); } }

  // Copies the address the way a person would: address bar, copy, back to the page.
  async pageAddress() {
    await this.#copy('');
    await this.#tool('key', 'ctrl+l'); await wait(120);
    await this.#tool('key', 'ctrl+c'); await wait(120);
    const url = (await this.clipboard()).trim();
    await this.#tool('key', 'Escape'); await wait(80);
    await this.#tool('key', 'Escape');
    return /^https?:\/\//.test(url) ? url : null;
  }

  async close() {
    this.closing = true;
    this.video.stop();
    // Chrome saves its tabs and cookies when it is asked to stop.
    const chrome = this.chromeProcess;
    if (chrome && chrome.exitCode === null) {
      const gone = new Promise((r) => chrome.once('exit', r));
      chrome.kill('SIGTERM'); // Only the main process: it stops the others itself
      await Promise.race([gone, wait(5000)]);
    }
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* nothing left */ }
    for (const c of this.children) c.kill('SIGTERM');
  }
}
