// Records the virtual screen as H.264 video. Each picture leaves as soon as it is encoded.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

// From best to lightest. The server moves between them to fit the phone's connection.
export const LEVELS = [
  { fps: 30, kbps: 6000 }, { fps: 30, kbps: 3000 }, { fps: 24, kbps: 1500 }, { fps: 20, kbps: 700 }, { fps: 12, kbps: 350 },
];

export class Video extends EventEmitter {
  level = 1;
  config = null;

  constructor({ display, env }) { super(); this.display = display; this.env = env; }

  // Every start begins with a full picture, so this is also how a client that fell behind catches up.
  start({ width, height }) {
    this.size = { width, height };
    this.stop();
    this.held = false;
    const { fps, kbps } = LEVELS[this.level];
    const child = this.child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin',
      '-fflags', 'nobuffer', '-probesize', '32', '-analyzeduration', '0',
      '-f', 'x11grab', '-draw_mouse', '0', '-framerate', String(fps), '-video_size', `${width}x${height}`, '-i', this.display,
      // Unchanged pictures are dropped after the first few, which sharpen the last one.
      '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,mpdecimate=keep=5:hi=64:lo=64:frac=0', '-fps_mode', 'passthrough',
      '-c:v', 'libx264', '-preset', 'superfast', '-tune', 'zerolatency', '-profile:v', 'high', '-threads', '2', '-g', '100000', '-crf', '23',
      '-maxrate', `${kbps}k`, '-bufsize', `${Math.round(kbps / 2)}k`,
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
      '-f', 'flv', '-flvflags', 'no_duration_filesize+no_metadata', '-flush_packets', '1', 'pipe:1'], { env: this.env, stdio: ['ignore', 'pipe', 'inherit'] });
    let parts = [], have = 0, need = 13, inTag = false; // 9-byte header and a 4-byte size
    child.stdout.on('data', (part) => {
      if (this.child !== child) return;
      parts.push(part); have += part.length;
      while (have >= need) {
        const all = parts.length === 1 ? parts[0] : Buffer.concat(parts);
        const piece = all.subarray(0, need), rest = all.subarray(need);
        parts = rest.length ? [rest] : []; have = rest.length;
        if (inTag) { this.#tag(piece); inTag = false; need = 11; } else if (need === 13) need = 11;
        else { this.kind = piece[0]; need = piece.readUIntBE(1, 3) + 4; inTag = true; }
      }
    });
    child.once('error', (e) => console.error(`video: ${e.message}`));
    child.once('exit', () => { if (this.child === child) { this.child = null; this.timer = setTimeout(() => this.start(this.size), 500); } });
  }

  #tag(data) {
    if (this.kind !== 9 || (data[0] & 15) !== 7) return;
    const body = Buffer.from(data.subarray(5, data.length - 4));
    if (data[1] === 0) { this.config = body; this.emit('config', body); } else if (data[1] === 1 && body.length) this.emit('picture', body, data[0] >> 4 === 1);
  }

  // While it is held, the recorder waits and skips what happens on the screen. The next picture is a current one,
  // so a slow connection gets fewer pictures and never old ones, without a new start.
  hold(on) {
    if (this.held === on) return;
    this.held = on;
    if (on) this.child?.stdout.pause(); else this.child?.stdout.resume();
  }

  stop() {
    clearTimeout(this.timer);
    const old = this.child;
    this.child = null;
    old?.kill('SIGKILL');
  }
}
