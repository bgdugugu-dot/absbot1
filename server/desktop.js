// A virtual screen with an ordinary Chrome on it. The person's taps and keys arrive as mouse and keyboard
// input, the way remote desktop software works. Nothing scripts the browser.
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SCALE = 2;
const MIN_WIDTH = 500; // Chrome cannot be narrower than this
const NOTCH = Number(process.env.SCROLL_STEP || 120); // How far Chrome moves for one step of a mouse wheel
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const START = Buffer.from([0xff, 0xd8]), END = Buffer.from([0xff, 0xd9]);

const KEYS = {
  Enter: 'Return', Backspace: 'BackSpace', Tab: 'Tab', Escape: 'Escape',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
};
const COMMANDS = { back: 'alt+Left', forward: 'alt+Right', reload: 'ctrl+r', newTab: 'ctrl+t', closeTab: 'ctrl+w', address: 'ctrl+l' };

export class Desktop extends EventEmitter {
  size = { width: 500, height: 900 };
  lastFrame = null;
  children = new Set();
  wheel = { x: 0, y: 0 };

  constructor({ display = ':50', profileDir, proxyPort, chrome = 'google-chrome-stable', args = [] }) {
    super();
    Object.assign(this, { display, profileDir, proxyPort, chrome, args });
    this.env = { ...process.env, DISPLAY: display };
    for (const secret of ['ACCESS_TOKEN', 'BROWSER_PROXY', 'ANTHROPIC_API_KEY']) delete this.env[secret];
  }

  get healthy() { return !!this.chromeSince && Date.now() - this.chromeSince > 4000 && !!this.lastFrame; }
  get pixels() { return { width: this.size.width * SCALE, height: this.size.height * SCALE }; }

  #start(name, command, args, options = {}) {
    const child = spawn(command, args, { env: this.env, stdio: ['ignore', 'ignore', process.env.DEBUG ? 'inherit' : 'ignore'], ...options });
    this.children.add(child);
    child.once('error', (e) => { console.error(`${name}: ${e.message}`); });
    child.once('exit', () => this.children.delete(child));
    return child;
  }

  async #tool(...args) { return (await run('xdotool', args.map(String), { env: this.env, timeout: 8000 })).stdout; }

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
    const keep = () => { if (this.closing) return; this.#start('windows', 'openbox', ['--config-file', new URL('./openbox.xml', import.meta.url).pathname]).once('exit', () => setTimeout(keep, 500)); };
    keep();
    mkdirSync(this.profileDir, { recursive: true });
    for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) rmSync(join(this.profileDir, f), { force: true });
    this.#browser();
    this.#record();
  }

  #browser() {
    if (this.closing) return;
    const began = Date.now();
    const chrome = this.chromeProcess = this.#start('chrome', this.chrome, [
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

  // Only changed pictures are encoded, so a still page uses almost no data.
  #record() {
    if (this.closing) return;
    const { width, height } = this.pixels;
    const child = this.recorder = this.#start('recorder', 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin',
      '-f', 'x11grab', '-draw_mouse', '0', '-framerate', process.env.FPS || '20', '-video_size', `${width}x${height}`, '-i', this.display,
      '-vf', 'mpdecimate=hi=64:lo=64:frac=0', '-fps_mode', 'passthrough', '-c:v', 'mjpeg', '-threads', '1',
      '-q:v', process.env.PICTURE_QUALITY || '6', '-f', 'image2pipe', '-flush_packets', '1', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
    let data = Buffer.alloc(0), from = 0;
    child.stdout.on('data', (part) => {
      data = data.length ? Buffer.concat([data, part]) : part;
      for (let end; (end = data.indexOf(END, from)) >= 0; from = 0) {
        const frame = data.subarray(0, end + 2);
        data = data.subarray(end + 2);
        if (this.recorder !== child || frame.indexOf(START) !== 0) continue;
        this.lastFrame = Buffer.from(frame);
        this.emit('frame', this.lastFrame);
      }
      from = Math.max(0, data.length - 1);
    });
    child.once('exit', () => { if (this.recorder === child) setTimeout(() => this.#record(), 300); });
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
    const old = this.recorder;
    this.recorder = null;
    old?.kill('SIGKILL');
    this.#record();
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

  async scroll(m) {
    const steps = [];
    for (const [axis, less, more] of [['y', 4, 5], ['x', 6, 7]]) {
      const d = Number(m[`d${axis}`]) || 0;
      if (Math.sign(d) !== Math.sign(this.wheel[axis])) this.wheel[axis] = 0;
      this.wheel[axis] += d;
      const count = Math.min(30, Math.trunc(Math.abs(this.wheel[axis]) / NOTCH));
      if (!count) continue;
      const sign = Math.sign(this.wheel[axis]);
      this.wheel[axis] -= sign * count * NOTCH;
      steps.push('click', '--repeat', count, '--delay', 0, sign < 0 ? less : more);
    }
    if (steps.length) await this.#tool(...this.#at(m), ...steps);
  }

  async text(value) {
    const text = String(value).slice(0, 10_000);
    if (!text) return;
    // Plain keys are typed. Everything else goes through the clipboard, which keeps every character right.
    if (text.length <= 20 && /^[\x20-\x7e]+$/.test(text)) return this.#tool('type', '--delay', 0, '--', text);
    await this.#copy(text);
    await this.#tool('key', 'ctrl+v');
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
  async command(name) { if (Object.hasOwn(COMMANDS, name)) await this.#tool('key', COMMANDS[name]); }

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
