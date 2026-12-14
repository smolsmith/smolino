// What the main process and the settings page say to each other. Types and names only: this
// file is loaded by both sides (and by the tests), so it imports nothing but types.
import type { FwVerdict } from "./fw-compare.ts";
import type { Lang, LangSetting } from "../../../daemon/src/i18n/core.ts";

// "other-daemon": a smolino daemon started from a terminal owns the socket; the app does not
// take over. "failed": the daemon could not start for another reason (see the app's log).
export type DaemonStatus = "running" | "other-daemon" | "failed";
// "none": no board is used. "closed": looking for it. "released": port given back until attached.
export type BoardState = "none" | "closed" | "open" | "released";

export interface UsageWindow { pct: number; min: number }   // percent used, minutes until the reset
export type UsageId = "5h" | "7d";

// What the board answered to the protocol question after the port opened (daemon/src/hello.ts).
// ok: same protocol. board-older / app-older: the numbers differ. no-answer: firmware from
// before the question existed (or not a smolino board). unknown / asking: not known (yet).
export type HelloStatus = "unknown" | "asking" | "ok" | "board-older" | "app-older" | "no-answer";
// elf: the build id the board gave (contract U1), null from firmware before U1.
export interface BoardHello { status: HelloStatus; protocol: number | null; firmware: string | null; elf: string | null }
export const APP_LINE_PROTOCOL = 2;      // daemon/src/hello.ts LINE_PROTOCOL (test/status-text.test.ts compares)

// The board's sound (daemon/src/pro/sound.ts SoundView; the free edition keeps NO_STATE's).
// volume and boardMuted are what the board last said (null: not known); muted and quiet are the
// settings kept on this computer.
// Minutes of the day, 0..1439; from > to goes over midnight.
export interface QuietHours { from: number; to: number }
export interface SoundState {
  supported: boolean;          // the connected board has sound settings (firmware with "snd=1")
  volume: number | null;
  boardMuted: boolean | null;
  muted: boolean;
  quiet: QuietHours | null;
  quietNow: boolean;
}
// The user's sounds (contract SF): MP3 files kept on this computer, one chosen per scene, sent
// to the board as one pack (daemon/src/pro/sfx/, paid edition). loaded: what each scene plays
// on the board as it last reported - file: the user's sound, builtin: the board's own, bad: a file that did
// not decode there; null: not reported since the board connected.
export const SFX_SLOT_NAMES = ["done", "permission", "notify"] as const;
export type SfxSlotName = (typeof SFX_SLOT_NAMES)[number];
export type SfxLoaded = "file" | "builtin" | "bad";
export interface SfxState { supported: boolean; loaded: Record<SfxSlotName, SfxLoaded> | null }

// Contract BL3/BL4 (docs/decisions/0009 §7): Bluetooth. link: what the board is reached over
// now (USB first). available: this computer can use it (macOS). paired: a board was paired here.
// state: the Bluetooth link (off while USB is used or nothing is paired). pairing: under way.
// board: the board's own Bluetooth as its hello said (0 none, 1 off, 2 on; null: not known).
export type ActiveLink = "usb" | "ble" | null;
export interface BleInfo {
  available: boolean; paired: boolean; state: "off" | "closed" | "open"; pairing: boolean; board: number | null;
}
// Contract BA (docs/decisions/0011): the board's battery as the board in use last reported it
// (daemon/src/pro/battery.ts). pct: null when the board does not know; charging: false then.
export interface BatteryInfo { pct: number | null; charging: boolean }
// Contract F1: ble, battery, sound and sfx are filled by the paid edition only (shared/pro/api.ts
// ProStatePart); the free edition's are NO_STATE's (nothing available, nothing supported).
export interface AppState {
  daemon: DaemonStatus;
  board: BoardState;
  link: ActiveLink;
  ble: BleInfo;
  battery: BatteryInfo | null;    // contract BA: null while nothing (fresh) was reported
  hello: BoardHello;
  sound: SoundState;
  sfx: SfxState;
  transferring: boolean;          // a pet is being sent to the board
  flashing: boolean;              // firmware is being written (contract U2): the port is the writer's
  sessions: { total: number; running: number; waiting: number; completed: boolean };
  usage: Partial<Record<UsageId, UsageWindow>>;
  // Contract Q: when the usage numbers last arrived (epoch ms; null when not known, e.g. a
  // usage file from before contract Q), and whether the board has the usage screen (its
  // hello answered "use=1" or more).
  usageReadAt: number | null;
  usageScreen: boolean;
  // Contract I18N: the user's choice ("auto": the system's languages) and the language it gives.
  lang: AppLang;
  // Contract F2: a lock the edition may put on the whole app; null: none (the free edition).
  gate: GateState | null;
}
export interface AppLang { setting: LangSetting; lang: Lang }
// locked: the app shows only the edition's gate page and does not reach the board. id: a short
// name the edition shows for this install (null: none). note: a sentence for the gate page, in
// the app's language (null: none). busy: a request of the gate is under way.
export interface GateState { locked: boolean; id: string | null; note: string | null; busy: boolean }

export const NO_STATE: AppState = {
  daemon: "failed", board: "none", hello: { status: "unknown", protocol: null, firmware: null, elf: null }, transferring: false, flashing: false,
  link: null, ble: { available: false, paired: false, state: "off", pairing: false, board: null }, battery: null,
  sound: { supported: false, volume: null, boardMuted: null, muted: false, quiet: null, quietNow: false },
  sfx: { supported: false, loaded: null },
  sessions: { total: 0, running: 0, waiting: 0, completed: false }, usage: {},
  usageReadAt: null, usageScreen: false,
  lang: { setting: "auto", lang: "en" },
  gate: null,
};

// ---- Requests from the page (ipcRenderer.invoke) and events to it --------------------------
// The complete list. The preload script exposes one function per entry and nothing generic;
// main/ipc.ts answers exactly these and checks every argument.
// Contract F1 (docs/decisions/0012): the paid edition adds its own list to these, with its own
// preload script; this is the free edition's whole list.
export const INVOKE_CHANNELS = [
  "state:get", "board:release", "board:attach",
  "login:get", "login:set",
  "claude:scan", "claude:plan", "claude:apply",
  "firmware:check", "firmware:write", "firmware:install", "firmware:backups", "firmware:restore",
  "lang:set",
] as const;
export type InvokeChannel = (typeof INVOKE_CHANNELS)[number];
export const EVENT_CHANNELS = ["state:changed", "firmware:progress"] as const;
export type EventChannel = (typeof EVENT_CHANNELS)[number];

// "transferring": refused, a pet is being sent. "none": there is no board link to release.
export type ReleaseResult = "released" | "transferring" | "none";

// Open at login. available false: this is a development run, where the option does nothing.
export interface LoginStatus { available: boolean; enabled: boolean }

// ---- Claude Code connection (daemon/src/claude) ---------------------------------------------
export type ClaudeAction = "install" | "remove";
export type ClaudeChange =
  | { kind: "add-hook" | "remove-hook"; event: string; matcher: string; command: string }
  | { kind: "set-statusline" | "remove-statusline"; command: string };

// One Claude Code config folder. source: where it was found (env: CLAUDE_CONFIG_DIR of this
// app's process; default: ~/.claude; scan: a ~/.claude-* folder).
export type ClaudeFolder = { dir: string; file: string; source: "env" | "default" | "scan" } & (
  | { state: "problem"; problem: string }               // the file cannot be handled; nothing is offered
  | {
      state: "ok" | "no-file";
      hooks: "installed" | "update" | "absent";
      statusLine: "installed" | "update" | "other" | "none";   // other: someone else's, left alone
      ourHooks: number; otherHooks: number;
      // What an install into this folder runs the hooks with: a Node on this machine (the
      // one its smolino entries already name, if there is one) or the app itself.
      runtime: { kind: "node" | "electron"; path: string };
    }
);
export interface ClaudeScan { folders: ClaudeFolder[] }

// token null: nothing to change. Otherwise the token is what claude:apply takes.
export type ClaudePlan =
  | { ok: false; problem: string }
  | {
      ok: true; token: string | null; file: string; action: ClaudeAction; changes: ClaudeChange[];
      reformats: boolean;          // the file's spacing will change (its content will not)
      hadFile: boolean;            // false: the file will be created, there is nothing to back up
      otherHooks: number;          // hook entries of other tools, all left as they are
      foreignStatusLine: boolean;  // a status line that is not smolino's is set and stays
    };
export type ClaudeApplied =
  | { ok: true; file: string; backup: string | null }
  | { ok: false; problem: string; backup: string | null };   // backup: where the old content is, if saved

// Firmware check (contract U1): the board's firmware next to the one this app carries
// (shared/fw-compare.ts). Contract U2: whether the app may write its image now, and if not why.
//   check-mode: a self-check run (SMOLINO_APP_CHECK) never writes. no-manifest / no-image: the
//   app carries no usable image. no-daemon: this app's daemon does not hold the port.
//   no-board: the board is not connected. not-smolino: the connected device has not answered
//   smolino's hello (another ESP32-S3 has the same USB ids). transferring: a pet or sounds are
//   being sent. flashing: a write is under way. closing: the app is quitting.
//   edition: the free edition does not write over Smolino firmware (contract F1, F1-H5).
export type WriteBlock =
  | "check-mode" | "closing" | "no-manifest" | "no-image" | "edition" | "no-daemon" | "no-board" | "not-smolino" | "transferring"
  | "flashing";
// Contract U3: why "first install" is off. The same reasons as above, except that it is for a
// device that does NOT answer smolino's hello:
//   is-smolino: the board answers as smolino (an update, not an install). asking: its answer is
//   not known yet.
export type InstallBlock = Exclude<WriteBlock, "not-smolino" | "edition"> | "is-smolino" | "asking";
export interface UpdateCheck {
  canWrite: boolean;
  block: WriteBlock | null;           // null exactly when canWrite
  canInstall: boolean;
  installBlock: InstallBlock | null;  // null exactly when canInstall
  verdict: FwVerdict;
  bundled: { tag: string; elf: string; commit: string; dirty: boolean; built: string } | null;
  board: { tag: string | null; elf: string | null } | null;
}

// A firmware write (contract U2, main/updater.ts) as the page hears it. The last event of a
// write is "done" or "error"; firmware:write resolves with it.
// A first install (contract U3, firmware:install) sends the same events, plus the backup stage.
//   stage: where the write is (release: the daemon lets the port go; connect: the board's ROM
//          loader; check: read-only layout checks; backup: reading the whole board (install
//          only); write; reset: the board restarts; reconnect: waiting for the board's answer)
//   progress: of the stage shown last (backup or write)
//   done:  written and MD5-checked; build: what the board answered afterwards; backup: where
//          the read of the whole board was saved (install with a backup only)
//   error: wrote false means nothing was written (the old firmware is still there)
//          install: "layout" = not a board this app installs on (see installRefusal)
export type FirmwareStage = "release" | "connect" | "check" | "backup" | "write" | "reset" | "reconnect";
export type FirmwareFailure =
  | "blocked" | "cancelled" | "busy" | "no-board" | "many-boards" | "image"
  | "connect" | "chip" | "stub" | "layout" | "backup" | "write" | "reset";
// Why a first install refused the board after reading it (daemon/src/flash/preflight.ts InstallVerdict).
export type InstallRefusal = "flash-size" | "psram" | "partitions" | "secure-boot" | "encryption" | "secure-download" | "unknown";
// Contract R (restore, firmware:restore): why a restore refused the board after reading it
// (preflight.ts RestoreVerdict). board: not the board the backup was read from. A restore sends
// the same events with mode "restore"; "image" then means the backup file is missing, changed or
// not listed any more (nothing written).
export type RestoreRefusal = "flash-size" | "psram" | "board" | "secure-boot" | "encryption" | "secure-download" | "unknown";
// A backup the app may restore (main/backup.ts listBackupsIn): its name (the only thing the page
// sends back), when it was made, and whether it was read in a recovery install.
export interface BoardBackup { name: string; made: string; recovering: boolean }
export type FirmwareEvent =
  | { fw: "stage"; stage: FirmwareStage }
  | { fw: "progress"; written: number; total: number }
  // backup (contract U3): the saved whole-board backup's full path, on every result after it was
  // saved (done and error alike). Only the page shows it; the log keeps the file name only.
  // recovering: that backup was read in a recovery install, so it is not the board as shipped.
  | { fw: "done"; ms: number; build: "same" | "different" | "unknown"; backup?: string; recovering?: true; mode?: "install" | "restore" }
  | {
    fw: "error"; failure: FirmwareFailure; wrote: boolean; install?: InstallRefusal; restore?: RestoreRefusal;
    mode?: "install" | "restore"; backup?: string; recovering?: true;
  };

// window.smolino in the page (built by src/preload/index.cjs; the paid edition's
// src/preload/pro.cjs adds shared/pro/api.ts ProApi).
export interface SmolinoApi {
  getState(): Promise<AppState>;
  onState(fn: (s: AppState) => void): () => void;      // returns "stop listening"
  releaseBoard(): Promise<ReleaseResult>;
  attachBoard(): Promise<void>;
  getLogin(): Promise<LoginStatus>;
  setLogin(on: boolean): Promise<LoginStatus>;        // resolves with the status read back
  // Contract I18N: "auto", "ko", "en", "ja" or "zh"; resolves with the language now in use.
  setLanguage(setting: LangSetting): Promise<AppLang>;
  scanClaude(): Promise<ClaudeScan>;
  planClaude(dir: string, action: ClaudeAction): Promise<ClaudePlan>;   // dir: one from scanClaude()
  applyClaude(token: string): Promise<ClaudeApplied>; // the main process asks the user before it writes
  checkFirmware(): Promise<UpdateCheck>;
  // The main process asks the user first (a dialog of its own); resolves with the last event.
  writeFirmware(): Promise<FirmwareEvent>;
  // Contract U3: the first install, for a board that does not answer as smolino. The main
  // process asks the user first (with the backup choice); resolves with the last event.
  installFirmware(): Promise<FirmwareEvent>;
  // Contract R: the backups that may be restored, newest first; restoring one by its listed name
  // (the main process asks the user first; only onto the board it was read from).
  listBackups(): Promise<BoardBackup[]>;
  restoreFirmware(name: string): Promise<FirmwareEvent>;
  onFirmwareProgress(fn: (e: FirmwareEvent) => void): () => void;
}
