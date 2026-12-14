// Contract U2, H3-H8: what writeApp() (src/flash/flasher.ts) does with a fake loader, the
// restart pulse on a fake device, and where esptool-js may be used.
// H3 pass: a bad image is refused before the loader is made. Forbidden: a loader for a bad image.
// H4 pass: another flash size, partition table or otadata stops after reading. Forbidden: writeFlash.
// H5 pass: one file at 0x10000, keep x3, eraseAll false, MD5 check on. Forbidden: any other write.
// H6 pass: the port is let go (disconnect) after every outcome; a reset is tried after refusals.
// H7 pass: no MAC-like text in any log line. Forbidden: the loader's MAC line passed on.
// H8 pass: under daemon/src and app/src only daemon/src/flash/flasher.ts imports esptool-js;
//          no eraseFlash call and no `eraseAll: true` there.
// Contract U3 (installFirst):
// I1 pass: the factory table is taken; ours or an erased one only when recovering; anything else,
//          another flash size, no 8 MB PSRAM, secure boot, encryption, secure download or no
//          security answer stops after reading. Forbidden: writeFlash for such a board.
// I2 pass: one writeFlash with exactly app 0x10000, boot_app0 0xe000, bootloader 0x0, table 0x8000
//          in that order, keep x3, eraseAll false, MD5 check on. Forbidden: any other address or order.
// I3 pass: bad install files are refused before a loader exists.
// I4 pass: the backup reads all 16 MB (1 MB per read), checks the board's MD5, is handed over
//          before any write; a failed read or save stops with nothing written; only the file's
//          name reaches the log. Forbidden: a write after a failed backup, a path in the log.
// I5 pass: a failed install write says wrote true and still lets the port go.
// Contract R (restoreBackup, 2026-11-28); I4 also: the backup saver gets this board's id.
// R1 pass: a backup that is not 16 MB, has no bootloader at 0x0 or no table at 0x8000, or no
//          64-hex board id is refused before a loader exists.
// R2 pass: another board (other MAC), an unreadable or odd MAC, another flash size, no 8 MB PSRAM,
//          secure boot, encryption, secure download or no security answer stops after reading.
//          Forbidden: writeFlash on such a board.
// R3 pass: one writeFlash with exactly the 16 MB backup at 0x0, keep x3, eraseAll false,
//          compressed, MD5 check on; the board is restarted. Forbidden: any other file or address.
// R4 pass: a failed restore write says wrote true and still lets the port go.
// R5 pass: neither the MAC nor the board id reaches a log line, in success or refusal.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { SerialPortMock } from "serialport";
import { Transport } from "esptool-js";
import {
  PulseReset, boardPortsOf, installFirst, realLoader, restoreBackup, writeApp, type LoaderFactory, type LoaderLike,
} from "../src/flash/flasher.ts";
import { NodeWebSerialPort, type SignalPort } from "../src/flash/node-serial.ts";
import {
  BOOT_APP0_MD5, ERASED_PARTITIONS_MD5, FACTORY_PARTITIONS_MD5, boardId, checkImage, checkSecurity, logLine, md5Hex,
  type ImageExpect, type InstallExpect, type InstallFiles,
} from "../src/flash/preflight.ts";

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const md5 = (b: Uint8Array) => createHash("md5").update(b).digest("hex");
const PART_MD5 = "0123456789abcdef0123456789abcdef";
// Built at run time: a MAC-shaped literal in a source file is blocked by pre-commit B1.
const MAC = ["aa", "bb", "cc", "dd", "ee", "ff"].join(":");

function image(): Uint8Array {
  const b = new Uint8Array(4096);
  b[0] = 0xe9;
  b.set([0x32, 0x54, 0xcd, 0xab], 32);
  b.set([1, 2, 3, 4, 5, 6, 7, 8], 176);
  for (let i = 300; i < b.length; i++) b[i] = i & 0xff;
  return b;
}
function expectFor(b: Uint8Array): ImageExpect {
  return { sha256: sha256(b), elf: "0102030405060708", size: b.length, partitions: { size: 3072, md5: PART_MD5 } };
}

// The fake board's whole flash (16 MB), made once.
let flash: Uint8Array | undefined;
function flashBytes(): Uint8Array {
  if (flash === undefined) {
    flash = new Uint8Array(16 * 1024 * 1024);
    for (let i = 0; i < flash.length; i += 4096) flash[i] = (i >> 12) & 0xff;
  }
  return flash;
}

interface Fake { calls: string[]; writes: any[]; factory: LoaderFactory; made: number }
function fake(o: {
  chip?: string; stub?: boolean; size?: string; part?: string; ota?: string; mainThrows?: boolean; writeThrows?: boolean;
  psram?: number; security?: { flags: number; flashCryptCnt: number } | "throw"; readShort?: boolean; whole?: string;
  mac?: string | "throw";
} = {}): Fake {
  const f: Fake = { calls: [], writes: [], made: 0, factory: () => { throw new Error("unset"); } };
  f.factory = (_path, terminal) => {
    f.made++;
    const loader: LoaderLike = {
      IS_STUB: o.stub ?? true,
      chip: {
        CHIP_NAME: o.chip ?? "ESP32-S3",
        async getPsramCap() { f.calls.push("psram"); return o.psram ?? 1; },
        async readMac() {
          f.calls.push("mac");
          if (o.mac === "throw") throw new Error(`register read failed near ${MAC}`);
          return o.mac ?? MAC;
        },
      },
      async main() {
        f.calls.push("main");
        terminal.writeLine("Chip is ESP32-S3 (QFN56) (revision v0.2)");
        terminal.writeLine(`MAC: ${MAC}`);
        terminal.write("Writing at 0x10000... ");
        terminal.writeLine("(1%)");
        if (o.mainThrows) throw new Error(`Failed to connect ${MAC}`);
        return "ESP32-S3";
      },
      async detectFlashSize() { f.calls.push("size"); return o.size ?? "16MB"; },
      async flashMd5sum(addr, size) {
        f.calls.push(`md5 0x${addr.toString(16)} ${size}`);
        // the ROM's form (ASCII hex as hex) for otadata, the stub's for the table: both accepted
        if (addr === 0 && size === 16 * 1024 * 1024) return o.whole ?? md5(flashBytes());
        return addr === 0x8000 ? (o.part ?? PART_MD5) : Buffer.from(o.ota ?? BOOT_APP0_MD5, "latin1").toString("hex");
      },
      async getSecurityInfo() {
        f.calls.push("security");
        if (o.security === "throw") throw new Error("unsupported");
        return o.security ?? { flags: 0, flashCryptCnt: 0 };
      },
      async readFlash(addr, size, onPacket) {
        f.calls.push(`read 0x${addr.toString(16)} ${size}`);
        const part = flashBytes().subarray(addr, addr + (o.readShort ? size - 1 : size));
        onPacket?.(part, part.length, size);
        return part;
      },
      async writeFlash(w) {
        f.calls.push("write");
        f.writes.push(w);
        w.reportProgress?.(0, 10, 20);
        if (o.writeThrows) throw new Error("MD5 of file does not match data in flash!");
      },
      async after(mode, otg) { f.calls.push(`after ${mode} ${otg}`); },
      transport: { async disconnect() { f.calls.push("disconnect"); } },
    };
    return loader;
  };
  return f;
}

async function run(f: Fake, img = image(), exp = expectFor(image())) {
  const logs: string[] = [];
  const stages: string[] = [];
  const r = await writeApp({ path: "/dev/fake", image: img, expect: exp, log: (m) => logs.push(m), onProgress: (p) => stages.push(p.stage) }, f.factory);
  return { r, logs, stages };
}

test("H3 bad images are refused before a loader exists", async () => {
  const good = image();
  const cases: [string, Uint8Array, ImageExpect][] = [
    ["empty", new Uint8Array(0), expectFor(good)],
    ["too big", new Uint8Array(0x640001), expectFor(good)],
    ["size differs", good.subarray(0, 2048), expectFor(good)],
    ["not 0xE9", (() => { const b = image(); b[0] = 0; return b; })(), expectFor(good)],
    ["sha256 differs", (() => { const b = image(); b[4000] ^= 1; return b; })(), expectFor(good)],
    ["elf differs", good, { ...expectFor(good), elf: "ffffffffffffffff" }],
    ["partition md5 bad", good, { ...expectFor(good), partitions: { size: 3072, md5: "x" } }],
    ["partition size bad", good, { ...expectFor(good), partitions: { size: 0x1000, md5: PART_MD5 } }],
  ];
  for (const [name, img, exp] of cases) {
    const f = fake();
    const { r } = await run(f, img, exp);
    assert.equal(r.ok, false, name);
    assert.equal(!r.ok && r.failure, "image", name);
    assert.equal(f.made, 0, `${name}: no loader`);
  }
  assert.equal(checkImage(good, expectFor(good), sha256), null);
});

test("H4 layout checks stop before writing", async () => {
  for (const [o, layout] of [[{ size: "8MB" }, "flash-size"], [{ part: "ffffffffffffffffffffffffffffffff" }, "partitions"], [{ ota: "ffffffffffffffffffffffffffffffff" }, "otadata"]] as const) {
    const f = fake(o);
    const { r } = await run(f);
    assert.equal(!r.ok && r.failure, "layout");
    assert.equal(!r.ok && r.layout, layout);
    assert.equal(!r.ok && r.wrote, false);
    assert.ok(!f.calls.includes("write"), `${layout}: no write`);
    assert.deepEqual(f.calls.slice(-2), ["after hard_reset false", "disconnect"]);
  }
  for (const [o, failure] of [[{ chip: "ESP32-S2" }, "chip"], [{ stub: false }, "stub"], [{ mainThrows: true }, "connect"]] as const) {
    const f = fake(o);
    const { r } = await run(f);
    assert.equal(!r.ok && r.failure, failure);
    assert.ok(!f.calls.includes("write") && !f.calls.some((c) => c.startsWith("md5")), `${failure}: nothing read or written`);
    assert.equal(f.calls.at(-1), "disconnect");
  }
});

test("H5 the one write: app0 only, nothing changed in the image header, MD5 checked", async () => {
  const f = fake();
  const img = image();
  const { r, stages } = await run(f, img);
  assert.equal(r.ok, true);
  assert.deepEqual(f.calls, ["main", "size", "md5 0x8000 3072", "md5 0xe000 8192", "write", "after hard_reset false", "disconnect"]);
  assert.equal(f.writes.length, 1);
  const w = f.writes[0];
  assert.equal(w.fileArray.length, 1);
  assert.equal(w.fileArray[0].address, 0x10000);
  assert.equal(w.fileArray[0].data, img);
  assert.deepEqual([w.flashMode, w.flashFreq, w.flashSize, w.eraseAll, w.compress], ["keep", "keep", "keep", false, true]);
  assert.equal(w.calculateMD5Hash(img), md5(img));
  assert.deepEqual([...new Set(stages)], ["connect", "check", "write", "reset"]);
});

test("H6 a failed write says so and still lets the port go", async () => {
  const f = fake({ writeThrows: true });
  const { r } = await run(f);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.failure, "write");
  assert.equal(!r.ok && r.wrote, true);
  assert.deepEqual(f.calls.slice(-2), ["after hard_reset false", "disconnect"]);
});

test("H7 no MAC-like text reaches the log", async () => {
  for (const o of [{}, { mainThrows: true }]) {
    const { logs } = await run(fake(o));
    assert.ok(logs.length > 0);
    for (const l of logs) assert.ok(!/[0-9a-f]{2}(:[0-9a-f]{2}){5}/i.test(l) && !/\bMAC\b/.test(l), l);
    assert.ok(!logs.some((l) => l.includes("Writing at")), "per-block lines dropped");
  }
  assert.equal(logLine(`id ${["12", "34", "56", "78", "9a", "bc"].join("-")}`), null);
  assert.equal(logLine("Chip is ESP32-S3"), "Chip is ESP32-S3");
  assert.equal(md5Hex(Buffer.from(BOOT_APP0_MD5, "latin1").toString("hex")), BOOT_APP0_MD5);
  assert.equal(md5Hex("zz"), null);
});

test("H1 the restart pulse: IO0 high, EN held 200 ms, then released (port may vanish)", async () => {
  const MockBinding = SerialPortMock.binding;
  MockBinding.reset();
  MockBinding.createPort("/dev/fake-flash", { echo: false, record: true });
  const sets: string[] = [];
  const dev = new NodeWebSerialPort("/dev/fake-flash", { usbVendorId: 0x303a, usbProductId: 0x1001 }, (path, baudRate) => {
    const port = new SerialPortMock({ path, baudRate, autoOpen: false });
    const set = port.set.bind(port);
    (port as any).set = (o: any, cb: any) => { sets.push(`${o.dtr ? "D1" : "D0"}${o.rts ? "R1" : "R0"}`); return set(o, cb); };
    return port as unknown as SignalPort;
  });
  const t = new Transport(dev as never);
  await t.connect(115200);
  await t.setDTR(true);                     // as if left high
  sets.length = 0;
  const t0 = Date.now();
  await new PulseReset(t).reset();
  assert.deepEqual(sets, ["D0R0", "D0R1", "D0R1", "D0R0", "D0R0"]);
  assert.ok(Date.now() - t0 >= 390);
  await t.disconnect();
  // The device gone after EN went low: still resolves.
  MockBinding.createPort("/dev/fake-gone", { echo: false, record: true });
  const gone = new NodeWebSerialPort("/dev/fake-gone", { usbVendorId: 0x303a, usbProductId: 0x1001 }, (path, baudRate) => {
    const p = new SerialPortMock({ path, baudRate, autoOpen: false });
    const set = p.set.bind(p);
    (p as any).set = (o: any, cb: any) => { const r = set(o, cb); if (o.rts) setTimeout(() => p.close(), 10); return r; };
    return p as unknown as SignalPort;
  });
  const t2 = new Transport(gone as never);
  await t2.connect(115200);
  await new PulseReset(t2).reset();
  await t2.disconnect();
});

test("H1 the real ESPLoader uses the restart pulse for after(\"hard_reset\")", async () => {
  const MockBinding = SerialPortMock.binding;
  MockBinding.reset();
  MockBinding.createPort("/dev/fake-real", { echo: false, record: true });
  const sets: string[] = [];
  const loader = realLoader((path, baudRate) => {
    const port = new SerialPortMock({ path, baudRate, autoOpen: false });
    const set = port.set.bind(port);
    (port as any).set = (o: any, cb: any) => { sets.push(`${o.dtr ? "D1" : "D0"}${o.rts ? "R1" : "R0"}`); return set(o, cb); };
    return port as unknown as SignalPort;
  })("/dev/fake-real", { clean() {}, write() {}, writeLine() {} });
  await (loader.transport as unknown as Transport).connect(115200);
  sets.length = 0;
  await loader.after("hard_reset", false);
  assert.deepEqual(sets, ["D0R0", "D0R1", "D0R1", "D0R0", "D0R0"]);
  await loader.transport.disconnect();
});

// ---------------------------------------------------------------- contract U3
function installFiles(): InstallFiles {
  const bootloader = new Uint8Array(19968);
  bootloader[0] = 0xe9;
  for (let i = 16; i < bootloader.length; i++) bootloader[i] = (i * 7) & 0xff;
  const partitions = new Uint8Array(3072).fill(0xff);
  partitions.set([0xaa, 0x50, 1, 2], 0);
  return { bootloader, partitions, bootApp0: bootApp0() };
}
// PlatformIO's boot_app0.bin rebuilt byte for byte (read with xxd 2026-11-27: ota_seq 1 and
// its CRC 0x4743989a in the first sector, ota_seq 0 in the second, 0xFF elsewhere), so the
// test needs no PlatformIO package; its md5 is preflight.ts BOOT_APP0_MD5.
function bootApp0(): Uint8Array {
  const b = Buffer.alloc(8192, 0xff);
  b.writeUInt32LE(1, 0);
  b.writeUInt32LE(0x4743989a, 0x1c);
  b.writeUInt32LE(0, 0x1000);
  return new Uint8Array(b);
}
function installExpect(f: InstallFiles): InstallExpect {
  return {
    ...expectFor(image()), partitions: { size: f.partitions.length, md5: md5(f.partitions) },
    bootloader: { size: f.bootloader.length, md5: md5(f.bootloader) },
  };
}
// The factory table's md5 in the stub's form, as the fake board answers it.
const FACTORY = FACTORY_PARTITIONS_MD5;
// A home-like folder, built at run time: such a literal in a source file is blocked by pre-commit B2.
const BACKUP_DIR = ["", "Users", "someone", ".smolino", "backup"].join("/");

async function install(f: Fake, o: { files?: InstallFiles; exp?: InstallExpect; recovering?: boolean; backup?: ((b: Uint8Array, board: string) => Promise<string>) | null } = {}) {
  const files = o.files ?? installFiles();
  const logs: string[] = [];
  const stages: string[] = [];
  const r = await installFirst({
    path: "/dev/fake", image: image(), files, expect: o.exp ?? installExpect(files), recovering: o.recovering ?? false,
    backup: o.backup === undefined ? null : o.backup, log: (m) => logs.push(m), onProgress: (p) => stages.push(p.stage),
  }, f.factory);
  return { r, logs, stages };
}

test("I1 which boards are installed on", async () => {
  const ours = md5(installFiles().partitions);
  const refused: [string, Parameters<typeof fake>[0], boolean, string][] = [
    ["unknown table", { part: "ffffffffffffffffffffffffffffffff" }, false, "partitions"],
    ["unknown table, recovering", { part: "ffffffffffffffffffffffffffffffff" }, true, "partitions"],
    ["our table, not recovering", { part: ours }, false, "partitions"],
    ["erased table, not recovering", { part: ERASED_PARTITIONS_MD5 }, false, "partitions"],
    ["8MB flash", { part: FACTORY, size: "8MB" }, false, "flash-size"],
    ["no PSRAM", { part: FACTORY, psram: 0 }, false, "psram"],
    ["2MB PSRAM", { part: FACTORY, psram: 2 }, false, "psram"],
    ["secure boot", { part: FACTORY, security: { flags: 1, flashCryptCnt: 0 } }, false, "secure-boot"],
    ["encryption", { part: FACTORY, security: { flags: 0, flashCryptCnt: 1 } }, false, "encryption"],
    ["encryption, even count", { part: FACTORY, security: { flags: 0, flashCryptCnt: 3 } }, false, "encryption"],
    ["secure download", { part: FACTORY, security: { flags: 4, flashCryptCnt: 0 } }, false, "secure-download"],
    ["no security answer", { part: FACTORY, security: "throw" }, false, "unknown"],
  ];
  for (const [name, o, recovering, verdict] of refused) {
    const f = fake(o);
    const { r } = await install(f, { recovering, backup: async () => "x" });
    assert.equal(!r.ok && r.failure, "layout", name);
    assert.equal(!r.ok && r.install, verdict, name);
    assert.equal(!r.ok && r.wrote, false, name);
    assert.ok(!f.calls.includes("write") && !f.calls.some((c) => c.startsWith("read")), `${name}: nothing read whole or written`);
    assert.deepEqual(f.calls.slice(-2), ["after hard_reset false", "disconnect"], name);
  }
  for (const [name, part, recovering] of [["factory", FACTORY, false], ["factory, recovering", FACTORY, true],
    ["ours, recovering", ours, true], ["erased, recovering", ERASED_PARTITIONS_MD5, true]] as const) {
    const f = fake({ part });
    const { r } = await install(f, { recovering });
    assert.equal(r.ok, true, name);
  }
  assert.equal(checkSecurity(null), "unknown");
  assert.equal(checkSecurity({ flags: 0, flashCryptCnt: 0 }), "ok");
});

test("I2 the install's writes: four files, the table last, nothing changed, MD5 checked", async () => {
  const files = installFiles();
  const f = fake({ part: FACTORY });
  const { r, stages, logs } = await install(f, { files });
  assert.equal(r.ok, true);
  assert.deepEqual(f.calls, ["main", "security", "md5 0x8000 3072", "size", "psram", "write", "after hard_reset false", "disconnect"]);
  assert.equal(f.writes.length, 1);
  const w = f.writes[0];
  assert.deepEqual(w.fileArray.map((x: any) => x.address), [0x10000, 0xe000, 0x0, 0x8000]);
  assert.deepEqual(w.fileArray.map((x: any) => x.data), [image(), files.bootApp0, files.bootloader, files.partitions]);
  assert.deepEqual([w.flashMode, w.flashFreq, w.flashSize, w.eraseAll, w.compress], ["keep", "keep", "keep", false, true]);
  assert.equal(w.calculateMD5Hash(files.bootloader), md5(files.bootloader));
  assert.deepEqual([...new Set(stages)], ["connect", "check", "write", "reset"]);
  assert.ok(logs.some((l) => l.includes("0x0:19968") && l.includes("0x8000:3072")));
  // writeApp (U2) still writes only app0 on the same fake.
  const g = fake();
  assert.equal((await run(g)).r.ok, true);
  assert.deepEqual(g.writes[0].fileArray.map((x: any) => x.address), [0x10000]);
});

test("I3 bad install files are refused before a loader exists", async () => {
  const good = installFiles();
  const exp = installExpect(good);
  const cases: [string, InstallFiles, InstallExpect][] = [
    ["bootloader md5", { ...good, bootloader: (() => { const b = good.bootloader.slice(); b[100]! ^= 1; return b; })() }, exp],
    ["bootloader not 0xE9", (() => { const b = good.bootloader.slice(); b[0] = 0; return { ...good, bootloader: b }; })(), { ...exp, bootloader: { size: 19968, md5: md5((() => { const b = good.bootloader.slice(); b[0] = 0; return b; })()) } }],
    ["bootloader too big", { ...good, bootloader: new Uint8Array(0x8001) }, { ...exp, bootloader: { size: 0x8001, md5: exp.bootloader.md5 } }],
    ["table md5", { ...good, partitions: (() => { const b = good.partitions.slice(); b[10]! ^= 1; return b; })() }, exp],
    ["table magic", (() => { const p = good.partitions.slice(); p[0] = 0; return { ...good, partitions: p }; })(), exp],
    ["boot_app0", { ...good, bootApp0: new Uint8Array(8192) }, exp],
  ];
  for (const [name, files, e] of cases) {
    const f = fake({ part: FACTORY });
    const { r } = await install(f, { files, exp: e });
    assert.equal(!r.ok && r.failure, "image", name);
    assert.equal(f.made, 0, `${name}: no loader`);
  }
  // A bad app image too.
  const f = fake({ part: FACTORY });
  const { r } = await install(f, { exp: { ...exp, elf: "ffffffffffffffff" } });
  assert.equal(!r.ok && r.failure, "image");
  assert.equal(f.made, 0);
});

test("I4 the backup: all 16 MB checked against the board, saved before any write", async () => {
  let saved: Uint8Array | undefined;
  let savedBoard: string | undefined;
  const f = fake({ part: FACTORY });
  const { r, stages, logs } = await install(f, { backup: async (b, board) => { saved = b; savedBoard = board; f.calls.push("saved"); return `${BACKUP_DIR}/factory-test.bin`; } });
  assert.equal(r.ok, true);
  // Contract R: the saver gets this board's id (a hash of its MAC), never the MAC; neither is logged.
  assert.equal(savedBoard, boardId(MAC, sha256));
  assert.match(savedBoard!, /^[0-9a-f]{64}$/);
  assert.ok(!logs.some((l) => l.includes(savedBoard!) || l.includes(MAC)), "no board id or MAC in the log");
  assert.equal(r.ok && r.backup, "factory-test.bin");
  assert.ok(!logs.some((l) => l.includes("/Users/")), "only the name is logged");
  assert.equal(saved?.length, 16 * 1024 * 1024);
  assert.equal(md5(saved!), md5(flashBytes()));
  const reads = f.calls.filter((c) => c.startsWith("read"));
  assert.equal(reads.length, 16);
  assert.equal(reads[0], "read 0x0 1048576");
  assert.equal(reads[15], "read 0xf00000 1048576");
  assert.ok(f.calls.indexOf("saved") < f.calls.indexOf("write"));
  assert.ok(f.calls.includes("md5 0x0 16777216"));
  assert.deepEqual([...new Set(stages)], ["connect", "check", "backup", "write", "reset"]);
  assert.ok(logs.some((l) => l.includes("backup saved: factory-test.bin")));
  for (const [name, o, backup] of [
    ["short read", { part: FACTORY, readShort: true }, async () => "x"],
    ["md5 differs", { part: FACTORY, whole: "00000000000000000000000000000000" }, async () => "x"],
    ["save fails", { part: FACTORY }, async () => { throw Object.assign(new Error(`ENOSPC: no space, open '${BACKUP_DIR}/x.bin'`), { code: "ENOSPC" }); }],
    ["MAC unreadable", { part: FACTORY, mac: "throw" }, async () => "x"],
    ["MAC not understood", { part: FACTORY, mac: "not a mac" }, async () => "x"],
  ] as const) {
    const g = fake(o);
    const { r: rr, logs: ll } = await install(g, { backup });
    assert.ok(!ll.some((l) => l.includes("/Users/")), `${name}: no path in the log`);
    assert.equal(!rr.ok && rr.failure, "backup", name);
    assert.equal(!rr.ok && rr.wrote, false, name);
    assert.ok(!g.calls.includes("write"), `${name}: nothing written`);
    assert.deepEqual(g.calls.slice(-2), ["after hard_reset false", "disconnect"], name);
  }
});

test("I5 a failed install write says it wrote and lets the port go", async () => {
  const f = fake({ part: FACTORY, writeThrows: true });
  const { r } = await install(f);
  assert.equal(!r.ok && r.failure, "write");
  assert.equal(!r.ok && r.wrote, true);
  assert.deepEqual(f.calls.slice(-2), ["after hard_reset false", "disconnect"]);
});

// ---------------------------------------------------------------- contract R
const BOARD = boardId(MAC, sha256)!;
const OTHER_MAC = ["aa", "bb", "cc", "dd", "ee", "00"].join(":");
let backupImage: Uint8Array | undefined;
function wholeBackup(): Uint8Array {
  if (backupImage === undefined) {
    backupImage = flashBytes().slice();
    backupImage[0] = 0xe9;
    backupImage.set([0xaa, 0x50], 0x8000);
  }
  return backupImage;
}
async function restore(f: Fake, o: { image?: Uint8Array; board?: string } = {}) {
  const logs: string[] = [];
  const stages: string[] = [];
  const r = await restoreBackup({
    path: "/dev/fake", image: o.image ?? wholeBackup(), board: o.board ?? BOARD,
    log: (m) => logs.push(m), onProgress: (p) => stages.push(p.stage),
  }, f.factory);
  return { r, logs, stages };
}

test("R1 bad backups are refused before a loader exists", async () => {
  const changed = (at: number, v: number): Uint8Array => { const b = wholeBackup().slice(); b[at] = v; return b; };
  const cases: [string, Uint8Array, string][] = [
    ["15 MB", wholeBackup().subarray(0, 15 * 1024 * 1024), BOARD],
    ["no bootloader", changed(0, 0xff), BOARD],
    ["no table", changed(0x8000, 0xff), BOARD],
    ["board id not hex", wholeBackup(), "x".repeat(64)],
    ["board id short", wholeBackup(), BOARD.slice(1)],
  ];
  for (const [name, image, board] of cases) {
    const f = fake();
    const { r } = await restore(f, { image, board });
    assert.equal(!r.ok && r.failure, "image", name);
    assert.equal(!r.ok && r.wrote, false, name);
    assert.equal(f.made, 0, `${name}: no loader`);
  }
});

test("R2 which boards a backup is restored on", async () => {
  const refused: [string, Parameters<typeof fake>[0], string, string][] = [
    ["another board", { mac: OTHER_MAC }, "layout", "board"],
    ["odd MAC", { mac: "not a mac" }, "layout", "board"],
    ["8MB flash", { size: "8MB" }, "layout", "flash-size"],
    ["no PSRAM", { psram: 0 }, "layout", "psram"],
    ["secure boot", { security: { flags: 1, flashCryptCnt: 0 } }, "layout", "secure-boot"],
    ["encryption", { security: { flags: 0, flashCryptCnt: 2 } }, "layout", "encryption"],
    ["secure download", { security: { flags: 4, flashCryptCnt: 0 } }, "layout", "secure-download"],
    ["no security answer", { security: "throw" }, "layout", "unknown"],
    ["MAC unreadable", { mac: "throw" }, "connect", ""],
  ];
  for (const [name, o, failure, verdict] of refused) {
    const f = fake(o);
    const { r } = await restore(f);
    assert.equal(!r.ok && r.failure, failure, name);
    if (verdict !== "") assert.equal(!r.ok && r.restore, verdict, name);
    assert.equal(!r.ok && r.wrote, false, name);
    assert.ok(!f.calls.includes("write"), `${name}: nothing written`);
    assert.deepEqual(f.calls.slice(-2), ["after hard_reset false", "disconnect"], name);
  }
  // Any partition table is fine: what the board holds now is replaced (no table is read at all).
  const f = fake({ part: "ffffffffffffffffffffffffffffffff" });
  assert.equal((await restore(f)).r.ok, true);
  assert.ok(!f.calls.some((c) => c.startsWith("md5 0x8000")));
});

test("R3 the restore's one write: the whole backup at 0x0, nothing changed, MD5 checked", async () => {
  const f = fake();
  const { r, stages } = await restore(f);
  assert.equal(r.ok, true);
  assert.deepEqual(f.calls, ["main", "security", "size", "psram", "mac", "write", "after hard_reset false", "disconnect"]);
  assert.equal(f.writes.length, 1);
  const w = f.writes[0];
  assert.deepEqual(w.fileArray.map((x: any) => x.address), [0x0]);
  assert.equal(w.fileArray[0].data, wholeBackup());
  assert.equal(w.fileArray[0].data.length, 16 * 1024 * 1024);
  assert.deepEqual([w.flashMode, w.flashFreq, w.flashSize, w.eraseAll, w.compress], ["keep", "keep", "keep", false, true]);
  assert.equal(w.calculateMD5Hash(wholeBackup()), md5(wholeBackup()));
  assert.deepEqual([...new Set(stages)], ["connect", "check", "write", "reset"]);
});

test("R4 a failed restore write says it wrote and lets the port go", async () => {
  const f = fake({ writeThrows: true });
  const { r } = await restore(f);
  assert.equal(!r.ok && r.failure, "write");
  assert.equal(!r.ok && r.wrote, true);
  assert.deepEqual(f.calls.slice(-2), ["after hard_reset false", "disconnect"]);
});

test("R5 neither the MAC nor the board id is logged", async () => {
  const lines: string[] = [];
  for (const o of [{}, { mac: OTHER_MAC }, { mac: "throw" as const }, { writeThrows: true }]) {
    lines.push(...(await restore(fake(o))).logs);
  }
  assert.ok(lines.length > 0);
  for (const l of lines) {
    assert.ok(!l.includes(BOARD) && !l.includes(MAC) && !l.includes(OTHER_MAC) && logLine(l) !== null, l);
  }
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : /\.(ts|tsx|mjs|cjs|js)$/.test(n) ? [p] : [];
  });
}

test("H8 esptool-js only in flasher.ts; no erase anywhere in our sources", () => {
  const root = join(import.meta.dirname, "..", "..");
  const files = [...sources(join(root, "daemon", "src")), ...sources(join(root, "app", "src")), ...sources(join(root, "app", "tools"))];
  assert.ok(files.length > 20);
  const users = files.filter((f) => /from\s+["']esptool-js|import\(\s*["']esptool-js|require\(\s*["']esptool-js/.test(readFileSync(f, "utf8")));
  assert.deepEqual(users.map((f) => relative(root, f)), [join("daemon", "src", "flash", "flasher.ts")]);
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    assert.ok(!/\beraseFlash\s*\(|\beraseRegion\s*\(|eraseAll\s*:\s*true/.test(text), relative(root, f));
  }
});

test("boardPortsOf: every device with the board's ids, as call-out paths (a write needs exactly one)", () => {
  assert.deepEqual(boardPortsOf([
    { path: "/dev/tty.usbmodem101", vendorId: "303A", productId: "1001" },
    { path: "/dev/tty.Bluetooth", vendorId: undefined, productId: undefined },
    { path: "/dev/tty.usbmodem201", vendorId: "303a", productId: "1001" },
    { path: "/dev/tty.usbserial1", vendorId: "10c4", productId: "ea60" },
  ]), ["/dev/cu.usbmodem101", "/dev/cu.usbmodem201"]);
  assert.deepEqual(boardPortsOf([]), []);
});
