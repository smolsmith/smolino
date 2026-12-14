// Contract SC (docs/decisions/0013, 2026-12-10): the pure part of the screen check tool
// (tools/screen.ts). Development only: not part of the daemon or the app (the app bundles
// only its vite entry points; app/tools/check-package.mjs looks at what is packed).
//
//   allowedCommand()  the only lines the tool sends besides heartbeats and hello
//   ScrCollector      @scr lines (firmware src/smolino_apps/dev/screen_dump.h) -> pixels
//   toRgb(), encodePng(), contactSheet()   pixels -> PNG (node:zlib only)
import { crc32, deflateSync } from "node:zlib";

// The board's test commands the tool may send (firmware status_cmds.cpp handleLine; the state
// names are cmdState's list). Nothing that writes to the board's flash, sends data or sound.
export const STATES = [
  "sleep", "idle", "busy", "attention", "celebrate", "dizzy", "heart",
  "thinking", "working", "subagent", "compact", "permission", "notify", "done", "error",
] as const;
const ALLOWED: readonly RegExp[] = [
  new RegExp(`^state (${STATES.join("|")}|auto)$`),
  /^screen (usage|char)$/,
  /^rot( (auto|[0-3]))?$/,
  /^scr$/,
];
export const allowedCommand = (line: string): boolean => ALLOWED.some((re) => re.test(line));

export interface Frame { w: number; h: number; rotation: number; px: Uint16Array }
export type Collected = { kind: "more" } | { kind: "frame"; frame: Frame } | { kind: "error"; reason: string };

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_SIDE = 2048;

// Feed it every board line; lines that are not @scr pass as "more". A frame is given only when
// the begin line, every data line in order and the end line's counts and CRC agree.
export class ScrCollector {
  private w = 0;
  private h = 0;
  private rotation = 0;
  private seq = 0;
  private chunks: Buffer[] = [];
  private open = false;

  feed(line: string): Collected {
    const l = line.replace(/\r?\n$/, "");
    if (!l.startsWith("@scr ")) return { kind: "more" };
    const f = l.split(" ");
    if (f[1] === "begin") {
      const [w, h, r] = [Number(f[2]), Number(f[3]), Number(f[4])];
      if (f.length !== 6 || f[5] !== "rle16" || !Number.isInteger(w) || !Number.isInteger(h) || !Number.isInteger(r)
          || w < 1 || h < 1 || w > MAX_SIDE || h > MAX_SIDE || r < 0 || r > 3) {
        return this.fail(`bad begin line: ${l.slice(0, 60)}`);
      }
      Object.assign(this, { w, h, rotation: r, seq: 0, chunks: [], open: true });
      return { kind: "more" };
    }
    if (!this.open) return this.fail(`${f[1]} line without begin`);
    if (f[1] === "d") {
      if (f.length !== 4 || Number(f[2]) !== this.seq || !B64.test(f[3]!) || f[3]!.length % 4 !== 0) {
        return this.fail(`data line ${this.seq} missing or broken (got: ${l.slice(0, 40)})`);
      }
      const b = Buffer.from(f[3]!, "base64");
      if (b.length % 4 !== 0) return this.fail(`data line ${this.seq}: not whole runs`);
      this.chunks.push(b);
      this.seq++;
      return { kind: "more" };
    }
    if (f[1] === "end") {
      this.open = false;
      const [lines, pixels, crc] = [Number(f[2]), Number(f[3]), f[4] ?? ""];
      if (f.length !== 5 || lines !== this.seq || pixels !== this.w * this.h || !/^[0-9a-f]{8}$/.test(crc)) {
        return this.fail(`end line does not match (lines ${this.seq}, pixels ${this.w * this.h}): ${l}`);
      }
      const runs = Buffer.concat(this.chunks);
      const px = new Uint16Array(pixels);
      let at = 0;
      for (let i = 0; i < runs.length; i += 4) {
        const count = runs.readUInt16LE(i);
        const v = runs.readUInt16LE(i + 2);
        if (count === 0 || at + count > pixels) return this.fail("runs do not add up to the frame");
        px.fill(v, at, at + count);
        at += count;
      }
      if (at !== pixels) return this.fail(`runs cover ${at} of ${pixels} pixels`);
      const bytes = Buffer.from(px.buffer, px.byteOffset, px.byteLength);   // little endian, as the board's memory
      if (crc32(bytes).toString(16).padStart(8, "0") !== crc) return this.fail("CRC does not match");
      return { kind: "frame", frame: { w: this.w, h: this.h, rotation: this.rotation, px } };
    }
    return this.fail(`unknown @scr line: ${l.slice(0, 40)}`);
  }

  private fail(reason: string): Collected {
    this.open = false;
    this.chunks = [];
    return { kind: "error", reason };
  }
}

// The canvas keeps RGB565 with its two bytes swapped (firmware lib/smolino_hal/src/canvas.cpp:
// 15-17): the color is the memory's first byte high. 5/6/5 bits widened to 8 by repeating the
// top bits.
export function toRgb(f: Frame): Buffer {
  const out = Buffer.alloc(f.w * f.h * 3);
  for (let i = 0; i < f.px.length; i++) {
    const s = f.px[i]!;
    const c = ((s & 0xff) << 8) | (s >> 8);
    const r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
    out[i * 3] = (r << 3) | (r >> 2);
    out[i * 3 + 1] = (g << 2) | (g >> 4);
    out[i * 3 + 2] = (b << 3) | (b >> 2);
  }
  return out;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// 8-bit RGB PNG, no interlace.
export function encodePng(w: number, h: number, rgb: Buffer): Buffer {
  if (rgb.length !== w * h * 3) throw new Error("rgb size");
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;   // filter: none
    rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Several frames side by side at half size (2 x 2 average), `cols` per row, a gray gap.
export function contactSheet(frames: readonly Frame[], cols: number): { w: number; h: number; rgb: Buffer } {
  if (frames.length === 0) throw new Error("no frames");
  const fw = Math.floor(frames[0]!.w / 2), fh = Math.floor(frames[0]!.h / 2), gap = 8;
  const rows = Math.ceil(frames.length / cols);
  const w = cols * fw + (cols + 1) * gap, h = rows * fh + (rows + 1) * gap;
  const out = Buffer.alloc(w * h * 3, 0x40);
  frames.forEach((f, n) => {
    const rgb = toRgb(f);
    const ox = gap + (n % cols) * (fw + gap), oy = gap + Math.floor(n / cols) * (fh + gap);
    for (let y = 0; y < fh; y++) {
      for (let x = 0; x < fw; x++) {
        for (let k = 0; k < 3; k++) {
          const at = (yy: number, xx: number): number => rgb[((2 * y + yy) * f.w + 2 * x + xx) * 3 + k]!;
          out[((oy + y) * w + ox + x) * 3 + k] = (at(0, 0) + at(0, 1) + at(1, 0) + at(1, 1) + 2) >> 2;
        }
      }
    }
  });
  return { w, h, rgb: out };
}
