// Firmware: which build the board runs, next to the one this app carries (contract U1), and
// writing this app's image to the board (contract U2, 2026-11-27, docs/decisions/0007).
//
// check() reads the manifest and compares it with the board's hello answer the daemon already
// has; it never touches the board. It also says whether a write may start now (UpdateCheck.block).
//
// write(), in this order (each step can end it; the port is let go only at step 5):
//   1. may it start (the same blocks as check(): not in a self-check run or while quitting, an
//      image, not the free edition (contract F1: deps.updates false), this app's daemon holds an open board that answered smolino's hello, no pet
//      transfer, no write). Recovery: after a write of this app failed with bytes written, the
//      board may not run smolino any more; until a write succeeds, a board that does not answer
//      hello ("no-answer", or no answer yet) may be written again, on the same port path only
//      (checked at step 4). Restarting the app forgets this; then the way back is pio upload or
//      BOOT held while plugging in (decision 0007).
//   2. the image: read from dist/firmware/firmware.bin and checked against the manifest
//      (daemon/src/flash/preflight.ts checkImage); a bad one ends here
//   3. the user's yes (a dialog of the main process: deps.confirm)
//   4. exactly one board port (303A:1001); two such devices cannot be told apart (serial.ts)
//   5. the daemon lets the port go; then daemon/src/flash/flasher.ts writeApp(); then the
//      daemon attaches again, whatever happened
//   6. the board's hello answer after the restart: same build id as the manifest or not
//
// install() (contract U3, 2026-11-27): the first install, for a board that does not answer
// smolino's hello (Waveshare's factory firmware). The same order, with these differences:
//   1. may it start: the same blocks, but the board must NOT answer as smolino ("no-answer");
//      all four files must be there (image, bootloader.bin, partitions.bin, boot_app0.bin)
//   2. the four files checked against the manifest (preflight.ts checkImage, checkInstallFiles)
//   3. the user's yes, with the backup choice (deps.confirmInstall; backup on unless unticked)
//   5. flasher.ts installFirst(): it reads the board and takes only the factory partition
//      table; after a failed install of this app that wrote, the same port path may also have
//      ours or an erased one (`recovering`, until an install or write succeeds; a restart of
//      the app forgets it). The backup goes through deps.saveBackup.
//
// restore(name) (contract R, 2026-11-28): writes a backup that install() saved back, whole, onto
// the board it was read from (it is told by its MAC's hash, flasher.ts restoreBackup checks it).
//   1. may it start: not in a self-check run or while quitting, no other write, no pet transfer;
//      the name must be one listBackups() lists now (backup.ts: exact name form, a sound note)
//   2. the user's yes (deps.confirmRestore)
//   3. the backup read again and checked against its note (size, sha256); a bad one ends here
//   4. exactly one board port; 5. release, flasher.ts restoreBackup(), attach.
//   Whatever the board holds or answers does not matter (it may not boot at all); a failed
//   restore can simply be run again. A good one clears the write's and the install's recovery.
//
// The manifest and the files: tools/fw-manifest.mjs writes them under dist/firmware from a
// firmware build (not committed, app/dist/ is ignored); install() reads the three extra files
// next to the image. U4 (packaging) puts them into the app.
//
// No `electron` import; flasher.ts (and with it esptool-js) is reached only through
// deps.writeApp, deps.installFirst and deps.restoreBackup.
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { FlashProgress, FlashResult, InstallRequest, RestoreRequest, WriteAppRequest } from "../../../daemon/src/flash/flasher.ts";
import type { BackupRead } from "./backup.ts";
import {
  BOOT_APP0_BYTES, checkImage, checkInstallFiles, type ImageExpect, type InstallExpect, type InstallFiles,
} from "../../../daemon/src/flash/preflight.ts";
import type {
  BoardBackup, BoardState, DaemonStatus, FirmwareEvent, FirmwareFailure, FirmwareStage, InstallBlock, InstallRefusal, ReleaseResult,
  RestoreRefusal, UpdateCheck, WriteBlock,
} from "../shared/api.ts";
import {
  APP_SLOT_BYTES, compareFirmware, MANIFEST_MAX_BYTES, parseManifest, type BoardHelloLike, type FwManifest, type FwVerdict,
} from "../shared/fw-compare.ts";

// The manifest, or null when it is missing, too big or not exactly the expected shape.
// Read again on every check: a new build (npm run fw-manifest) shows without a restart.
export function readManifest(file: string): FwManifest | null {
  let fd: number;
  try { fd = openSync(file, "r"); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MANIFEST_MAX_BYTES) return null;
    const buf = Buffer.alloc(MANIFEST_MAX_BYTES + 1);
    const n = readSync(fd, buf, 0, buf.length, 0);
    if (n > MANIFEST_MAX_BYTES) return null;
    return parseManifest(buf.subarray(0, n).toString("utf8"));
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

// The image when it is a file of exactly `size` bytes (at most the app slot), else null.
// stat only (check) or read whole (write). The install's other files are smaller than that.
function imageFile(file: string, size: number, read: boolean): Uint8Array | true | null {
  if (!Number.isInteger(size) || size < 1 || size > APP_SLOT_BYTES) return null;
  let fd: number;
  try { fd = openSync(file, "r"); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size !== size) return null;
    if (!read) return true;
    const buf = Buffer.alloc(size + 1);
    let n = 0;
    for (let k; n < buf.length && (k = readSync(fd, buf, n, buf.length - n, n)) > 0;) n += k;
    return n === size ? new Uint8Array(buf.buffer, buf.byteOffset, size) : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

// Answers from a smolino firmware (daemon/src/hello.ts): "no-answer" is not one, it may be
// another ESP32-S3 with the same USB ids.
const SMOLINO_ANSWERED: readonly string[] = ["ok", "board-older", "app-older"];

export interface LinkView { daemon: DaemonStatus; board: BoardState; transferring: boolean }
// The board's port for a write: the one device with the board's USB ids, or why there is none.
export type BoardPort = { path: string } | { problem: "none" | "many" };
export interface ConfirmInfo {
  verdict: FwVerdict;
  board: { tag: string | null; elf: string | null } | null;
  bundled: { tag: string; elf: string };
  recovering: boolean;                 // the board does not answer after a failed write of this app
}

// Contract U3: what the install dialog says. recovering: a failed install of this app wrote.
export interface InstallConfirmInfo { bundled: { tag: string }; recovering: boolean }
// Contract R: what the restore dialog says (the chosen backup as listed).
export interface RestoreConfirmInfo { backup: BoardBackup }

export interface WriteDeps {
  checkMode: boolean;                  // a self-check run (SMOLINO_APP_CHECK=1): never writes
  // Contract F1 (F1-H5): false in the free edition, which never writes over Smolino firmware
  // (write() is refused, "edition"); install() and restore() are the same in both. Default true.
  updates?: boolean;
  link(): LinkView;
  hello(): BoardHelloLike | null;
  releaseBoard(): Promise<ReleaseResult>;
  attachBoard(): void;
  boardPort(): Promise<BoardPort>;
  confirm(info: ConfirmInfo): Promise<boolean>;
  writeApp(req: WriteAppRequest): Promise<FlashResult>;
  // Contract U3. ok false: cancelled. backup: read the whole board first.
  confirmInstall(info: InstallConfirmInfo): Promise<{ ok: boolean; backup: boolean }>;
  installFirst(req: InstallRequest): Promise<FlashResult>;
  // Saves a read of the whole board; resolves with the file's full path. A rejection stops the install.
  // meta (contract R): the board's id and whether this is a recovery install, kept in the backup's note.
  saveBackup(bytes: Uint8Array, meta: { board: string; recovering: boolean }): Promise<string>;
  // Contract R (restore). listBackups: what backup.ts lists; readBackup: the chosen one, checked
  // again against its note; confirmRestore: the user's yes; restoreBackup: flasher.ts.
  listBackups(): BoardBackup[];
  readBackup(name: string): BackupRead;
  confirmRestore(info: RestoreConfirmInfo): Promise<boolean>;
  restoreBackup(req: RestoreRequest): Promise<FlashResult>;
  log(m: string): void;
  changed(): void;                     // `flashing` changed
  helloWaitMs?: number;                // default 20 s (tests use less)
  pollMs?: number;                     // default 250 ms
}

export interface FirmwareUpdater {
  // No new write from now on (the app is quitting); one under way goes on.
  close(): void;
  // Never touches the board. `board`: the daemon's hello state, null without a daemon.
  check(board: BoardHelloLike | null): Promise<UpdateCheck>;
  // Resolves with the last event (done or error); every event also goes to `onEvent`.
  write(onEvent: (e: FirmwareEvent) => void): Promise<FirmwareEvent>;
  // Contract U3: the first install. Same events; one write or install at a time.
  install(onEvent: (e: FirmwareEvent) => void): Promise<FirmwareEvent>;
  // Contract R: the backups that may be restored, and restoring one by its listed name.
  backups(): BoardBackup[];
  restore(name: string, onEvent: (e: FirmwareEvent) => void): Promise<FirmwareEvent>;
  // The port is the writer's (from the release to the attach after the write).
  readonly flashing: boolean;
  // Resolves when no write is under way (the app waits for it before it quits).
  idle(): Promise<void>;
}

const md5 = (b: Uint8Array): string => createHash("md5").update(b).digest("hex");

export function createUpdater(manifestFile: string, imageFileName: string, deps?: WriteDeps): FirmwareUpdater {
  let flashing = false;
  let busy = false;                                  // from the start of write() or install() to its end
  let closed = false;
  let recoverPath: string | null = null;             // the port of the last write that failed after writing
  let recoverInstallPath: string | null = null;      // the same for an install (contract U3)
  let running: Promise<FirmwareEvent> | undefined;
  // Contract U3: the install's other files, next to the image (tools/fw-manifest.mjs).
  const dir = dirname(imageFileName);
  const extraFiles = { bootloader: join(dir, "bootloader.bin"), partitions: join(dir, "partitions.bin"), bootApp0: join(dir, "boot_app0.bin") };

  // The blocks both share, in this order. `own`: asked by the write that is under way, which
  // does not block itself.
  const commonBlock = (m: FwManifest | null, own: boolean): WriteBlock | null => {
    if (deps === undefined || deps.checkMode) return "check-mode";
    if (closed) return "closing";
    if (busy && !own) return "flashing";
    if (m === null) return "no-manifest";
    if (imageFile(imageFileName, m.size, false) === null) return "no-image";
    return null;
  };
  const linkBlock = (d: WriteDeps): WriteBlock | null => {
    const link = d.link();
    if (link.daemon !== "running") return "no-daemon";
    if (link.board !== "open") return "no-board";
    if (link.transferring) return "transferring";
    return null;
  };

  const blockFor = (m: FwManifest | null, hello: BoardHelloLike | null, own = false): WriteBlock | null => {
    const c = commonBlock(m, own);
    if (c !== null) return c;
    if (deps!.updates === false) return "edition";
    const b = linkBlock(deps!);
    if (b !== null) return b;
    const answered = hello !== null && SMOLINO_ANSWERED.includes(hello.status);
    const silent = hello === null || hello.status === "no-answer" || hello.status === "unknown" || hello.status === "asking";
    if (!answered && !(recoverPath !== null && silent)) return "not-smolino";
    return null;
  };

  // Contract U3: an install is for a device that answered, but not as smolino.
  const installFilesThere = (m: FwManifest): boolean =>
    imageFile(extraFiles.bootloader, m.install.bootloader.size, false) !== null &&
    imageFile(extraFiles.partitions, m.partitions.size, false) !== null &&
    imageFile(extraFiles.bootApp0, BOOT_APP0_BYTES, false) !== null;
  const installBlockFor = (m: FwManifest | null, hello: BoardHelloLike | null, own = false): InstallBlock | null => {
    const c = commonBlock(m, own);
    if (c !== null) return c;
    if (!installFilesThere(m!)) return "no-image";
    const l = linkBlock(deps!);
    if (l !== null) return l;
    if (hello === null || hello.status === "unknown" || hello.status === "asking") return "asking";
    if (SMOLINO_ANSWERED.includes(hello.status)) return "is-smolino";
    return null;
  };

  // From the release to the attach the port is the writer's. Resolves with the flasher's
  // result, or with `fail`'s event when the daemon did not let the port go.
  const handOver = async (
    d: WriteDeps, emit: (e: FirmwareEvent) => FirmwareEvent,
    call: (onProgress: (p: FlashProgress) => void) => Promise<FlashResult>,
    fail: (failure: FirmwareFailure) => FirmwareEvent,
    what: string,                       // for the log: "firmware write" or "firmware install"
  ): Promise<FlashResult | FirmwareEvent> => {
    let result: FlashResult;
    let writing = false;                // the write stage was reached: the board may have changed
    flashing = true;
    d.changed();
    try {
      emit({ fw: "stage", stage: "release" });
      const r = await d.releaseBoard();
      if (r !== "released") return fail(r === "transferring" ? "busy" : "no-board");
      let shown: FirmwareStage = "release";
      result = await call((p) => {
        if (p.stage === "write") writing = true;
        if (p.stage !== shown) emit({ fw: "stage", stage: (shown = p.stage) });
        if (p.written !== undefined) emit({ fw: "progress", written: p.written, total: p.total ?? 0 });
      });
    } catch (e) {
      d.log(`${what}: unexpected error: ${e instanceof Error ? e.name : "?"}`);
      // Before the write stage nothing was written; from it on, assume the board changed.
      result = { ok: false, failure: writing ? "write" : "connect", wrote: writing, detail: "unexpected error" };
    } finally {
      d.attachBoard();
      flashing = false;
      d.changed();
    }
    return result;
  };

  // After the restart: the board's answer. Its hello state was reset when the port was let go
  // (daemon/src/main.ts onState -> hello.onClosed), so an answer seen here is a new one.
  const waitBuild = async (d: WriteDeps, elf: string): Promise<"same" | "different" | "unknown"> => {
    const until = Date.now() + (d.helloWaitMs ?? 20_000);
    for (;;) {
      const h = d.hello();
      if (h !== null && SMOLINO_ANSWERED.includes(h.status)) return h.elf === elf ? "same" : "different";
      if (Date.now() >= until) return "unknown";
      await new Promise((r) => setTimeout(r, d.pollMs ?? 250));
    }
  };

  const run = async (d: WriteDeps, emit: (e: FirmwareEvent) => FirmwareEvent): Promise<FirmwareEvent> => {
    const fail = (failure: FirmwareFailure, wrote = false): FirmwareEvent => emit({ fw: "error", failure, wrote });
    const m = readManifest(manifestFile);
    if (m === null || blockFor(m, d.hello(), true) !== null) return fail("blocked");
    const image = imageFile(imageFileName, m.size, true);
    const expect: ImageExpect = { sha256: m.sha256, elf: m.elf, size: m.size, partitions: m.partitions };
    const bad = image === null || image === true ? "the image file cannot be read" : checkImage(image, expect, sha256);
    if (bad !== null || image === null || image === true) {
      d.log(`firmware write: image refused: ${bad}`);
      return fail("image");
    }
    const h = d.hello();
    const ok = await d.confirm({
      verdict: compareFirmware(h, m),
      board: h === null ? null : { tag: h.firmware, elf: h.elf },
      bundled: { tag: m.tag, elf: m.elf },
      recovering: h === null || !SMOLINO_ANSWERED.includes(h.status),
    });
    if (!ok) return fail("cancelled");
    if (blockFor(m, d.hello(), true) !== null) return fail("blocked");   // the board changed meanwhile
    const port = await d.boardPort();
    if ("problem" in port) return fail(port.problem === "many" ? "many-boards" : "no-board");
    const now = d.hello();
    if ((now === null || !SMOLINO_ANSWERED.includes(now.status)) && port.path !== recoverPath) return fail("blocked");

    const result = await handOver(d, emit, (onProgress) => d.writeApp({ path: port.path, image, expect, log: d.log, onProgress }), fail, "firmware write");
    if ("fw" in result) return result;
    if (!result.ok) {
      if (result.wrote && result.failure === "write") recoverPath = port.path;
      return fail(result.failure, result.wrote);
    }
    recoverPath = null;
    emit({ fw: "stage", stage: "reconnect" });
    const build = await waitBuild(d, m.elf);
    d.log(`firmware write: done in ${result.ms} ms, board answered: ${build}`);
    return emit({ fw: "done", ms: result.ms, build });
  };

  // Contract U3: the first install (see the header).
  const runInstall = async (d: WriteDeps, emit: (e: FirmwareEvent) => FirmwareEvent): Promise<FirmwareEvent> => {
    // saved: the backup's full path once saveBackup returned; every result after that carries it,
    // marked when it was read in a recovery (then it is not the board as shipped).
    let saved: string | undefined;
    let recovering = false;
    const withBackup = (): { backup?: string; recovering?: true } =>
      (saved === undefined ? {} : { backup: saved, ...(recovering ? { recovering: true as const } : {}) });
    const fail = (failure: FirmwareFailure, wrote = false, install?: InstallRefusal): FirmwareEvent =>
      emit({ fw: "error", failure, wrote, mode: "install", ...(install === undefined ? {} : { install }), ...withBackup() });
    const m = readManifest(manifestFile);
    if (m === null || installBlockFor(m, d.hello(), true) !== null) return fail("blocked");
    const image = imageFile(imageFileName, m.size, true);
    const bootloader = imageFile(extraFiles.bootloader, m.install.bootloader.size, true);
    const partitions = imageFile(extraFiles.partitions, m.partitions.size, true);
    const bootApp0 = imageFile(extraFiles.bootApp0, BOOT_APP0_BYTES, true);
    if (!(image instanceof Uint8Array) || !(bootloader instanceof Uint8Array) || !(partitions instanceof Uint8Array) || !(bootApp0 instanceof Uint8Array)) {
      d.log("firmware install: files refused: a file cannot be read");
      return fail("image");
    }
    const expect: InstallExpect = {
      sha256: m.sha256, elf: m.elf, size: m.size, partitions: m.partitions, bootloader: m.install.bootloader,
    };
    const files: InstallFiles = { bootloader, partitions, bootApp0 };
    const bad = checkImage(image, expect, sha256) ?? checkInstallFiles(files, expect, md5);
    if (bad !== null) {
      d.log(`firmware install: files refused: ${bad}`);
      return fail("image");
    }
    const answer = await d.confirmInstall({ bundled: { tag: m.tag }, recovering: recoverInstallPath !== null });
    if (!answer.ok) return fail("cancelled");
    if (installBlockFor(m, d.hello(), true) !== null) return fail("blocked");   // the board changed meanwhile
    const port = await d.boardPort();
    if ("problem" in port) return fail(port.problem === "many" ? "many-boards" : "no-board");

    recovering = port.path === recoverInstallPath;
    const result = await handOver(d, emit, (onProgress) => d.installFirst({
      path: port.path, image, files, expect, recovering,
      backup: answer.backup ? async (bytes, board) => { saved = await d.saveBackup(bytes, { board, recovering }); return basename(saved); } : null,
      log: d.log, onProgress,
    }), fail, "firmware install");
    if ("fw" in result) return result;
    if (!result.ok) {
      if (result.wrote && result.failure === "write") recoverInstallPath = port.path;
      const refusal = result.failure === "layout" && result.install !== undefined && result.install !== "ok" ? result.install : undefined;
      return fail(result.failure, result.wrote, refusal);
    }
    recoverInstallPath = null;
    recoverPath = null;
    emit({ fw: "stage", stage: "reconnect" });
    const build = await waitBuild(d, m.elf);
    d.log(`firmware install: done in ${result.ms} ms, board answered: ${build}`);
    return emit({ fw: "done", ms: result.ms, build, mode: "install", ...withBackup() });
  };

  // Contract R: writing a backup back (see the header).
  const runRestore = async (name: string, d: WriteDeps, emit: (e: FirmwareEvent) => FirmwareEvent): Promise<FirmwareEvent> => {
    const fail = (failure: FirmwareFailure, wrote = false, restore?: RestoreRefusal): FirmwareEvent =>
      emit({ fw: "error", failure, wrote, mode: "restore", ...(restore === undefined ? {} : { restore }) });
    const entry = d.listBackups().find((e) => e.name === name);
    if (entry === undefined) {
      d.log("firmware restore: refused: the backup is not listed");
      return fail("image");
    }
    if (d.link().transferring) return fail("busy");
    if (!(await d.confirmRestore({ backup: entry }))) return fail("cancelled");
    if (closed) return fail("blocked");               // the app began quitting while the dialog was open
    if (d.link().transferring) return fail("busy");
    // Read after the yes: the file as it is now, checked against its note.
    const read = d.readBackup(name);
    if ("problem" in read) {
      d.log(`firmware restore: backup refused: ${read.problem}`);
      return fail("image");
    }
    const port = await d.boardPort();
    if ("problem" in port) return fail(port.problem === "many" ? "many-boards" : "no-board");

    const result = await handOver(d, emit, (onProgress) => d.restoreBackup({
      path: port.path, image: read.bytes, board: read.board, log: d.log, onProgress,
    }), fail, "firmware restore");
    if ("fw" in result) return result;
    if (!result.ok) {
      const refusal = result.failure === "layout" && result.restore !== undefined && result.restore !== "ok" ? result.restore : undefined;
      return fail(result.failure, result.wrote, refusal);
    }
    // The board holds what it held before the install; no recovery of a write or install is open.
    recoverPath = null;
    recoverInstallPath = null;
    d.log(`firmware restore: done in ${result.ms} ms`);
    return emit({ fw: "done", ms: result.ms, build: "unknown", mode: "restore" });
  };

  // write(), install() and restore(): one at a time.
  const start = (onEvent: (e: FirmwareEvent) => void, body: typeof run, mode?: "install" | "restore"): Promise<FirmwareEvent> => {
    // A listener that throws must not stop a write half way (it would run inside esptool-js).
    const emit = (e: FirmwareEvent): FirmwareEvent => {
      try { onEvent(e); } catch { /* the page or the log failed; the write goes on */ }
      return e;
    };
    if (deps === undefined || deps.checkMode || closed || busy) {
      return Promise.resolve(emit({ fw: "error", failure: "blocked", wrote: false, ...(mode === undefined ? {} : { mode }) }));
    }
    const d = deps;
    busy = true;
    running = body(d, emit).finally(() => { busy = false; running = undefined; d.changed(); });
    return running;
  };

  return {
    check: async (board) => {
      const m = readManifest(manifestFile);
      const block = blockFor(m, board);
      const installBlock = installBlockFor(m, board);
      return {
        canWrite: block === null,
        block,
        canInstall: installBlock === null,
        installBlock,
        verdict: compareFirmware(board, m),
        bundled: m === null ? null : { tag: m.tag, elf: m.elf, commit: m.commit, dirty: m.dirty, built: m.built },
        board: board === null || board.status === "unknown" ? null : { tag: board.firmware, elf: board.elf },
      };
    },
    write: (onEvent) => start(onEvent, run),
    install: (onEvent) => start(onEvent, runInstall, "install"),
    backups: () => (deps === undefined ? [] : deps.listBackups()),
    restore: (name, onEvent) => start(onEvent, (d, emit) => runRestore(name, d, emit), "restore"),
    close: () => { closed = true; },
    get flashing() { return flashing; },
    idle: async () => { if (running !== undefined) await running.catch(() => undefined); },
  };
}
