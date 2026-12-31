// Plays the app's part for the video: confirms pictures and can decode what it received.
import { spawnSync } from 'node:child_process';
export class Viewer {
  pictures = 0; bytes = 0; config = null; stream = []; log = []; bad = 0; last = null;
  constructor(send, { delay = 0, keep = true } = {}) { Object.assign(this, { send, delay, keep }); }
  take(d) {
    const kind = d[0], n = d.readUInt32BE(1), body = d.subarray(5);
    if (kind === 1) { this.config = body; return; }
    if (kind === 2) this.stream = [this.config]; else if (!this.stream.length || (this.last !== null && n !== this.last + 1)) this.bad++;
    this.last = n; this.pictures++; this.bytes += d.length; if (this.keep) this.stream.push(body);
    if (this.record) this.log.push([Date.now(), kind, Buffer.from(body), this.config]);
    this.delay ? setTimeout(() => this.send({ type: 'ack', n }), this.delay) : this.send({ type: 'ack', n });
  }
  // The newest picture as a JPEG, decoded from everything since the last full one.
  picture(file) {
    const sep = Buffer.from([0, 0, 0, 1]), out = [], c = this.stream[0];
    let i = 6; for (let k = c[5] & 31; k--;) { const l = c.readUInt16BE(i); out.push(sep, c.subarray(i + 2, i + 2 + l)); i += 2 + l; }
    for (let k = c[i++]; k--;) { const l = c.readUInt16BE(i); out.push(sep, c.subarray(i + 2, i + 2 + l)); i += 2 + l; }
    for (const p of this.stream.slice(1)) for (let j = 0; j < p.length;) { const l = p.readUInt32BE(j); out.push(sep, p.subarray(j + 4, j + 4 + l)); j += 4 + l; }
    const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'h264', '-i', 'pipe:0', '-update', '1', '-q:v', '2', '-y', file], { input: Buffer.concat(out) });
    if (r.status) throw new Error(String(r.stderr).slice(-300));
    return spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]).stdout.toString().trim();
  }
}
