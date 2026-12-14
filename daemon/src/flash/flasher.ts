// Writes the app area of the board over USB through the chip's ROM loader (contract U2, 2026-11-27).
//
// The only file under src/ that imports esptool-js (test/flash-plan.test.ts checks it). It
// offers two calls:
//   writeApp() (update, U2): check the image, enter the loader, read-only checks of the board's
//     layout (preflight.ts), write the image at APP0_OFFSET with an MD5 check, reset.
//   installFirst() (first install, U3, 2026-11-27): check the four files, enter the loader,
//     read-only checks (security info, flash size, PSRAM, the factory partition table), an
//     optional read of the whole flash for a backup, then the four writes of preflight.ts
//     installPlan (the partition table last), each MD5-checked, reset.
//   restoreBackup() (restore, contract R, 2026-11-28): check the backup (16 MB, a bootloader and a
//     table in it), enter the loader, read-only checks (security info, flash size, PSRAM, and the
//     board id from the MAC: it must be the board the backup was read from), then one write of
//     the whole backup at 0x0, MD5-checked, reset.
// Nothing here erases or changes an image's flash mode/size. writeApp writes only APP0_OFFSET;
// installFirst only the four addresses of installPlan; restoreBackup only its one 16 MB file at 0x0.
// The board id (a hash of the MAC) is neither logged nor returned by a refusal.
// The caller releases the daemon's hold on the port first and attaches again afterwards.
//
// esptool-js 0.7.1 (Apache-2.0) with its flasher stub (contract U2 question 2, answer "A", 2026-11-27).
// Its HardReset only releases RTS [strong: lib/reset.js:93-103; the same in
// https://raw.githubusercontent.com/espressif/esptool-js/main/src/reset.ts, read 2026-11-27]:
// after the USB-Serial/JTAG reset sequence RTS is already low, so that would not restart the
// board. esptool (Python) "Pulse[s] EN to restart the chip", for a chip on its own USB with
// hold_delay 0.2 s and post_release_delay 0.2 s [strong: HardReset in
// https://raw.githubusercontent.com/espressif/esptool/master/esptool/reset.py, read 2026-11-27;
// that RTS goes true before false is inferred from "pulse" and "hold", the helper was not read].
// PulseReset below does that with DTR false, which esptool-js calls "IO0=HIGH" (lib/webserial.js:428),
// so the board starts its firmware. The port may vanish during the pulse (esptool's comment:
// chips on their internal USB "disappear from the bus during reset"); that is not an error here.
// Whether it restarts this board is shown only on the board (contract U2, B1).
//
// No `electron` import.
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { ESPLoader, Transport, type IEspLoaderTerminal } from "esptool-js";
import { SerialPort } from "serialport";
import { BOARD_USB_PID, BOARD_USB_VID, pickBoardPort, type ListedPort } from "../serial.ts";
import { NodeWebSerialPort, type SignalPortFactory } from "./node-serial.ts";
import {
  APP0_OFFSET, BOOTLOADER_OFFSET, CHIP_NAME, FACTORY_PARTITIONS_BYTES, FLASH_BYTES, OTADATA_BYTES, OTADATA_OFFSET, PARTITIONS_OFFSET,
  boardId, checkImage, checkInstall, checkInstallFiles, checkLayout, checkRestore, checkRestoreImage, checkSecurity, errorText,
  installPlan, logLine, md5Hex,
  type ImageExpect, type InstallExpect, type InstallFiles, type InstallVerdict, type LayoutVerdict, type RestoreVerdict,
} from "./preflight.ts";

const BAUD = 115200;            // the ROM's rate: no reopen for a rate change (USB ignores it anyway)
const BACKUP_CHUNK = 0x100000;  // read the backup 1 MB per command (esptool-js appends packet by packet)

// "image": refused before the port was touched. "connect": no loader answer. "chip", "stub",
// "layout": refused after reading only. "backup": the backup could not be read or saved, nothing
// written. "write": the write or its MD5 check failed, so the board may hold a partial image.
// "reset": written and verified, but the restart pulse failed.
export type FlashFailure = "image" | "connect" | "chip" | "stub" | "layout" | "backup" | "write" | "reset";
export type FlashStage = "connect" | "check" | "backup" | "write" | "reset";
export interface FlashProgress { stage: FlashStage; written?: number; total?: number }
export type FlashResult =
  | { ok: true; ms: number; backup?: string }
  | { ok: false; failure: FlashFailure; wrote: boolean; detail: string; layout?: LayoutVerdict; install?: InstallVerdict; restore?: RestoreVerdict };

// The part of ESPLoader used here (tests give a fake).
export interface LoaderLike {
  IS_STUB: boolean;
  // readMac: contract R, the factory MAC from eFuse (six hex pairs joined by ":"; lib/targets/esp32s3.js:186-209).
  chip: { CHIP_NAME: string; getPsramCap(loader: unknown): Promise<number>; readMac(loader: unknown): Promise<string> };
  main(mode?: string): Promise<string>;
  detectFlashSize(): Promise<string | undefined>;
  flashMd5sum(addr: number, size: number): Promise<string>;
  // Contract U3. The ROM's answer, kept by esptool-js from the chip detection (lib/esploader.js:598, 709-712).
  getSecurityInfo(): Promise<{ flags: number; flashCryptCnt: number }>;
  readFlash(addr: number, size: number, onPacketReceived?: (packet: Uint8Array, got: number, total: number) => void): Promise<Uint8Array>;
  writeFlash(o: {
    fileArray: { data: Uint8Array; address: number }[];
    flashMode: string; flashFreq: string; flashSize: string;
    eraseAll: boolean; compress: boolean;
    reportProgress?: (fileIndex: number, written: number, total: number) => void;
    calculateMD5Hash?: (image: Uint8Array) => string;
  }): Promise<void>;
  after(mode?: string, usingUsbOtg?: boolean): Promise<void>;
  transport: { disconnect(): Promise<void> };
}
export type LoaderFactory = (path: string, terminal: IEspLoaderTerminal) => LoaderLike;

export interface WriteAppRequest {
  path: string;                       // the board's port (serial.ts findBoardPort)
  image: Uint8Array;
  expect: ImageExpect;
  log: (m: string) => void;
  onProgress?: (p: FlashProgress) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const md5 = (b: Uint8Array): string => createHash("md5").update(b).digest("hex");
const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

// EN low for 200 ms with IO0 high, then released; see the header.
export class PulseReset {
  readonly transport: Transport;
  constructor(transport: Transport) { this.transport = transport; }
  async reset(): Promise<void> {
    await this.transport.setDTR(false);
    await this.transport.setRTS(true);
    await sleep(200);
    try {
      await this.transport.setRTS(false);
    } catch { /* the board left the bus while restarting */ }
    await sleep(200);
  }
}

// Every listed port with the board's USB ids, as call-out devices (serial.ts pickBoardPort).
// A write needs exactly one: two such devices cannot be told apart (contract U2, review warning).
export function boardPortsOf(ports: readonly ListedPort[]): string[] {
  return ports.flatMap((p) => { const path = pickBoardPort([p]); return path === undefined ? [] : [path]; });
}
export async function listBoardPorts(): Promise<string[]> {
  return boardPortsOf(await SerialPort.list());
}

export function realLoader(factory?: SignalPortFactory): LoaderFactory {
  return (path, terminal) => {
    const info = { usbVendorId: parseInt(BOARD_USB_VID, 16), usbProductId: parseInt(BOARD_USB_PID, 16) };
    const transport = new Transport(new NodeWebSerialPort(path, info, factory) as never, false);
    return new ESPLoader({
      transport, baudrate: BAUD, romBaudrate: BAUD, terminal, debugLogging: false, enableTracing: false,
      resetConstructors: { hardReset: (t: Transport) => new PulseReset(t) } as never,
    }) as unknown as LoaderLike;
  };
}

// Loader output, line by line, through logLine (MAC addresses and per-block lines dropped).
function terminalFor(log: (m: string) => void): IEspLoaderTerminal {
  let part = "";
  const emit = (s: string): void => { const l = logLine(s); if (l !== null) log(`flash: loader: ${l}`); };
  return {
    clean: () => { part = ""; },
    write: (d) => { part += d; },
    writeLine: (d) => { emit(part + d); part = ""; },
  };
}

// One loader session: the steps writeApp and installFirst share.
interface Session {
  loader: LoaderLike;
  stage(s: FlashStage, written?: number, total?: number): void;
  setWrote(): void;
  leave(): Promise<boolean>;
  fail(failure: FlashFailure, detail: string, extra?: { layout?: LayoutVerdict; install?: InstallVerdict; restore?: RestoreVerdict }): Promise<FlashResult>;
  wrote(): boolean;
}

function session(req: { path: string; log: (m: string) => void; onProgress?: (p: FlashProgress) => void }, makeLoader: LoaderFactory): Session {
  const { log } = req;
  const stage = (s: FlashStage, written?: number, total?: number): void => {
    req.onProgress?.(written === undefined ? { stage: s } : { stage: s, written, total: total ?? 0 });
  };
  const loader = makeLoader(req.path, terminalFor(log));
  let wrote = false;
  // Leaves the loader for the board's firmware; for a refusal that is the old one, untouched.
  const leave = async (): Promise<boolean> => {
    stage("reset");
    try {
      await loader.after("hard_reset", false);   // USB-Serial/JTAG (PID 1001), not USB-OTG: no register read
      return true;
    } catch (e) {
      log(`flash: reset failed: ${errorText(e)}`);
      return false;
    }
  };
  return {
    loader, stage, leave,
    setWrote: () => { wrote = true; },
    wrote: () => wrote,
    fail: async (failure, detail, extra = {}) => {
      log(`flash: ${failure}: ${detail}`);
      await leave();
      return { ok: false, failure, wrote, detail, ...extra };
    },
  };
}

// Enters the loader and checks the chip; null when that worked, else the failure.
async function enter(s: Session): Promise<FlashResult | null> {
  const { loader } = s;
  s.stage("connect");
  try {
    await loader.main("default_reset");
  } catch (e) {
    return await s.fail("connect", errorText(e));
  }
  if (loader.chip.CHIP_NAME !== CHIP_NAME) return await s.fail("chip", `the chip is ${loader.chip.CHIP_NAME}`);
  if (!loader.IS_STUB) return await s.fail("stub", "the flasher stub is not running");
  return null;
}

export async function writeApp(req: WriteAppRequest, makeLoader: LoaderFactory = realLoader()): Promise<FlashResult> {
  const { log } = req;
  const t0 = Date.now();
  const refused = checkImage(req.image, req.expect, sha256);
  if (refused !== null) {
    log(`flash: image refused: ${refused}`);
    return { ok: false, failure: "image", wrote: false, detail: refused };
  }
  const s = session(req, makeLoader);
  const { loader, stage, leave, fail } = s;
  try {
    const entered = await enter(s);
    if (entered !== null) return entered;

    stage("check");
    let verdict: LayoutVerdict;
    try {
      verdict = checkLayout({
        flashSize: await loader.detectFlashSize(),
        partitionsMd5: await loader.flashMd5sum(PARTITIONS_OFFSET, req.expect.partitions.size),
        otadataMd5: await loader.flashMd5sum(OTADATA_OFFSET, OTADATA_BYTES),
      }, req.expect);
    } catch (e) {
      return await fail("connect", `reading the layout failed: ${errorText(e)}`);
    }
    if (verdict !== "ok") return await fail("layout", `the board's ${verdict} is not this image's`, { layout: verdict });

    stage("write", 0, req.image.length);
    s.setWrote();
    try {
      await loader.writeFlash({
        fileArray: [{ data: req.image, address: APP0_OFFSET }],
        flashMode: "keep", flashFreq: "keep", flashSize: "keep",
        eraseAll: false, compress: true,
        reportProgress: (_i, written, total) => stage("write", written, total),
        calculateMD5Hash: md5,
      });
    } catch (e) {
      return await fail("write", errorText(e));
    }
    log(`flash: wrote ${req.image.length} bytes at 0x${APP0_OFFSET.toString(16)}, md5 verified`);
    if (!(await leave())) return { ok: false, failure: "reset", wrote: s.wrote(), detail: "the restart pulse failed" };
    return { ok: true, ms: Date.now() - t0 };
  } finally {
    try { await loader.transport.disconnect(); } catch { /* already gone */ }
  }
}

// ---------------------------------------------------------------- first install (contract U3)
export interface InstallRequest {
  path: string;
  image: Uint8Array;                  // the app, as for writeApp
  files: InstallFiles;                // bootloader, partition table, boot_app0
  expect: InstallExpect;
  // After a failed install of this app on this same port: the board's table may also be ours
  // or erased (preflight.ts checkInstall). The caller decides; nothing here remembers it.
  recovering: boolean;
  // Saves a read of the whole flash before anything is written; resolves with where (only its
  // last part is logged and returned). null: no backup. A rejection stops the install, nothing
  // written; its message is not logged (it may name the path), only an error code.
  // board: this board's id (preflight.ts boardId), kept with the backup so that a restore
  // (contract R) writes it back only onto this board. Never logged.
  backup: ((bytes: Uint8Array, board: string) => Promise<string>) | null;
  log: (m: string) => void;
  onProgress?: (p: FlashProgress) => void;
}

// Reads the whole flash, 1 MB per command, then checks it against the board's own MD5.
async function readAll(s: Session): Promise<Uint8Array> {
  const all = new Uint8Array(FLASH_BYTES);
  s.stage("backup", 0, FLASH_BYTES);
  for (let at = 0; at < FLASH_BYTES; at += BACKUP_CHUNK) {
    const part = await s.loader.readFlash(at, BACKUP_CHUNK, (_p, got) => s.stage("backup", at + got, FLASH_BYTES));
    if (part.length !== BACKUP_CHUNK) throw new Error(`read ${part.length} bytes at 0x${at.toString(16)}, expected ${BACKUP_CHUNK}`);
    all.set(part, at);
  }
  const board = md5Hex(await s.loader.flashMd5sum(0, FLASH_BYTES));
  if (board !== md5(all)) throw new Error("the read does not match the board's md5");
  return all;
}

export async function installFirst(req: InstallRequest, makeLoader: LoaderFactory = realLoader()): Promise<FlashResult> {
  const { log } = req;
  const t0 = Date.now();
  const refused = checkImage(req.image, req.expect, sha256) ?? checkInstallFiles(req.files, req.expect, md5);
  if (refused !== null) {
    log(`flash: install files refused: ${refused}`);
    return { ok: false, failure: "image", wrote: false, detail: refused };
  }
  const s = session(req, makeLoader);
  const { loader, stage, leave, fail } = s;
  try {
    const entered = await enter(s);
    if (entered !== null) return entered;

    stage("check");
    let verdict: InstallVerdict;
    try {
      let security: { flags: number; flashCryptCnt: number } | null = null;
      try { security = await loader.getSecurityInfo(); } catch { /* unknown: refused below */ }
      const factoryTableMd5 = await loader.flashMd5sum(PARTITIONS_OFFSET, FACTORY_PARTITIONS_BYTES);
      verdict = checkInstall({
        security: checkSecurity(security),
        flashSize: await loader.detectFlashSize(),
        psramCap: await loader.chip.getPsramCap(loader),
        factoryTableMd5,
        ourTableMd5: req.expect.partitions.size === FACTORY_PARTITIONS_BYTES
          ? factoryTableMd5 : await loader.flashMd5sum(PARTITIONS_OFFSET, req.expect.partitions.size),
      }, req.expect, req.recovering);
    } catch (e) {
      return await fail("connect", `reading the board failed: ${errorText(e)}`);
    }
    if (verdict !== "ok") return await fail("layout", `not a board to install on: ${verdict}`, { install: verdict });

    let backup: string | undefined;
    if (req.backup !== null) {
      let all: Uint8Array;
      let board: string | null;
      try {
        board = boardId(await loader.chip.readMac(loader), sha256);
        all = await readAll(s);
      } catch (e) {
        return await fail("backup", `reading the board failed: ${errorText(e)}`);
      }
      // Without the board's id the backup could never be restored (contract R): not taken.
      if (board === null) return await fail("backup", "the board's id could not be read");
      try {
        // Only the file's name is kept (logs and result): a full path would carry the user's home.
        backup = basename(await req.backup(all, board));
      } catch (e) {
        // Its message may name the path; only the error code is passed on.
        const code = (e as { code?: unknown } | null)?.code;
        return await fail("backup", `saving the backup failed${typeof code === "string" && /^[A-Z0-9_]{1,24}$/.test(code) ? ` (${code})` : ""}`);
      }
      log(`flash: backup saved: ${backup}`);
    }

    const plan = installPlan(req.image, req.files);
    const sizes = plan.map((p) => p.data.length);
    const total = sizes.reduce((a, b) => a + b, 0);
    stage("write", 0, total);
    s.setWrote();
    try {
      await loader.writeFlash({
        fileArray: plan,
        flashMode: "keep", flashFreq: "keep", flashSize: "keep",
        eraseAll: false, compress: true,
        // Per file, compressed bytes; shown as the share of all uncompressed bytes.
        reportProgress: (i, written, part) => {
          const before = sizes.slice(0, i).reduce((a, b) => a + b, 0);
          stage("write", Math.round(before + (part > 0 ? (written / part) * (sizes[i] ?? 0) : 0)), total);
        },
        calculateMD5Hash: md5,
      });
    } catch (e) {
      return await fail("write", errorText(e));
    }
    log(`flash: install wrote ${plan.map((p) => `0x${p.address.toString(16)}:${p.data.length}`).join(" ")}, md5 verified`);
    if (!(await leave())) return { ok: false, failure: "reset", wrote: s.wrote(), detail: "the restart pulse failed" };
    return { ok: true, ms: Date.now() - t0, ...(backup === undefined ? {} : { backup }) };
  } finally {
    try { await loader.transport.disconnect(); } catch { /* already gone */ }
  }
}

// ---------------------------------------------------------------- restore (contract R)
export interface RestoreRequest {
  path: string;
  image: Uint8Array;                  // a whole-board backup, FLASH_BYTES
  board: string;                      // the id of the board it was read from (preflight.ts boardId)
  log: (m: string) => void;
  onProgress?: (p: FlashProgress) => void;
}

export async function restoreBackup(req: RestoreRequest, makeLoader: LoaderFactory = realLoader()): Promise<FlashResult> {
  const { log } = req;
  const t0 = Date.now();
  const refused = checkRestoreImage(req.image, req.board);
  if (refused !== null) {
    log(`flash: backup refused: ${refused}`);
    return { ok: false, failure: "image", wrote: false, detail: refused };
  }
  const s = session(req, makeLoader);
  const { loader, stage, leave, fail } = s;
  try {
    const entered = await enter(s);
    if (entered !== null) return entered;

    stage("check");
    let verdict: RestoreVerdict;
    try {
      let security: { flags: number; flashCryptCnt: number } | null = null;
      try { security = await loader.getSecurityInfo(); } catch { /* unknown: refused below */ }
      verdict = checkRestore({
        security: checkSecurity(security),
        flashSize: await loader.detectFlashSize(),
        psramCap: await loader.chip.getPsramCap(loader),
        boardId: boardId(await loader.chip.readMac(loader), sha256),
      }, req.board);
    } catch (e) {
      return await fail("connect", `reading the board failed: ${errorText(e)}`);
    }
    // "board": not the board the backup came from (the ids themselves are not logged).
    if (verdict !== "ok") return await fail("layout", `not a board to restore this backup on: ${verdict}`, { restore: verdict });

    stage("write", 0, req.image.length);
    s.setWrote();
    try {
      await loader.writeFlash({
        fileArray: [{ data: req.image, address: BOOTLOADER_OFFSET }],
        flashMode: "keep", flashFreq: "keep", flashSize: "keep",
        eraseAll: false, compress: true,
        reportProgress: (_i, written, total) => stage("write", total > 0 ? Math.round((written / total) * req.image.length) : 0, req.image.length),
        calculateMD5Hash: md5,
      });
    } catch (e) {
      return await fail("write", errorText(e));
    }
    log(`flash: restore wrote ${req.image.length} bytes at 0x0, md5 verified`);
    if (!(await leave())) return { ok: false, failure: "reset", wrote: s.wrote(), detail: "the restart pulse failed" };
    return { ok: true, ms: Date.now() - t0 };
  } finally {
    try { await loader.transport.disconnect(); } catch { /* already gone */ }
  }
}
