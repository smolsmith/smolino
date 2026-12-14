// Contract U2: the app's firmware write (src/main/updater.ts) with fake daemon, dialog and flasher.
// W1 pass: in order - image check, the user's yes, one board port, release, write, attach,
//          the board's answer; the event list ends with done. Forbidden: release before the yes.
// W2 pass: each refusal before the release leaves the port alone (no release, no write).
// W3 pass: a failed write and a thrown error still attach the board; "wrote" is passed on.
// W4 pass (H10): a self-check run never writes, whatever is pressed. Forbidden: a release.
// W5 pass: blocks: no image, another device (no smolino hello), a pet transfer, a write under way.
// W6 pass: after the write, the board's answer decides same / different / unknown.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { FlashResult, InstallRequest, RestoreRequest, WriteAppRequest } from "../../daemon/src/flash/flasher.ts";
import type { FirmwareEvent } from "../src/shared/api.ts";
import type { BoardHelloLike } from "../src/shared/fw-compare.ts";
import { createUpdater, type BoardPort, type InstallConfirmInfo, type LinkView, type WriteDeps } from "../src/main/updater.ts";

const dir = mkdtempSync(join(tmpdir(), "smolino-u2-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const ELF = "0102030405060708";
function image(): Buffer {
  const b = Buffer.alloc(4096);
  b[0] = 0xe9;
  b.writeUInt32LE(0xabcd5432, 32);
  Buffer.from(ELF, "hex").copy(b, 176);
  for (let i = 300; i < b.length; i++) b[i] = i & 0xff;
  return b;
}
function files(name: string, img: Buffer = image(), size = img.length): { manifest: string; bin: string } {
  const manifest = join(dir, `${name}.json`), bin = join(dir, `${name}.bin`);
  writeFileSync(bin, img);
  writeFileSync(manifest, JSON.stringify({
    schema: 3, env: "amoled216-m3", tag: "u2", numbers: { protocol: 2, pet: 1, pack: 2, snd: 1, sfx: 1, use: 1 },
    elf: ELF, size, sha256: createHash("sha256").update(image()).digest("hex"),
    commit: "", dirty: true, built: "2026-11-27T10:00:00.000Z", partitions: { size: 3072, md5: "0123456789abcdef0123456789abcdef" },
    install: { bootloader: { size: 19968, md5: "fedcba9876543210fedcba9876543210" } },
  }));
  return { manifest, bin };
}
const hello = (o: Partial<BoardHelloLike> = {}): BoardHelloLike => ({
  status: "ok", protocol: 2, firmware: "u1", petProtocol: 1, packVersion: 2, sound: 1, sfx: 1, use: 1, elf: "ffffffffffffffff", ...o,
});

interface World {
  calls: string[]; deps: WriteDeps; link: LinkView; board: BoardHelloLike | null; reqs: WriteAppRequest[];
  installs: InstallRequest[]; installInfo: InstallConfirmInfo[];
  saves: { board: string; recovering: boolean }[]; restores: RestoreRequest[];
}
const BOARD = "cd".repeat(32);                                     // the fake board's id
const LISTED = { name: "board-backup-20261128-091659.bin", made: "2026-11-28T00:16:59.000Z", recovering: false };
const BACKUP = new Uint8Array(16 * 1024 * 1024);
const SAVED = "/home/x/.smolino/backup/board-backup-test.bin";   // what the fake saveBackup hands back
function world(o: { checkMode?: boolean; confirm?: boolean; backup?: boolean; port?: BoardPort; release?: "released" | "transferring" | "none";
  result?: FlashResult | "throw"; after?: BoardHelloLike | null; backupProblem?: "name" | "not-listed" | "unreadable" | "changed" } = {}): World {
  const w: World = {
    calls: [], link: { daemon: "running", board: "open", transferring: false }, board: hello(), reqs: [], installs: [], installInfo: [],
    saves: [], restores: [],
    deps: null as never,
  };
  w.deps = {
    checkMode: o.checkMode ?? false,
    link: () => w.link,
    hello: () => w.board,
    releaseBoard: async () => { w.calls.push("release"); w.board = { ...hello(), status: "unknown", elf: null }; return o.release ?? "released"; },
    attachBoard: () => { w.calls.push("attach"); w.board = o.after === undefined ? hello({ elf: ELF }) : o.after; },
    boardPort: async () => { w.calls.push("port"); return o.port ?? { path: "/dev/cu.fake" }; },
    confirm: async () => { w.calls.push("confirm"); return o.confirm ?? true; },
    writeApp: async (req) => {
      w.calls.push("writeApp");
      w.reqs.push(req);
      req.onProgress?.({ stage: "connect" });
      req.onProgress?.({ stage: "write", written: 0, total: 10 });
      req.onProgress?.({ stage: "write", written: 10, total: 10 });
      if (o.result === "throw") throw new Error("boom");
      return o.result ?? { ok: true, ms: 1234 };
    },
    confirmInstall: async (info) => { w.calls.push("confirmInstall"); w.installInfo.push(info); return { ok: o.confirm ?? true, backup: o.backup ?? false }; },
    installFirst: async (req) => {
      w.calls.push("installFirst");
      w.installs.push(req);
      req.onProgress?.({ stage: "connect" });
      if (req.backup !== null) {
        req.onProgress?.({ stage: "backup", written: 0, total: 16 });
        w.calls.push(`backup ${await req.backup(new Uint8Array(16), BOARD)}`);
      }
      req.onProgress?.({ stage: "write", written: 5, total: 10 });
      if (o.result === "throw") throw new Error("boom");
      return o.result ?? { ok: true, ms: 4321 };
    },
    saveBackup: async (b, meta) => { w.calls.push(`save ${b.length}`); w.saves.push(meta); return SAVED; },
    listBackups: () => [LISTED],
    readBackup: (name) => {
      w.calls.push(`read ${name}`);
      return o.backupProblem !== undefined ? { problem: o.backupProblem } : { bytes: BACKUP, board: BOARD, recovering: false };
    },
    confirmRestore: async () => { w.calls.push("confirmRestore"); return o.confirm ?? true; },
    restoreBackup: async (req) => {
      w.calls.push("restoreBackup");
      w.restores.push(req);
      req.onProgress?.({ stage: "connect" });
      req.onProgress?.({ stage: "write", written: 8, total: 16 });
      if (o.result === "throw") throw new Error("boom");
      return o.result ?? { ok: true, ms: 95_000 };
    },
    log: () => {},
    changed: () => { w.calls.push("changed"); },
    helloWaitMs: 200, pollMs: 10,
  };
  return w;
}
async function write(w: World, f = files("ok")) {
  const u = createUpdater(f.manifest, f.bin, w.deps);
  const events: FirmwareEvent[] = [];
  const last = await u.write((e) => events.push(e));
  return { u, events, last };
}

test("W1 the order: yes before release, attach after the write, then the board's answer", async () => {
  const w = world();
  const { last, events } = await write(w);
  assert.deepEqual(last, { fw: "done", ms: 1234, build: "same" });
  assert.deepEqual(w.calls.filter((c) => c !== "changed"), ["confirm", "port", "release", "writeApp", "attach"]);
  assert.deepEqual(events.map((e) => e.fw === "stage" ? e.stage : e.fw), ["release", "connect", "write", "progress", "progress", "reconnect", "done"]);
  const req = w.reqs[0]!;
  assert.equal(req.path, "/dev/cu.fake");
  assert.deepEqual(Buffer.from(req.image), image());
  assert.deepEqual(req.expect.partitions, { size: 3072, md5: "0123456789abcdef0123456789abcdef" });
});

test("W2 refusals before the release leave the port alone", async () => {
  const bad = image(); bad[4000]! ^= 1;
  const cases: [string, World, ReturnType<typeof files>, string][] = [
    ["image differs", world(), files("bad", bad), "image"],
    ["image shorter", world(), files("short", image().subarray(0, 2048), 4096), "blocked"],
    ["no", world({ confirm: false }), files("ok"), "cancelled"],
    ["no port", world({ port: { problem: "none" } }), files("ok"), "no-board"],
    ["two ports", world({ port: { problem: "many" } }), files("ok"), "many-boards"],
  ];
  for (const [name, w, f, failure] of cases) {
    const { last } = await write(w, f);
    assert.deepEqual(last, { fw: "error", failure, wrote: false }, name);
    assert.ok(!w.calls.includes("release") && !w.calls.includes("writeApp") && !w.calls.includes("attach"), name);
  }
  // A transfer that starts between the check and the release: refused by the daemon, attached again.
  const w = world({ release: "transferring" });
  const { last } = await write(w);
  assert.deepEqual(last, { fw: "error", failure: "busy", wrote: false });
  assert.deepEqual(w.calls.filter((c) => c !== "changed"), ["confirm", "port", "release", "attach"]);
});

test("W3 a failed or thrown write still attaches and passes on whether it wrote", async () => {
  for (const [result, failure, wrote] of [
    [{ ok: false, failure: "layout", wrote: false, detail: "x" }, "layout", false],
    [{ ok: false, failure: "write", wrote: true, detail: "x" }, "write", true],
    ["throw", "write", true],
  ] as const) {
    const w = world({ result: result as FlashResult | "throw" });
    const { last, u } = await write(w);
    assert.deepEqual(last, { fw: "error", failure, wrote });
    assert.equal(w.calls.filter((c) => c === "attach").length, 1);
    assert.equal(u.flashing, false);
  }
});

test("W4 (H10) a self-check run never writes", async () => {
  const w = world({ checkMode: true });
  const f = files("ok");
  const u = createUpdater(f.manifest, f.bin, w.deps);
  assert.equal((await u.check(hello())).block, "check-mode");
  assert.deepEqual(await u.write(() => {}), { fw: "error", failure: "blocked", wrote: false });
  assert.deepEqual(w.calls, []);
});

test("W5 blocks, and a second write while one runs", async () => {
  const f = files("ok");
  const w = world();
  const u = createUpdater(f.manifest, f.bin, w.deps);
  assert.deepEqual(await u.check(hello()), {
    canWrite: true, block: null, canInstall: false, installBlock: "no-image", verdict: { kind: "different", boardHasId: true },
    bundled: { tag: "u2", elf: ELF, commit: "", dirty: true, built: "2026-11-27T10:00:00.000Z" }, board: { tag: "u1", elf: "ffffffffffffffff" },
  });
  assert.equal((await u.check(hello({ status: "no-answer" }))).block, "not-smolino");
  assert.equal((await u.check(null)).block, "not-smolino");
  w.link = { daemon: "running", board: "open", transferring: true };
  assert.equal((await u.check(hello())).block, "transferring");
  w.link = { daemon: "running", board: "released", transferring: false };
  assert.equal((await u.check(hello())).block, "no-board");
  w.link = { daemon: "other-daemon", board: "none", transferring: false };
  assert.equal((await u.check(hello())).block, "no-daemon");
  assert.equal((await createUpdater(f.manifest, join(dir, "missing.bin"), w.deps).check(hello())).block, "no-image");
  assert.equal((await createUpdater(join(dir, "missing.json"), f.bin, w.deps).check(hello())).block, "no-manifest");
  // Not a smolino board at the moment of the write: refused before the dialog.
  w.link = { daemon: "running", board: "open", transferring: false };
  w.board = hello({ status: "no-answer" });
  assert.deepEqual(await u.write(() => {}), { fw: "error", failure: "blocked", wrote: false });
  assert.deepEqual(w.calls.filter((c) => c !== "changed"), []);
  // One write at a time.
  w.board = hello();
  let open!: () => void;
  w.deps.confirm = () => new Promise<boolean>((r) => { open = () => r(false); });
  const first = u.write(() => {});
  assert.equal((await u.check(hello())).block, "flashing");
  assert.deepEqual(await u.write(() => {}), { fw: "error", failure: "blocked", wrote: false });
  await new Promise((r) => setTimeout(r, 10));
  open();
  assert.deepEqual(await first, { fw: "error", failure: "cancelled", wrote: false });
  await u.idle();
  assert.equal((await u.check(hello())).block, null);
});

test("W6 the answer after the restart", async () => {
  assert.deepEqual((await write(world({ after: hello({ elf: "ffffffffffffffff" }) }))).last, { fw: "done", ms: 1234, build: "different" });
  assert.deepEqual((await write(world({ after: hello({ status: "asking", elf: null }) }))).last, { fw: "done", ms: 1234, build: "unknown" });
});

test("W7 quitting: no new write, a running one is waited for", async () => {
  const f = files("ok");
  const w = world();
  const u = createUpdater(f.manifest, f.bin, w.deps);
  let answer!: (v: boolean) => void;
  w.deps.confirm = () => new Promise<boolean>((r) => { answer = r; });
  const first = u.write(() => {});
  await new Promise((r) => setTimeout(r, 10));
  u.close();                                   // the user quits while the dialog is open
  assert.equal((await u.check(hello())).block, "closing");
  assert.deepEqual(await u.write(() => {}), { fw: "error", failure: "blocked", wrote: false });
  let idle = false;
  const waited = u.idle().then(() => { idle = true; });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(idle, false, "the quit waits for the dialog and the write");
  answer(true);
  assert.equal((await first).fw, "error");     // refused after the dialog: the app is closing
  assert.ok(!w.calls.includes("release") && !w.calls.includes("writeApp"));
  await waited;
});

test("W8 recovery: after a failed write a silent board may be written again, until a write succeeds", async () => {
  const f = files("ok");
  const silent = hello({ status: "no-answer", protocol: null, firmware: null, elf: null });
  // A refusal after reading only (nothing written) does not open the way.
  const w0 = world({ result: { ok: false, failure: "layout", wrote: false, detail: "x" }, after: silent });
  const u0 = createUpdater(f.manifest, f.bin, w0.deps);
  await u0.write(() => {});
  assert.equal((await u0.check(silent)).block, "not-smolino");
  // A failed write does.
  const w = world({ result: { ok: false, failure: "write", wrote: true, detail: "x" }, after: silent });
  const u = createUpdater(f.manifest, f.bin, w.deps);
  assert.deepEqual(await u.write(() => {}), { fw: "error", failure: "write", wrote: true });
  assert.equal((await u.check(silent)).block, null);
  let told: boolean | undefined;
  w.deps.confirm = async (c) => { told = c.recovering; return true; };
  w.deps.writeApp = async () => ({ ok: true, ms: 5 });
  w.deps.attachBoard = () => { w.board = hello({ elf: ELF }); };
  assert.deepEqual(await u.write(() => {}), { fw: "done", ms: 5, build: "same" });
  assert.equal(told, true);
  assert.equal((await u.check(silent)).block, "not-smolino", "after a good write the rule is back");
});

test("W9 an error before the write stage counts as not written and opens no recovery", async () => {
  const f = files("ok");
  const silent = hello({ status: "no-answer", protocol: null, firmware: null, elf: null });
  const w = world({ after: silent });
  w.deps.writeApp = async (req) => { req.onProgress?.({ stage: "connect" }); throw new Error("no loader"); };
  const u = createUpdater(f.manifest, f.bin, w.deps);
  assert.deepEqual(await u.write(() => {}), { fw: "error", failure: "connect", wrote: false });
  assert.equal((await u.check(silent)).block, "not-smolino");
  // A listener that throws does not stop the write.
  const w2 = world();
  const u2 = createUpdater(f.manifest, f.bin, w2.deps);
  assert.deepEqual(await u2.write(() => { throw new Error("page gone"); }), { fw: "done", ms: 1234, build: "same" });
});

test("W10 recovery is for the port of the failed write only", async () => {
  const f = files("ok");
  const silent = hello({ status: "no-answer", protocol: null, firmware: null, elf: null });
  const w = world({ result: { ok: false, failure: "write", wrote: true, detail: "x" }, after: silent });
  const u = createUpdater(f.manifest, f.bin, w.deps);
  await u.write(() => {});
  w.deps.boardPort = async () => ({ path: "/dev/cu.other" });
  const calls = w.calls.length;
  assert.deepEqual(await u.write(() => {}), { fw: "error", failure: "blocked", wrote: false });
  assert.ok(!w.calls.slice(calls).includes("release"), "another device: not written");
});

// ---------------------------------------------------------------- contract U3: install()
// A1 pass: confirmInstall, one board port, release, installFirst, attach, then the board's answer.
//          Forbidden: release before the yes.
// A2 pass: blocks - a board that answers as smolino, an answer not known yet, a missing install
//          file, a self-check run (never installs).
// A3 pass: refusals before the release leave the port alone (cancel, a file unlike the manifest, two ports).
// A4 pass: a refusal after reading passes on why (install), marked as an install.
// A5 pass: recovery: after an install that failed writing, the same port path is "recovering";
//          another path is not; a good install ends it.
// A6 pass: the backup choice: ticked -> the flasher gets a saver that hands back the file's name,
//          and done carries the full path; unticked -> no saver.
// A8 pass: once the backup was saved, a failure after it (write, reset, a thrown install) carries
//          the full path too. Forbidden: a result after a saved backup without its path.
// A9 pass: no backup ticked, or saving it failed -> no path on the result. Forbidden: a path for
//          a file that was not saved.
// A10 pass: an install's done is marked "install"; an update's done has neither mark nor path
//          (W1, W6 check its exact shape).
const md5 = (b: Uint8Array): string => createHash("md5").update(b).digest("hex");
function bootApp0(): Buffer {
  const b = Buffer.alloc(8192, 0xff);
  b.writeUInt32LE(1, 0);
  b.writeUInt32LE(0x4743989a, 0x1c);
  b.writeUInt32LE(0, 0x1000);
  return b;
}
let sets = 0;
// The four files and their manifest in a folder of their own (the extra files sit next to the image).
function installSet(o: { bootloaderMd5?: string; missing?: string } = {}): { manifest: string; bin: string; bootloader: Buffer; partitions: Buffer } {
  const d = join(dir, `install-${sets++}`);
  mkdirSync(d);
  const bootloader = Buffer.alloc(19968, 0x11); bootloader[0] = 0xe9;
  const partitions = Buffer.alloc(3072, 0xff); partitions.set([0xaa, 0x50, 1, 2]);
  const bin = join(d, "firmware.bin"), manifest = join(d, "manifest.json");
  writeFileSync(bin, image());
  if (o.missing !== "bootloader.bin") writeFileSync(join(d, "bootloader.bin"), bootloader);
  if (o.missing !== "partitions.bin") writeFileSync(join(d, "partitions.bin"), partitions);
  if (o.missing !== "boot_app0.bin") writeFileSync(join(d, "boot_app0.bin"), bootApp0());
  writeFileSync(manifest, JSON.stringify({
    schema: 3, env: "amoled216-m3", tag: "u3", numbers: { protocol: 2, pet: 1, pack: 2, snd: 1, sfx: 1, use: 1 },
    elf: ELF, size: image().length, sha256: createHash("sha256").update(image()).digest("hex"),
    commit: "", dirty: true, built: "2026-11-27T10:00:00.000Z", partitions: { size: 3072, md5: md5(partitions) },
    install: { bootloader: { size: bootloader.length, md5: o.bootloaderMd5 ?? md5(bootloader) } },
  }));
  return { manifest, bin, bootloader, partitions };
}
const silent = (): BoardHelloLike => hello({ status: "no-answer", protocol: null, firmware: null, elf: null });
function factoryWorld(o: Parameters<typeof world>[0] = {}): World {
  const w = world(o);
  w.board = silent();
  return w;
}

test("A1 install: the order, the files handed over, the board's answer", async () => {
  const s = installSet();
  const w = factoryWorld();
  const u = createUpdater(s.manifest, s.bin, w.deps);
  assert.deepEqual(await u.check(silent()), {
    canWrite: false, block: "not-smolino", canInstall: true, installBlock: null, verdict: { kind: "no-answer" },
    bundled: { tag: "u3", elf: ELF, commit: "", dirty: true, built: "2026-11-27T10:00:00.000Z" }, board: { tag: null, elf: null },
  });
  const events: FirmwareEvent[] = [];
  const last = await u.install((e) => events.push(e));
  assert.deepEqual(last, { fw: "done", ms: 4321, build: "same", mode: "install" });
  assert.deepEqual(w.calls.filter((c) => c !== "changed"), ["confirmInstall", "port", "release", "installFirst", "attach"]);
  assert.deepEqual(events.map((e) => e.fw === "stage" ? e.stage : e.fw), ["release", "connect", "write", "progress", "reconnect", "done"]);
  const req = w.installs[0]!;
  assert.equal(req.path, "/dev/cu.fake");
  assert.equal(req.recovering, false);
  assert.equal(req.backup, null);
  assert.deepEqual(Buffer.from(req.image), image());
  assert.deepEqual(Buffer.from(req.files.bootloader), s.bootloader);
  assert.deepEqual(Buffer.from(req.files.partitions), s.partitions);
  assert.deepEqual(Buffer.from(req.files.bootApp0), bootApp0());
  assert.deepEqual(req.expect.bootloader, { size: 19968, md5: md5(s.bootloader) });
  assert.deepEqual(w.installInfo, [{ bundled: { tag: "u3" }, recovering: false }]);
});

test("A2 install blocks", async () => {
  const s = installSet();
  const w = factoryWorld();
  const u = createUpdater(s.manifest, s.bin, w.deps);
  assert.equal((await u.check(hello())).installBlock, "is-smolino");
  assert.equal((await u.check(hello({ status: "board-older" }))).installBlock, "is-smolino");
  assert.equal((await u.check(hello({ status: "asking", elf: null }))).installBlock, "asking");
  assert.equal((await u.check(null)).installBlock, "asking");
  w.link = { daemon: "running", board: "open", transferring: true };
  assert.equal((await u.check(silent())).installBlock, "transferring");
  w.link = { daemon: "running", board: "open", transferring: false };
  for (const missing of ["bootloader.bin", "partitions.bin", "boot_app0.bin"]) {
    const m = installSet({ missing });
    assert.equal((await createUpdater(m.manifest, m.bin, w.deps).check(silent())).installBlock, "no-image", missing);
  }
  // A smolino board at the moment of the install: refused before the dialog.
  w.board = hello();
  assert.deepEqual(await u.install(() => {}), { fw: "error", failure: "blocked", wrote: false, mode: "install" });
  assert.deepEqual(w.calls.filter((c) => c !== "changed"), []);
  // A self-check run never installs.
  const c = factoryWorld({ checkMode: true });
  const uc = createUpdater(s.manifest, s.bin, c.deps);
  assert.equal((await uc.check(silent())).installBlock, "check-mode");
  assert.deepEqual(await uc.install(() => {}), { fw: "error", failure: "blocked", wrote: false, mode: "install" });
  assert.deepEqual(c.calls, []);
});

test("A3 install refusals before the release leave the port alone", async () => {
  const cases: [string, World, ReturnType<typeof installSet>, string][] = [
    ["no", factoryWorld({ confirm: false }), installSet(), "cancelled"],
    ["bootloader unlike the manifest", factoryWorld(), installSet({ bootloaderMd5: "0".repeat(32) }), "image"],
    ["two ports", factoryWorld({ port: { problem: "many" } }), installSet(), "many-boards"],
    ["no port", factoryWorld({ port: { problem: "none" } }), installSet(), "no-board"],
  ];
  for (const [name, w, s, failure] of cases) {
    const last = await createUpdater(s.manifest, s.bin, w.deps).install(() => {});
    assert.deepEqual(last, { fw: "error", failure, wrote: false, mode: "install" }, name);
    assert.ok(!w.calls.includes("release") && !w.calls.includes("installFirst") && !w.calls.includes("attach"), name);
  }
});

test("A4 a refusal after reading says why", async () => {
  const s = installSet();
  const w = factoryWorld({ result: { ok: false, failure: "layout", wrote: false, detail: "x", install: "partitions" } });
  const last = await createUpdater(s.manifest, s.bin, w.deps).install(() => {});
  assert.deepEqual(last, { fw: "error", failure: "layout", wrote: false, mode: "install", install: "partitions" });
  assert.equal(w.calls.filter((c) => c === "attach").length, 1);
});

test("A5 install recovery: same port only, until an install succeeds", async () => {
  const s = installSet();
  const w = factoryWorld({ result: { ok: false, failure: "write", wrote: true, detail: "x" }, after: silent() });
  const u = createUpdater(s.manifest, s.bin, w.deps);
  assert.deepEqual(await u.install(() => {}), { fw: "error", failure: "write", wrote: true, mode: "install" });
  // A refusal after reading (nothing written) does not change it either way.
  w.deps.installFirst = async (req) => { w.installs.push(req); return { ok: false, failure: "layout", wrote: false, detail: "x", install: "partitions" }; };
  w.deps.boardPort = async () => ({ path: "/dev/cu.other" });
  await u.install(() => {});
  assert.equal(w.installs.at(-1)!.recovering, false, "another port");
  w.deps.boardPort = async () => ({ path: "/dev/cu.fake" });
  await u.install(() => {});
  assert.equal(w.installs.at(-1)!.recovering, true, "the same port");
  assert.equal(w.installInfo.at(-1)!.recovering, true, "the dialog says so");
  w.deps.installFirst = async (req) => { w.installs.push(req); return { ok: true, ms: 9 }; };
  w.deps.attachBoard = () => { w.board = hello({ elf: ELF }); };
  assert.deepEqual(await u.install(() => {}), { fw: "done", ms: 9, build: "same", mode: "install" });
  w.board = silent();
  w.deps.installFirst = async (req) => { w.installs.push(req); return { ok: false, failure: "layout", wrote: false, detail: "x" }; };
  await u.install(() => {});
  assert.equal(w.installs.at(-1)!.recovering, false, "after a good install the rule is back");
});

test("A6 the backup choice", async () => {
  const s = installSet();
  const w = factoryWorld({ backup: true });
  const events: FirmwareEvent[] = [];
  const last = await createUpdater(s.manifest, s.bin, w.deps).install((e) => events.push(e));
  assert.deepEqual(last, { fw: "done", ms: 4321, build: "same", mode: "install", backup: SAVED });
  assert.ok(w.calls.includes("save 16") && w.calls.includes("backup board-backup-test.bin"));
  // Contract R: the board's id from the flasher and the recovery mark go into the backup's note.
  assert.deepEqual(w.saves, [{ board: BOARD, recovering: false }]);
  assert.ok(w.calls.indexOf("save 16") < w.calls.indexOf("attach"));
  assert.deepEqual(events.filter((e) => e.fw === "stage").map((e) => e.fw === "stage" && e.stage), ["release", "connect", "backup", "write", "reconnect"]);
  // A thrown install still attaches; nothing about it opens the update's recovery.
  const t = factoryWorld({ result: "throw", after: silent() });
  const ut = createUpdater(s.manifest, s.bin, t.deps);
  assert.deepEqual(await ut.install(() => {}), { fw: "error", failure: "write", wrote: true, mode: "install" });
  assert.equal(t.calls.filter((c) => c === "attach").length, 1);
  assert.equal((await ut.check(silent())).block, "not-smolino");
});

test("A8 a failure after the saved backup still names it", async () => {
  const s = installSet();
  const cases: [string, FlashResult | "throw", FirmwareEvent][] = [
    ["write", { ok: false, failure: "write", wrote: true, detail: "x" }, { fw: "error", failure: "write", wrote: true, mode: "install", backup: SAVED }],
    ["reset", { ok: false, failure: "reset", wrote: true, detail: "x" }, { fw: "error", failure: "reset", wrote: true, mode: "install", backup: SAVED }],
    ["thrown", "throw", { fw: "error", failure: "write", wrote: true, mode: "install", backup: SAVED }],
  ];
  for (const [name, result, want] of cases) {
    const w = factoryWorld({ backup: true, result, after: silent() });
    assert.deepEqual(await createUpdater(s.manifest, s.bin, w.deps).install(() => {}), want, name);
  }
});

test("A9 no path without a saved backup", async () => {
  const s = installSet();
  // Not ticked, then the write fails: nothing to name.
  const off = factoryWorld({ backup: false, result: { ok: false, failure: "write", wrote: true, detail: "x" }, after: silent() });
  assert.deepEqual(await createUpdater(s.manifest, s.bin, off.deps).install(() => {}), { fw: "error", failure: "write", wrote: true, mode: "install" });
  // Ticked, but saving failed (the flasher turns that into "backup", as flasher.ts does).
  const bad = factoryWorld({ backup: true });
  bad.deps.saveBackup = async () => { throw new Error("disk full"); };
  bad.deps.installFirst = async (req) => {
    try { await req.backup!(new Uint8Array(16)); } catch { return { ok: false, failure: "backup", wrote: false, detail: "x" }; }
    return { ok: true, ms: 1 };
  };
  assert.deepEqual(await createUpdater(s.manifest, s.bin, bad.deps).install(() => {}), { fw: "error", failure: "backup", wrote: false, mode: "install" });
});

test("A10 an install's done is marked, an update's is not", async () => {
  const s = installSet();
  const w = factoryWorld();
  assert.deepEqual(await createUpdater(s.manifest, s.bin, w.deps).install(() => {}), { fw: "done", ms: 4321, build: "same", mode: "install" });
  const { last } = await write(world());
  assert.deepEqual(last, { fw: "done", ms: 1234, build: "same" });
});

// A11 pass: a backup read in a recovery install is marked recovering (it is not the board as
//    shipped); a first install's backup is not. Forbidden: a recovery backup shown as the original.
test("A11 a recovery install's backup is marked", async () => {
  const s = installSet();
  const w = factoryWorld({ backup: true, result: { ok: false, failure: "write", wrote: true, detail: "x" }, after: silent() });
  const u = createUpdater(s.manifest, s.bin, w.deps);
  assert.deepEqual(await u.install(() => {}), { fw: "error", failure: "write", wrote: true, mode: "install", backup: SAVED });
  w.deps.installFirst = async (req) => { await req.backup!(new Uint8Array(16)); return { ok: true, ms: 7 }; };
  w.deps.attachBoard = () => { w.board = hello({ elf: ELF }); };
  assert.deepEqual(await u.install(() => {}), { fw: "done", ms: 7, build: "same", mode: "install", backup: SAVED, recovering: true });
});

// ---------------------------------------------------------------- contract R (restore)
// A15 pass: in order - the listing, the user's yes, the backup read and checked, one board port,
//     release, restoreBackup (the backup's bytes and board id), attach; done marked "restore";
//     a good restore clears the write's and the install's recovery. Forbidden: release before the yes.
// A16 pass: refusals before the release leave the port alone: a name not listed, no, a file
//     changed since the listing, a pet transfer, no or two ports, a self-check run.
// A17 pass: a refusal after reading passes on why ("board"); a failed or thrown write attaches
//     again and says it wrote.
async function restoreWith(w: World, name = LISTED.name) {
  const f = files(`restore-${Math.random().toString(16).slice(2)}`);
  const u = createUpdater(f.manifest, f.bin, w.deps);
  const events: FirmwareEvent[] = [];
  const last = await u.restore(name, (e) => events.push(e));
  return { u, events, last };
}

test("A15 restore: the order, what is handed over, done", async () => {
  const w = world();
  w.board = null;                                   // a board that does not answer at all is fine
  const { u, events, last } = await restoreWith(w);
  assert.deepEqual(last, { fw: "done", ms: 95_000, build: "unknown", mode: "restore" });
  assert.deepEqual(w.calls.filter((c) => c !== "changed"), ["confirmRestore", `read ${LISTED.name}`, "port", "release", "restoreBackup", "attach"]);
  assert.deepEqual(events.map((e) => e.fw === "stage" ? e.stage : e.fw), ["release", "connect", "write", "progress", "done"]);
  const req = w.restores[0]!;
  assert.equal(req.path, "/dev/cu.fake");
  assert.equal(req.image, BACKUP);
  assert.equal(req.board, BOARD);
  assert.deepEqual(u.backups(), [LISTED]);
});

test("A16 restore refusals before the release leave the port alone", async () => {
  const cases: [string, World, string, string][] = [
    ["not listed", world(), "board-backup-20261128-000000.bin", "image"],
    ["a path", world(), "../board-backup-20261128-091659.bin", "image"],
    ["no", world({ confirm: false }), LISTED.name, "cancelled"],
    ["changed since", world({ backupProblem: "changed" }), LISTED.name, "image"],
    ["two ports", world({ port: { problem: "many" } }), LISTED.name, "many-boards"],
    ["no port", world({ port: { problem: "none" } }), LISTED.name, "no-board"],
  ];
  for (const [name, w, backup, failure] of cases) {
    const { last } = await restoreWith(w, backup);
    assert.deepEqual(last, { fw: "error", failure, wrote: false, mode: "restore" }, name);
    assert.ok(!w.calls.includes("release") && !w.calls.includes("restoreBackup") && !w.calls.includes("attach"), name);
  }
  const t = world();
  t.link = { daemon: "running", board: "open", transferring: true };
  assert.deepEqual((await restoreWith(t)).last, { fw: "error", failure: "busy", wrote: false, mode: "restore" });
  assert.ok(!t.calls.includes("confirmRestore"));
  const c = world({ checkMode: true });
  assert.deepEqual((await restoreWith(c)).last, { fw: "error", failure: "blocked", wrote: false, mode: "restore" });
  assert.deepEqual(c.calls, []);
});

test("A17 restore: a refusal after reading, a failed write", async () => {
  const other = world({ result: { ok: false, failure: "layout", wrote: false, detail: "x", restore: "board" } });
  assert.deepEqual((await restoreWith(other)).last, { fw: "error", failure: "layout", wrote: false, mode: "restore", restore: "board" });
  assert.equal(other.calls.filter((c) => c === "attach").length, 1);
  for (const result of [{ ok: false, failure: "write", wrote: true, detail: "x" } as const, "throw" as const]) {
    const w = world({ result });
    assert.deepEqual((await restoreWith(w)).last, { fw: "error", failure: "write", wrote: true, mode: "restore" });
    assert.equal(w.calls.filter((c) => c === "attach").length, 1);
  }
});

// A18 pass: a good restore ends an open recovery of a failed write (the board holds its backup
//    now). Forbidden: a silent board still taken for a U2 write after the restore.
test("A18 a restore ends a write's recovery", async () => {
  const w = world({ result: { ok: false, failure: "write", wrote: true, detail: "x" }, after: hello({ status: "no-answer", elf: null }) });
  const f = files("a18");
  const u = createUpdater(f.manifest, f.bin, w.deps);
  await u.write(() => {});
  assert.equal((await u.check(hello({ status: "no-answer", elf: null }))).block, null, "recovery open");
  w.deps.restoreBackup = async () => ({ ok: true, ms: 1 });
  assert.equal((await u.restore(LISTED.name, () => {})).fw, "done");
  assert.equal((await u.check(hello({ status: "no-answer", elf: null }))).block, "not-smolino", "recovery ended");
});

// A19 pass (review warning): the app began quitting while the restore dialog was open: nothing
//    is released or written. Forbidden: a 16 MB write started during the app's exit.
test("A19 quitting during the restore dialog stops it", async () => {
  const w = world();
  const f = files("a19");
  const u = createUpdater(f.manifest, f.bin, w.deps);
  w.deps.confirmRestore = async () => { u.close(); return true; };
  assert.deepEqual(await u.restore(LISTED.name, () => {}), { fw: "error", failure: "blocked", wrote: false, mode: "restore" });
  assert.ok(!w.calls.includes("release") && !w.calls.includes("restoreBackup"));
});

// Contract F1, F1-H5 (docs/decisions/0012): the free edition (deps.updates false) never writes
// over Smolino firmware; the first install and the restore are the same as before.
// Pass: check() says "edition" for a Smolino board (any build), write() is refused before the
// dialog and leaves the port alone; install() on a factory board and restore() run as A1/A15.
// Forbidden: a dialog, a release or writeApp started by write() in the free edition.
test("F1-H5 the free edition refuses the update; install and restore are unchanged", async () => {
  const free = (w: World): World => { w.deps = { ...w.deps, updates: false }; return w; };
  for (const board of [hello(), hello({ elf: ELF }), hello({ status: "board-older" }), hello({ status: "app-older" })]) {
    const w = free(world());
    w.board = board;
    const f = installSet();                     // all four files there: only the board decides
    const u = createUpdater(f.manifest, f.bin, w.deps);
    const c = await u.check(board);
    assert.equal(c.canWrite, false);
    assert.equal(c.block, "edition");
    assert.equal(c.installBlock, "is-smolino", "a Smolino board is not offered the first install either");
    assert.deepEqual(await u.write(() => {}), { fw: "error", failure: "blocked", wrote: false });
    assert.deepEqual(w.calls.filter((c) => c !== "changed"), [], "no dialog, no release, no write");
  }
  // A self-check run still says check-mode first (the package check reads that text).
  const cm = free(world({ checkMode: true }));
  assert.equal((await createUpdater(files("free-cm").manifest, files("free-cm").bin, cm.deps).check(hello())).block, "check-mode");

  const s = installSet();
  const wi = free(factoryWorld());
  const ui = createUpdater(s.manifest, s.bin, wi.deps);
  assert.equal((await ui.check(silent())).canInstall, true);
  assert.deepEqual(await ui.install(() => {}), { fw: "done", ms: 4321, build: "same", mode: "install" });
  assert.deepEqual(wi.calls.filter((c) => c !== "changed"), ["confirmInstall", "port", "release", "installFirst", "attach"]);

  const wr = free(world());
  wr.board = null;
  const { last } = await restoreWith(wr);
  assert.deepEqual(last, { fw: "done", ms: 95_000, build: "unknown", mode: "restore" });
  assert.deepEqual(wr.calls.filter((c) => c !== "changed"), ["confirmRestore", `read ${LISTED.name}`, "port", "release", "restoreBackup", "attach"]);
});
