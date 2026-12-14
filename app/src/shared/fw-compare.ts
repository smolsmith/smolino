// Contract U1: which firmware the board runs, next to the one this app carries.
// The app's image is described by a manifest (tools/fw-manifest.mjs writes it from a build);
// the board describes itself in its hello answer (daemon/src/hello.ts). Nothing here writes
// to the board or reads a file: the caller passes both in.
//
// Order of the questions (compareFirmware):
//   no manifest -> "no-manifest"; board not open or not answered yet -> "no-board";
//   no hello answer at all -> "no-answer" (firmware from before the question);
//   same ELF id -> "same"; any number higher on the board -> "board-newer";
//   any number higher in the app's image -> "update" with what it adds;
//   otherwise (same numbers, other or unknown build) -> "different".

import type { FirmwareEvent, FirmwareStage, InstallBlock, InstallRefusal, RestoreRefusal, WriteBlock } from "./api.ts";
import { listText, sentences, t, type AppKey } from "./i18n/index.ts";

export const FEATURE_IDS = ["protocol", "pet", "pack", "snd", "sfx", "use"] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];
export type FeatureNumbers = Record<FeatureId, number>;

// What one number going up means, as the firmware page says it (contract I18N: in the
// app's language, shared/i18n).
const FEATURE_KEYS: Record<FeatureId, AppKey> = {
  protocol: "feature.protocol",
  pet: "feature.pet",
  pack: "feature.pack",
  snd: "feature.snd",
  sfx: "feature.sfx",
  use: "feature.use",
};
export const featureLabel = (k: FeatureId): string => t(FEATURE_KEYS[k]);

export interface FwManifest {
  // 2 (contract U2): partitions added. 3 (contract U3): install added. An older file is refused
  // (made again by the tool).
  schema: 3;
  env: string;           // the PlatformIO environment it was built in
  tag: string;           // kFirmwareTag
  numbers: FeatureNumbers;
  elf: string;           // first 16 hex digits of the ELF sha256, as the board says "elf="
  size: number;          // firmware.bin bytes
  sha256: string;        // of firmware.bin
  commit: string;        // firmware HEAD when the manifest was made (40 hex), "" if unknown
  dirty: boolean;        // firmware sources differed from that commit
  built: string;         // firmware.bin modification time, ISO 8601
  // The build's partitions.bin (written at 0x8000 by PlatformIO): before a write the board's
  // table must have this md5 (daemon/src/flash/preflight.ts).
  partitions: { size: number; md5: string };
  // Contract U3: the build's bootloader.bin (written at 0x0 by a first install only). Its
  // partitions.bin and PlatformIO's boot_app0.bin are the other two files (dist/firmware).
  install: { bootloader: { size: number; md5: string } };
}

// The board as the daemon's hello check sees it (daemon/src/hello.ts BoardHello).
export interface BoardHelloLike {
  status: "unknown" | "asking" | "ok" | "board-older" | "app-older" | "no-answer";
  protocol: number | null;
  firmware: string | null;
  petProtocol: number | null;
  packVersion: number | null;
  sound: number | null;
  sfx: number | null;
  use: number | null;
  elf: string | null;
}

export type FwVerdict =
  | { kind: "no-manifest" }
  | { kind: "no-board" }
  | { kind: "no-answer" }
  | { kind: "same" }
  | { kind: "board-newer"; higher: FeatureId[] }
  | { kind: "update"; gained: FeatureId[] }
  | { kind: "different"; boardHasId: boolean };

// The board's numbers, or null when it has not answered with them.
export function boardNumbers(h: BoardHelloLike): FeatureNumbers | null {
  const v = [h.protocol, h.petProtocol, h.packVersion, h.sound, h.sfx, h.use];
  if (v.some((x) => x === null)) return null;
  const [protocol, pet, pack, snd, sfx, use] = v as number[];
  return { protocol: protocol!, pet: pet!, pack: pack!, snd: snd!, sfx: sfx!, use: use! };
}

export function compareFirmware(board: BoardHelloLike | null, manifest: FwManifest | null): FwVerdict {
  if (manifest === null) return { kind: "no-manifest" };
  if (board === null || board.status === "unknown" || board.status === "asking") return { kind: "no-board" };
  if (board.status === "no-answer") return { kind: "no-answer" };
  const nums = boardNumbers(board);
  if (nums === null) return { kind: "no-board" };
  if (board.elf !== null && board.elf === manifest.elf) return { kind: "same" };
  const higher = FEATURE_IDS.filter((k) => nums[k] > manifest.numbers[k]);
  if (higher.length > 0) return { kind: "board-newer", higher };
  const gained = FEATURE_IDS.filter((k) => manifest.numbers[k] > nums[k]);
  if (gained.length > 0) return { kind: "update", gained };
  return { kind: "different", boardHasId: board.elf !== null };
}

// ---------------------------------------------------------------- page wording
// Contract I18N: the words come from the app's catalog (shared/i18n); the choice of words per
// event is unchanged. Sentences are joined with sentences() (a space in Korean and English,
// nothing in Japanese and Chinese).
export interface VerdictText { tone: "ok" | "warn" | "muted"; head: string; detail: string }

const labels = (ids: FeatureId[]): string => listText(ids.map(featureLabel));

export function verdictText(v: FwVerdict): VerdictText {
  switch (v.kind) {
    case "no-manifest":
      return { tone: "muted", head: t("verdict.noManifest"), detail: "" };
    case "no-board":
      return { tone: "muted", head: t("verdict.noBoard"), detail: "" };
    case "no-answer":
      return { tone: "warn", head: t("verdict.noAnswer"), detail: "" };
    case "same":
      return { tone: "ok", head: t("verdict.same"), detail: "" };
    case "board-newer":
      return { tone: "warn", head: t("verdict.boardNewer"), detail: t("verdict.boardNewerDetail", { list: labels(v.higher) }) };
    case "update":
      return { tone: "warn", head: t("verdict.update", { list: labels(v.gained) }), detail: "" };
    case "different":
      return { tone: "muted", head: t("verdict.different"), detail: "" };
  }
}

// Contract F1 (F1-H6, docs/decisions/0012): the free edition's comparison card. It does not
// write over Smolino firmware, so a board with another build is told how to match it (restore,
// then the first install) instead of being offered an update.
export function freeVerdictText(v: FwVerdict): VerdictText {
  if (v.kind === "board-newer" || v.kind === "update" || v.kind === "different") {
    return { tone: "warn", head: t("fwp.otherBuild"), detail: "" };
  }
  return { ...verdictText(v), detail: "" };
}

// Contract U2: why the write button is off, and what each write event means, as the page says it.
const WRITE_BLOCK_KEYS: Record<WriteBlock, AppKey> = {
  "check-mode": "block.checkMode",
  "closing": "block.closing",
  "no-manifest": "block.noManifest",
  "no-image": "block.noImage",
  "edition": "block.edition",
  "no-daemon": "block.noDaemon",
  "no-board": "block.noBoard",
  "not-smolino": "block.notSmolino",
  "transferring": "block.transferring",
  "flashing": "block.flashing",
};
export function writeBlockText(b: WriteBlock): string {
  return t(WRITE_BLOCK_KEYS[b]);
}

// Contract U3: why "first install" is off.
export function installBlockText(b: InstallBlock): string {
  switch (b) {
    case "is-smolino": return t("iblock.isSmolino");
    case "asking": return t("iblock.asking");
    case "no-image": return t("iblock.noImage");
    default: return writeBlockText(b);
  }
}

// Contract U3: why a first install refused the board after reading it.
const INSTALL_REFUSAL_KEYS: Record<InstallRefusal, AppKey> = {
  "partitions": "refusal.partitions",
  "flash-size": "refusal.flashSize",
  "psram": "refusal.psram",
  "secure-boot": "refusal.secureBoot",
  "encryption": "refusal.encryption",
  "secure-download": "refusal.secureDownload",
  "unknown": "refusal.unknown",
};

const STAGE_KEYS: Record<FirmwareStage, AppKey> = {
  release: "stage.release",
  connect: "stage.connect",
  check: "stage.check",
  backup: "stage.backup",
  write: "stage.write",
  reset: "stage.reset",
  reconnect: "stage.reconnect",
};
export const firmwareStageText = (s: FirmwareStage): string => t(STAGE_KEYS[s]);

// Contract U3: after a first install the board's store is new, so no character is on it yet.
export const installPetHint = (): string => t("fw.installPetHint");
// The backup is the board as it was just before this install. Not called "the original": a board
// whose earlier install stopped before the table was written still has the factory table, so it
// passes as a first install after the app restarted (preflight.ts), and nothing here can tell.
// A backup read in a recovery install (same run, same port) may be half written (an earlier write
// started; "wrote" does not count bytes, flasher.ts setWrote): said so, as a "may".
export const backupLabel = (): string => t("fw.backupLabel");
export const recoveryBackupLabel = (): string => t("fw.recoveryBackupLabel");

// The last event of a write: a headline and what to do. null for "cancelled" (nothing to say).
// Contract U3: once the whole-board backup was saved, every result names where it is (full path).
export function firmwareResultText(e: FirmwareEvent): VerdictText | null {
  const r = resultText(e);
  if (r === null || (e.fw !== "done" && e.fw !== "error")) return r;
  const parts = [r.detail];
  if (e.fw === "done" && e.mode === "install") parts.push(installPetHint());
  if (e.backup !== undefined) {
    parts.push(t("fw.backupLine", { label: e.recovering === true ? recoveryBackupLabel() : backupLabel(), path: e.backup }));
  }
  return { ...r, detail: sentences(...parts) };
}

// The event as the app log keeps it: the backup's file name only, never its folder (the home path).
export function firmwareEventForLog(e: FirmwareEvent): FirmwareEvent {
  if ((e.fw !== "done" && e.fw !== "error") || e.backup === undefined) return e;
  return { ...e, backup: e.backup.split(/[\\/]/).pop() ?? "" };
}

// Contract R: a backup's time as the page and the dialog show it ("2026-11-28 09:16"), local
// time; the same digits in every language.
export function backupTimeText(made: string): string {
  const d = new Date(made);
  if (Number.isNaN(d.getTime())) return t("fw.timeUnknown");
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const RESTORE_REFUSAL_KEYS: Record<RestoreRefusal, AppKey> = {
  "board": "refusal.board",
  "flash-size": INSTALL_REFUSAL_KEYS["flash-size"],
  "psram": INSTALL_REFUSAL_KEYS.psram,
  "secure-boot": INSTALL_REFUSAL_KEYS["secure-boot"],
  "encryption": INSTALL_REFUSAL_KEYS.encryption,
  "secure-download": INSTALL_REFUSAL_KEYS["secure-download"],
  "unknown": INSTALL_REFUSAL_KEYS.unknown,
};
export const restoreAgainHint = (): string => t("fw.restoreAgain");

function resultText(e: FirmwareEvent): VerdictText | null {
  const seconds = (ms: number): string => t("r.seconds", { s: Math.round(ms / 1000) });
  if (e.fw === "done" && e.mode === "restore") {
    return { tone: "ok", head: t("r.restoreDone"), detail: sentences(seconds(e.ms), restoreAgainHint()) };
  }
  if (e.fw === "error" && e.mode === "restore") {
    const untouchedBoard = t("r.untouchedBoard");
    switch (e.failure) {
      case "image": return { tone: "warn", head: t("r.restoreImage"), detail: sentences(t("r.restoreImageDetail"), untouchedBoard) };
      case "layout": return { tone: "warn", head: t("r.restoreLayout"), detail: sentences(t(RESTORE_REFUSAL_KEYS[e.restore ?? "unknown"]), untouchedBoard) };
      case "write": return { tone: "warn", head: t("r.restoreWrite"), detail: t("r.restoreWriteDetail") };
      case "reset": return { tone: "warn", head: t("r.restoreReset"), detail: t("r.replug") };
      case "connect": return { tone: "warn", head: t("r.connect"), detail: sentences(t("r.retryUsb"), e.wrote ? "" : untouchedBoard) };
      default: break;   // the rest: the same lines as a write
    }
  }
  if (e.fw === "done") {
    if (e.build === "same") return { tone: "ok", head: t("r.doneSame"), detail: seconds(e.ms) };
    if (e.build === "different") return { tone: "warn", head: t("r.doneDifferent"), detail: t("r.writeAgain") };
    return { tone: "warn", head: t("r.doneUnknown"), detail: t("r.waitOrReplug") };
  }
  if (e.fw !== "error") return null;
  const untouched = t("r.untouched");
  if (e.mode === "install") {
    // Contract U3: the first install's own lines where they differ from an update's.
    switch (e.failure) {
      case "layout": {
        // The board was only read. Whether its firmware still works is not known here (it may
        // be a board whose earlier install failed), so this does not say "unchanged" about it.
        const why = t(INSTALL_REFUSAL_KEYS[e.install ?? "unknown"]);
        const after = e.install === "partitions" ? t("r.installRecoverHint") : "";
        return { tone: "warn", head: t("r.installLayout"), detail: sentences(why, t("r.untouchedBoard"), after) };
      }
      case "backup":
        return { tone: "warn", head: t("r.installBackup"), detail: sentences(t("r.checkSpace"), untouched) };
      case "write":
        return { tone: "warn", head: t("r.installWrite"), detail: t("r.installWriteDetail") };
      case "image":
        return { tone: "warn", head: t("r.installImage"), detail: untouched };
      default:
        break;
    }
  }
  switch (e.failure) {
    case "cancelled": return null;
    case "blocked": return { tone: "warn", head: t("r.blocked"), detail: untouched };
    case "busy": return { tone: "warn", head: t("r.busy"), detail: untouched };
    case "no-board": return { tone: "warn", head: t("r.noBoard"), detail: untouched };
    case "many-boards": return { tone: "warn", head: t("r.manyBoards"), detail: sentences(t("r.onlySmolino"), untouched) };
    case "image": return { tone: "warn", head: t("r.image"), detail: untouched };
    case "connect": return { tone: "warn", head: t("r.connect"), detail: sentences(t("r.retryUsb"), e.wrote ? "" : untouched) };
    case "chip": return { tone: "warn", head: t("r.chip"), detail: untouched };
    case "stub": return { tone: "warn", head: t("r.connect"), detail: untouched };
    case "layout": return { tone: "warn", head: t("r.layout"), detail: untouched };
    case "backup": return { tone: "warn", head: t("r.backup"), detail: untouched };
    case "write": return { tone: "warn", head: t("r.write"), detail: t("r.writeDetail") };
    case "reset": return { tone: "warn", head: t("r.reset"), detail: t("r.replug") };
  }
}

// ---------------------------------------------------------------- manifest file
export const MANIFEST_MAX_BYTES = 4_096;
// app0 (offset 0x10000, size 0x640000): PlatformIO package framework-arduinoespressif32
// 4.30312.261024 (pinned in firmware/platformio.ini) tools/partitions/default_16MB.csv:4,
// the table firmware/platformio.ini:31 selects.
export const APP_SLOT_BYTES = 0x640000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 999_999;
const isStr = (v: unknown, re: RegExp): v is string => typeof v === "string" && re.test(v);

// The manifest's text -> its values, or null when it is not exactly the shape above
// (unknown keys are refused too: a manifest from a newer tool is not half-read).
export function parseManifest(text: string): FwManifest | null {
  if (new TextEncoder().encode(text).length > MANIFEST_MAX_BYTES) return null;   // no Buffer: the page imports this file too
  let v: unknown;
  try { v = JSON.parse(text); } catch { return null; }
  if (!isObj(v)) return null;
  const keys = ["schema", "env", "tag", "numbers", "elf", "size", "sha256", "commit", "dirty", "built", "partitions", "install"];
  if (Object.keys(v).length !== keys.length || !keys.every((k) => k in v)) return null;
  if (v.schema !== 3) return null;
  if (!isStr(v.env, /^[a-z0-9-]{1,32}$/) || !isStr(v.tag, /^[a-z0-9.-]{1,16}$/)) return null;
  if (!isStr(v.elf, /^[0-9a-f]{16}$/) || !isStr(v.sha256, /^[0-9a-f]{64}$/)) return null;
  if (!isStr(v.commit, /^(?:[0-9a-f]{40})?$/) || typeof v.dirty !== "boolean") return null;
  if (!isStr(v.built, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/)) return null;
  if (!Number.isInteger(v.size) || (v.size as number) < 1 || (v.size as number) > APP_SLOT_BYTES) return null;
  const n = v.numbers;
  if (!isObj(n) || Object.keys(n).length !== FEATURE_IDS.length || !FEATURE_IDS.every((k) => isCount(n[k]))) return null;
  const numbers = Object.fromEntries(FEATURE_IDS.map((k) => [k, n[k] as number])) as FeatureNumbers;
  const p = v.partitions;
  if (!isObj(p) || Object.keys(p).length !== 2 || !isStr(p.md5, /^[0-9a-f]{32}$/)) return null;
  // A partition table is 32-byte entries, at most 0xC00 bytes (ESP_PARTITION_TABLE_MAX_LEN,
  // see daemon/src/flash/preflight.ts).
  if (!Number.isInteger(p.size) || (p.size as number) < 32 || (p.size as number) > 0xc00 || (p.size as number) % 32 !== 0) return null;
  const i = v.install;
  if (!isObj(i) || Object.keys(i).length !== 1) return null;
  const b = i.bootloader;
  if (!isObj(b) || Object.keys(b).length !== 2 || !isStr(b.md5, /^[0-9a-f]{32}$/)) return null;
  // It must end before the partition table at 0x8000 (daemon/src/flash/preflight.ts BOOTLOADER_MAX_BYTES).
  if (!Number.isInteger(b.size) || (b.size as number) < 32 || (b.size as number) > 0x8000) return null;
  return {
    schema: 3, env: v.env, tag: v.tag, numbers, elf: v.elf, size: v.size as number, sha256: v.sha256,
    commit: v.commit, dirty: v.dirty, built: v.built, partitions: { size: p.size as number, md5: p.md5 },
    install: { bootloader: { size: b.size as number, md5: b.md5 } },
  };
}
