// Contract SC (docs/decisions/0013): the screen check tool's pure part (tools/screen-lib.ts).
// SC-H2: @scr lines -> pixels only when everything agrees; SC-H3: the tool sends only the
// allowed test commands. Lines are made here by a small writer that follows the format in
// firmware src/smolino_apps/dev/screen_dump.h (the firmware's own encoder is tested in
// firmware test/test_screen_dump).
// Pass: an exact frame back; a CRC, count or order error gives no frame; colors as the
// canvas stores them. Forbidden: a frame from broken lines; a command outside the list allowed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, inflateSync } from "node:zlib";
import { STATES, ScrCollector, allowedCommand, contactSheet, encodePng, toRgb, type Frame } from "../tools/screen-lib.ts";

function lines(px: Uint16Array, w: number, h: number, rot = 0, chunkBytes = 288): string[] {
  const runs: number[] = [];
  for (let i = 0; i < px.length;) {
    let n = 1;
    while (i + n < px.length && n < 0xffff && px[i + n] === px[i]) n++;
    runs.push(n & 0xff, n >> 8, px[i]! & 0xff, px[i]! >> 8);
    i += n;
  }
  const out = [`@scr begin ${w} ${h} ${rot} rle16`];
  let seq = 0;
  for (let i = 0; i < runs.length; i += chunkBytes) out.push(`@scr d ${seq++} ${Buffer.from(runs.slice(i, i + chunkBytes)).toString("base64")}`);
  const crc = crc32(Buffer.from(px.buffer, px.byteOffset, px.byteLength)).toString(16).padStart(8, "0");
  out.push(`@scr end ${seq} ${px.length} ${crc}`);
  return out;
}

function frameOf(w: number, h: number): Uint16Array {
  const px = new Uint16Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = x < w / 2 ? 0 : ((x * 37 + y) & 0xffff);
  return px;
}

function collect(ls: readonly string[]): ReturnType<ScrCollector["feed"]> {
  const c = new ScrCollector();
  let last: ReturnType<ScrCollector["feed"]> = { kind: "more" };
  for (const l of ls) {
    last = c.feed(l);
    if (last.kind !== "more") return last;
  }
  return last;
}

test("SC-H2a lines -> the same frame, other board lines in between are passed over", () => {
  const px = frameOf(480, 480);
  const ls = lines(px, 480, 480, 2);
  const mixed = [ls[0]!, "[m3] state busy", ...ls.slice(1, 3), "{\"total\":1}", ...ls.slice(3)];
  const r = collect(mixed);
  assert.equal(r.kind, "frame");
  const f = (r as { frame: Frame }).frame;
  assert.deepEqual([f.w, f.h, f.rotation], [480, 480, 2]);
  assert.deepEqual(Buffer.from(f.px.buffer), Buffer.from(px.buffer));
  assert.ok(ls.every((l) => l.length + 1 < 512), "each line with its \\n is shorter than BOARD_LINE_MAX");
});

test("SC-H2b broken input gives no frame", () => {
  const px = frameOf(64, 32);
  const ls = lines(px, 64, 32, 0, 16);
  assert.ok(ls.length > 4);
  const cases: Array<[string, string[]]> = [
    ["a data line lost", [ls[0]!, ...ls.slice(2)]],
    ["two data lines swapped", [ls[0]!, ls[2]!, ls[1]!, ...ls.slice(3)]],
    ["wrong crc", [...ls.slice(0, -1), ls.at(-1)!.replace(/[0-9a-f]{8}$/, (c) => (c === "00000000" ? "00000001" : "00000000"))]],
    ["wrong line count", [...ls.slice(0, -1), ls.at(-1)!.replace(/^@scr end \d+/, "@scr end 999")]],
    ["a pixel changed", [ls[0]!, ls[1]!.replace(/d 0 (.)/, (_m, c: string) => `d 0 ${c === "A" ? "B" : "A"}`), ...ls.slice(2)]],
    ["not base64", [ls[0]!, "@scr d 0 !!!!", ...ls.slice(2)]],
    ["data before begin", ls.slice(1)],
    ["bad size", [ls[0]!.replace("64 32", "64 99999"), ...ls.slice(1)]],
  ];
  for (const [name, input] of cases) {
    const r = collect(input);
    assert.notEqual(r.kind, "frame", name);
  }
  // A cut-off dump (no end line) never becomes a frame either.
  assert.equal(collect(ls.slice(0, -1)).kind, "more");
});

test("SC-H3 only the board's test commands are allowed", () => {
  for (const ok of ["scr", "rot", "rot auto", "rot 0", "rot 3", "screen usage", "screen char", "state auto", ...STATES.map((s) => `state ${s}`)]) {
    assert.equal(allowedCommand(ok), true, ok);
  }
  for (const no of ["", "h", "s", "demo", "next", "pet", "pet use x", "snd 50", "sfx begin", "ble", "tone", "tone 77", "blip 10",
                    "imu", "hello", "rot 4", "state nope", "state busy ", " state busy", "scr\n", "screen", "{\"total\":1}"]) {
    assert.equal(allowedCommand(no), false, JSON.stringify(no));
  }
});

test("SC-H2c colors as the canvas stores them, a PNG that decodes, a contact sheet", () => {
  // Stored values have their bytes swapped (canvas.cpp): red 0xF800 is kept as 0x00F8.
  const px = Uint16Array.from([0x00f8, 0xe007, 0x1f00, 0xffff]);
  const f: Frame = { w: 2, h: 2, rotation: 0, px };
  assert.deepEqual([...toRgb(f)], [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
  const png = encodePng(2, 2, toRgb(f));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 2);
  const idatLen = png.readUInt32BE(33);
  assert.equal(png.subarray(37, 41).toString("ascii"), "IDAT");
  const raw = inflateSync(png.subarray(41, 41 + idatLen));
  assert.deepEqual([...raw], [0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255]);
  const big: Frame = { w: 480, h: 480, rotation: 0, px: new Uint16Array(480 * 480) };
  const sheet = contactSheet([big, big, big, big, big, big], 5);
  assert.deepEqual([sheet.w, sheet.h], [5 * 240 + 6 * 8, 2 * 240 + 3 * 8]);
});
