// smolino menu-bar app, main process (P4 contract, 2026-11-14).
//
// It runs the smolino daemon (daemon/src: hook socket, serial link, state, usage) inside this
// process, unchanged, and shows what the daemon knows. Contract F1 (docs/decisions/0012): the
// paid edition's part (pets, sounds, Bluetooth, the firmware update) is "#app-extras"
// (extras.ts). Nothing here listens on a network
// port. No `await` at the top level: Electron holds back `ready` until this module has loaded.
//
// Environment (development):
//   SMOLINO_APP_PORT     "none": no board; a device path: that port; unset: find the board
//   SMOLINO_APP_CLAUDE_HOME  look for Claude Code config folders under this folder instead of
//                        the home folder, and ignore CLAUDE_CONFIG_DIR (a made-up home to try
//                        the "Claude Code 연결" page on)
//   SMOLINO_APP_CHECK    "1": start, print one JSON line about what works, quit; such a run
//                        never writes firmware (contract U2: the write is refused in updater.ts)
//   SMOLINO_APP_SHOT     with CHECK: also save a picture of the window to this .png path
//   SMOLINO_APP_PAGE     with CHECK: press the side-list button with this label first
//   SMOLINO_APP_PRESS    with CHECK: then press the first page button with this exact label
//                        (used for the read-only previews; the write buttons open a dialog
//                        of this process, which the check cannot answer)
import { app, dialog, ipcMain, session } from "electron";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createAppExtras } from "#app-extras";
import { logTime, startDaemon, type Daemon } from "../../../daemon/src/main.ts";
import { nodeCandidates } from "../../../daemon/src/claude/folders.ts";
import type { CommandSource } from "../../../daemon/src/claude/plan.ts";
import { smolinoHome } from "../../../daemon/src/config.ts";
import { findBoardPort } from "../../../daemon/src/serial.ts";
import { installFirst, listBoardPorts, restoreBackup, writeApp } from "../../../daemon/src/flash/flasher.ts";
import { setLangSource } from "../../../daemon/src/i18n/index.ts";
import {
  INVOKE_CHANNELS, NO_STATE, type AppLang, type AppState, type DaemonStatus, type EventChannel, type FirmwareEvent,
  type ReleaseResult,
} from "../shared/api.ts";
import { ClaudeConnect } from "./claude.ts";
import type { AppCore } from "./extras.ts";
import { createHandlers, registerIpc } from "./ipc.ts";
import { loginStatus, setLogin } from "./login.ts";
import { createTray, type AppTray } from "./tray.ts";
import { setLang as setAppLang, t, type LangSetting } from "../shared/i18n/index.ts";
import { langState, readLangSetting, writeLangSetting } from "./lang.ts";
import { listBackupsIn, readBackupIn, saveBackupIn } from "./backup.ts";
import { backupTimeText, firmwareEventForLog } from "../shared/fw-compare.ts";
import { createUpdater, type BoardPort, type ConfirmInfo, type InstallConfirmInfo, type RestoreConfirmInfo } from "./updater.ts";
import { isSettingsFrame, openSettings, pageBuilt, setEdition, settingsWindow } from "./windows.ts";

const log = (m: string): void => { process.stderr.write(`${logTime()} [smolino-app] ${m}\n`); };

// "other-daemon": the socket belongs to a daemon started from a terminal; this app then
// only says so and does not take the port or the socket away from it.
let daemon: Daemon | undefined;
let daemonStatus: DaemonStatus = "failed";
let tray: AppTray | undefined;

// Contract U2: the board for a write. SMOLINO_APP_PORT "none" never gets here (no board link);
// a device path set there is used as it is (development); otherwise exactly one device with
// the board's USB ids.
async function boardPort(): Promise<BoardPort> {
  const env = process.env.SMOLINO_APP_PORT;
  if (env !== undefined && env.length > 0 && env !== "none") return { path: env };
  const ports = await listBoardPorts().catch(() => []);
  if (ports.length === 0) return { problem: "none" };
  if (ports.length > 1) return { problem: "many" };
  return { path: ports[0]! };
}

// Contract I18N (docs/decisions/0010): the language of the menu, the dialogs and the page, and
// of the daemon's messages (its pet worker included). Set from ~/.smolino/lang.json and the
// system's languages once the app is ready, and again when the page changes it.
let lang: AppLang = { setting: "auto", lang: "en" };
setLangSource(() => lang.lang);
function applyLang(setting: LangSetting): void {
  lang = langState(setting, app.getPreferredSystemLanguages());
  setAppLang(lang.lang);
}
function setLanguage(setting: LangSetting): AppLang {
  try {
    writeLangSetting(setting);
  } catch (e) {
    log(`language not saved: ${(e as Error).message}`);   // used for this run anyway
  }
  applyLang(setting);
  log(`language: ${lang.setting} -> ${lang.lang}`);
  stateChanged();
  return { ...lang };
}

// The last word before a write: a dialog of this process, not of the page.
async function confirmWrite(c: ConfirmInfo): Promise<boolean> {
  const lines = [
    t("dlg.write.boardLine", { board: c.board?.tag ?? t("common.unknown"), fw: c.bundled.tag }),
    "",
    t("dlg.write.appOnly"),
    t("dlg.keepPlugged"),
  ];
  if (c.verdict.kind === "board-newer") lines.push("", t("dlg.write.boardNewer"));
  if (c.verdict.kind === "same") lines.push("", t("dlg.write.same"));
  if (c.verdict.kind === "different") lines.push("", t("dlg.write.different"));
  if (c.recovering) lines.push("", t("dlg.write.recovering"));
  const options = {
    type: "question" as const, buttons: [t("common.cancel"), t("dlg.write.button")], defaultId: 0, cancelId: 0,
    message: t("dlg.write.message"), detail: lines.join("\n"),
  };
  const w = settingsWindow();
  const r = w === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(w, options);
  return r.response === 1;
}

// Contract U3: the last word before a first install, with the backup choice (ticked by default).
async function confirmInstall(c: InstallConfirmInfo): Promise<{ ok: boolean; backup: boolean }> {
  const lines = [
    t("dlg.install.fwLine", { fw: c.bundled.tag }),
    "",
    t("dlg.install.erases"),
    t("dlg.install.onlyFactory"),
    t("dlg.keepPlugged"),
  ];
  if (c.recovering) lines.push("", t("dlg.install.recovering"));
  const options = {
    type: "warning" as const, buttons: [t("common.cancel"), t("dlg.install.button")], defaultId: 0, cancelId: 0,
    message: t("dlg.install.message"), detail: lines.join("\n"),
    checkboxLabel: t("dlg.install.backupBox"), checkboxChecked: true,
  };
  const w = settingsWindow();
  const r = w === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(w, options);
  return { ok: r.response === 1, backup: r.checkboxChecked };
}

// Contract U3: the read of the whole board, under ~/.smolino/backup (or SMOLINO_HOME); see backup.ts.
// Contract R: with its note (the board id is kept there, never logged).
async function saveBackup(bytes: Uint8Array, meta: { board: string; recovering: boolean }): Promise<string> {
  const file = saveBackupIn(smolinoHome(), bytes, meta);
  log(`board backup saved: ${basename(file)}, ${bytes.length} bytes, sha256 ${createHash("sha256").update(bytes).digest("hex")}`);
  return file;
}

// Contract R: the last word before a restore.
async function confirmRestore(c: RestoreConfirmInfo): Promise<boolean> {
  const lines = [
    t("dlg.restore.backupLine", { time: backupTimeText(c.backup.made) }),
    "",
    t("dlg.restore.erases"),
    t("dlg.restore.onlySameBoard"),
    t("dlg.restore.duration"),
  ];
  if (c.backup.recovering) lines.push("", t("dlg.restore.recovering"));
  const options = {
    type: "warning" as const, buttons: [t("common.cancel"), t("dlg.restore.button")], defaultId: 0, cancelId: 0,
    message: t("dlg.restore.message"), detail: lines.join("\n"),
  };
  const w = settingsWindow();
  const r = w === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(w, options);
  return r.response === 1;
}

// The repository in development, the package's Resources folder once packaged (contract U4 S4).
const RESOURCES = app.isPackaged ? process.resourcesPath : join(import.meta.dirname, "..", "..", "..");
// Contract F1: the edition's part, made before the daemon starts (pro/entry.ts names the sprout
// frames there, as this file did before).
const core: AppCore = {
  daemon: () => daemon,
  flashing: () => updater.flashing,
  log,
  toPage: (channel, value) => { settingsWindow()?.webContents.send(channel, value); },
  stateChanged: () => stateChanged(),
  settingsWindow,
  resources: RESOURCES,
  mainUrl: import.meta.url,
  // Contract F2: the edition's gate opened (start) or closed (stop) while the app runs. A
  // firmware write under way ends first: the daemon is not stopped under it.
  startBridge: async () => {
    if (daemon !== undefined) return;
    await startOurDaemon();
    stateChanged();
  },
  stopBridge: async () => {
    await updater.idle();
    const d = daemon;
    if (d === undefined) return;
    daemon = undefined;
    daemonStatus = "failed";
    await d.stop();
    stateChanged();
  },
};
const x = createAppExtras(core);
setEdition(x.preload, x.name);
// Contract U1: the manifest tools/fw-manifest.mjs writes (app/dist/firmware, not committed);
// contract U2: the image next to it; contract U3: the install's other three files there too.
// Contract U4 S4: a packaged app has them in its resources folder (electron-builder
// extraResources, app/package.json "build"), outside app.asar.
// Contract F1: in development each edition reads its own folder (tools/fw-manifest.mjs).
const FW_DIR = app.isPackaged ? join(process.resourcesPath, "firmware") : join(import.meta.dirname, "..", "..", "dist", x.devFirmwareDir);
const updater = createUpdater(join(FW_DIR, "manifest.json"), join(FW_DIR, "firmware.bin"), {
  checkMode: process.env.SMOLINO_APP_CHECK === "1",
  // Contract F1 (F1-H5): the free edition never writes over Smolino firmware.
  updates: x.updates,
  // Contract BL4: firmware goes over USB only. A board reached over Bluetooth is "closed" here
  // (not on USB), so the firmware page says the board is not connected instead of trying.
  link: () => {
    const d = daemon?.state();
    return { daemon: daemonStatus, board: d?.link === "ble" ? "closed" : d?.board ?? "none", transferring: d?.transferring ?? false };
  },
  hello: () => daemon?.state().hello ?? null,
  releaseBoard: async () => {
    const r = await (daemon?.releaseBoard() ?? Promise.resolve<ReleaseResult>("none"));
    log(`board release for a firmware write: ${r}`);
    return r;
  },
  attachBoard: () => { daemon?.attachBoard(); },
  boardPort,
  confirm: confirmWrite,
  writeApp: (req) => writeApp(req),
  confirmInstall,
  installFirst: (req) => installFirst(req),
  saveBackup,
  listBackups: () => listBackupsIn(smolinoHome()),
  readBackup: (name) => readBackupIn(smolinoHome(), name),
  confirmRestore,
  restoreBackup: (req) => restoreBackup(req),
  log,
  changed: () => stateChanged(),
});

// The events go to the page as they are; the log gets them without the backup's folder.
function firmwareEvents(what: string): (e: FirmwareEvent) => void {
  return (e) => {
    // The page gets the backup's full path; the log keeps its file name only (no home path).
    if (e.fw !== "progress") log(`${what}: ${JSON.stringify(firmwareEventForLog(e))}`);
    toPage("firmware:progress", e);
  };
}
function writeFirmware(): Promise<FirmwareEvent> {
  return updater.write(firmwareEvents("firmware write"));
}
function installFirmware(): Promise<FirmwareEvent> {
  return updater.install(firmwareEvents("firmware install"));
}
// Contract R: ipc.ts has already checked that the name is one updater.backups() lists.
function restoreFirmware(name: string): Promise<FirmwareEvent> {
  return updater.restore(name, firmwareEvents("firmware restore"));
}

// The daemon's state as the menu and the page get it. The snapshot's `msg` (it can hold a
// tool name) is not passed on: nothing here shows it.
function appState(): AppState {
  const d = daemon?.state();
  if (d === undefined) return { ...NO_STATE, daemon: daemonStatus, flashing: updater.flashing, lang: { ...lang }, ...x.baseState() };
  const { total, running, waiting, completed } = d.snapshot;
  const { status, protocol, firmware, elf } = d.hello;
  // Contract F1: ble, battery, sound and sfx are the paid edition's (x.state); NO_STATE's otherwise.
  return {
    ...NO_STATE,
    daemon: daemonStatus, board: d.board, hello: { status, protocol, firmware, elf }, transferring: d.transferring,
    flashing: updater.flashing,
    link: d.link,
    ...x.state(d),
    sessions: { total, running, waiting, completed }, usage: { ...d.usage },
    usageReadAt: d.usageReadAt ?? null, usageScreen: (d.hello.use ?? 0) >= 1,
    lang: { ...lang },
    ...x.baseState(),
  };
}

// Sends an event to the settings page, if the window is open.
function toPage(channel: EventChannel, value: unknown): void {
  settingsWindow()?.webContents.send(channel, value);
}

// The board's hello answer, logged when it changes: the page shows plain words only, the
// protocol numbers and the build id (elf=) are here (board checks compare elf with the manifest).
let helloLogged = "";
function logHello(): void {
  const h = daemon?.state().hello;
  if (h === undefined) return;
  const line = `${h.status} protocol=${h.protocol ?? "-"} tag=${h.firmware ?? "-"} elf=${h.elf ?? "-"} ble=${h.ble ?? "-"} link=${daemon?.state().link ?? "-"}`;
  if (line === helloLogged) return;
  helloLogged = line;
  log(`board hello: ${line}`);
}

function stateChanged(): void {
  logHello();
  const s = appState();
  tray?.update(s);
  toPage("state:changed", s);
}

// Release: gives the serial port back so `pio run -t upload` or `pio device monitor` can open
// it. Refused by the daemon while a pet is being sent; the menu row is disabled then.
// While firmware is written the port is the writer's: these do nothing then (release answers
// "released": the port is let go already, to the writer).
async function releaseBoard(): Promise<ReleaseResult> {
  if (updater.flashing) return "released";
  const r = await (daemon?.releaseBoard() ?? Promise.resolve<ReleaseResult>("none"));
  log(`board release: ${r}`);
  stateChanged();
  return r;
}
function attachBoard(): void {
  if (updater.flashing) {
    log("board attach refused: firmware is being written");
    return;
  }
  daemon?.attachBoard();
  stateChanged();
}

async function startOurDaemon(): Promise<void> {
  const env = process.env.SMOLINO_APP_PORT;
  const port = env === "none" ? undefined : env !== undefined && env.length > 0 ? env : findBoardPort;
  try {
    // Contract F1: the edition's options (the paid one's Bluetooth, contract BL3).
    daemon = await startDaemon({ ...(port === undefined ? {} : { port }), ...x.daemonOptions(env), log, lang: () => lang.lang });
    daemonStatus = "running";
    daemon.subscribe(stateChanged);
  } catch (e) {
    const msg = (e as Error).message;
    daemonStatus = msg.startsWith("another daemon is listening") ? "other-daemon" : "failed";
    log(`daemon not started: ${msg}`);
  }
}

// What runs smolino's hook and status line scripts in the commands written to Claude Code's
// settings. The commands themselves are built in one place, daemon/src/claude/plan.ts.
//   packaged app: the app's own executable as Node (ELECTRON_RUN_AS_NODE=1); no Node needed
//   development:  the node a folder's smolino entries already name, if it is there; else
//                 the first Node >= 26 among Homebrew's fixed paths and then PATH (a fixed
//                 path first: it survives a Node upgrade, a version manager's does not);
//                 else this Electron binary
// Start time of the Electron form was measured against HOOK_DEADLINE_MS in step 2.
const MIN_NODE_MAJOR = 26;      // daemon/package.json engines
let source: CommandSource | undefined;
function commandSource(inUse?: string): CommandSource {
  // Development: a settings file whose smolino entries already name a `node` that is there
  // keeps it (it is not run here; Claude Code has been running it).
  if (!app.isPackaged && inUse !== undefined && basename(inUse) === "node") {
    try {
      accessSync(inUse, constants.X_OK);
      return { runtime: { kind: "node", node: inUse }, root: join(import.meta.dirname, "..", "..", "..") };
    } catch { /* gone: fall back to the default below */ }
  }
  if (source !== undefined) return source;
  if (app.isPackaged) {
    // The bundled scripts (contract U4 S3); where they sit in the package is step S4.
    return (source = { runtime: { kind: "electron", exe: app.getPath("exe") }, root: process.resourcesPath, scripts: "bundle" });
  }
  const root = join(import.meta.dirname, "..", "..", "..");
  const usable = nodeCandidates().find((node) => {
    try {
      return Number(execFileSync(node, ["-p", "process.versions.node"], { timeout: 3_000, encoding: "utf8" }).split(".")[0]) >= MIN_NODE_MAJOR;
    } catch {
      return false;       // not a working node
    }
  });
  return (source = usable !== undefined ? { runtime: { kind: "node", node: usable }, root } : { runtime: { kind: "electron", exe: process.execPath }, root });
}

const claudeHome = process.env.SMOLINO_APP_CLAUDE_HOME;
const claude = new ClaudeConnect({
  source: (inUse) => commandSource(inUse),
  // Contract U4 S4: a packaged app installs hooks that name its own path, so it must be where
  // it stays: refused outside /Applications (macOS only API). Removing is always allowed.
  installRefused: () =>
    app.isPackaged && process.platform === "darwin" && !app.isInApplicationsFolder() ? "not-in-applications" : null,
  ...(claudeHome !== undefined && claudeHome.length > 0 ? { env: {}, home: claudeHome } : {}),
  // The last word before a settings file is written: a dialog of this process, not of the page.
  confirm: async ({ file, action, adds, removes }) => {
    const options = {
      type: "question" as const,
      buttons: [t("common.cancel"), t(action === "install" ? "dlg.claude.installButton" : "dlg.claude.removeButton")],
      defaultId: 0, cancelId: 0,
      message: t(action === "install" ? "dlg.claude.installMessage" : "dlg.claude.removeMessage"),
      detail: t("dlg.claude.detail", { file, adds, removes }),
    };
    const w = settingsWindow();
    const r = w === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(w, options);
    return r.response === 1;
  },
  // Contract CR: at start, entries that run a script file that is gone. Asked here, never by the page.
  confirmRepair: async ({ folders }) => {
    // The paths come from the settings files: a few per folder are enough to see the cause.
    const few = (xs: string[]): string[] => (xs.length > 4 ? [...xs.slice(0, 4), `… (+${xs.length - 4})`] : xs);
    const list = folders.map((f) => `${f.file}\n  ${few(f.missing).join("\n  ")}`).join("\n\n");
    if (process.platform === "darwin") app.focus({ steal: true });     // a menu-bar app: bring the dialog forward
    const r = await dialog.showMessageBox({
      type: "question",
      buttons: [t("dlg.claudeRepair.later"), t("dlg.claudeRepair.button")],
      // "Later" is the default like every other write dialog: it comes up unasked at start and
      // takes focus, so an Enter typed for another app must not write (dist review 2026-12-09).
      defaultId: 0, cancelId: 0,
      message: t("dlg.claudeRepair.message"),
      detail: t("dlg.claudeRepair.detail", { list }),
    });
    return r.response === 1;
  },
});

async function repairClaudeHooks(): Promise<void> {
  if (!app.isPackaged) return;       // development installs name the source folder; nothing moves
  try {
    const r = await claude.repair();
    if (r.kind === "declined") log(`claude hooks: repair declined for ${r.folders.length} folder(s)`);
    if (r.kind === "done") {
      for (const x of r.results) log(`claude hooks: repair ${x.ok ? "written" : `failed (${x.problem})`}: ${basename(join(x.file, ".."))}`);
    }
  } catch (e) {
    log(`claude hooks: repair check failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function selfCheck(): Promise<void> {
  const w = openSettings();
  const loaded = await new Promise<boolean>((resolve) => {
    w.webContents.once("did-finish-load", () => resolve(true));
    w.webContents.once("did-fail-load", () => resolve(false));
    setTimeout(() => resolve(false), 8_000);
  });
  const page = loaded
    ? await w.webContents.executeJavaScript(
        `(async () => ({
          rootChildren: document.getElementById("root").childElementCount,
          node: typeof process !== "undefined" || typeof require !== "undefined",
          api: Object.keys(window.smolino ?? {}).sort(),
          state: await window.smolino.getState(),
          text: await (async () => {
            const wanted = ${JSON.stringify(process.env.SMOLINO_APP_PAGE ?? "")};
            await new Promise((r) => setTimeout(r, 300));
            for (const b of document.querySelectorAll("button.nav")) if (b.textContent === wanted) b.click();
            await new Promise((r) => setTimeout(r, 700));
            const press = ${JSON.stringify(process.env.SMOLINO_APP_PRESS ?? "")};
            const b = press === "" ? undefined : [...document.querySelectorAll("main button")].find((x) => x.textContent === press && !x.disabled);
            if (b !== undefined) { b.click(); await new Promise((r) => setTimeout(r, 700)); }
            return document.body.innerText.slice(0, 3000);
          })(),
        }))()`)
    : null;
  const shot = process.env.SMOLINO_APP_SHOT;
  if (loaded && shot !== undefined && shot.endsWith(".png")) writeFileSync(shot, (await w.webContents.capturePage()).toPNG());
  // Contract U4 S4 T6: the settings window's security settings as the window got them
  // (getLastWebPreferences is not in electron.d.ts and does not report devTools). DevTools by
  // what they do: "If it is set to `false`, can not use
  // `BrowserWindow.webContents.openDevTools()` to open DevTools." (electron.d.ts
  // WebPreferences.devTools); tried only in a packaged app, where they must stay closed.
  const p = w.webContents.getLastWebPreferences() ?? {};
  let devToolsOpened: boolean | null = null;
  if (app.isPackaged) {
    w.webContents.openDevTools({ mode: "detach", activate: false });
    await new Promise((r) => setTimeout(r, 500));
    devToolsOpened = w.webContents.isDevToolsOpened();
  }
  const prefs = { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, webSecurity: p.webSecurity, devToolsOpened };
  process.stdout.write(JSON.stringify({ state: appState(), tray: tray !== undefined, loaded, page, prefs, packaged: app.isPackaged }) + "\n");
  app.quit();
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on("second-instance", () => { openSettings(); });
  // A menu-bar app: closing the window does not end it.
  app.on("window-all-closed", () => {});

  let quitting = false;
  // Every quit request is held here (a second one too, e.g. from the OS during a write); the
  // app leaves only by app.exit(), which does not emit before-quit.
  app.on("before-quit", (e) => {
    e.preventDefault();
    if (quitting) return;
    quitting = true;
    // A firmware write is not cut off by a quit (contract U2): no new one starts, and one
    // under way (also one whose dialog is open) ends first. There is no time limit here:
    // esptool-js limits each command, not the whole write (lib/esploader.js:118-124).
    updater.close();
    void updater.idle().then(() => {
      setTimeout(() => app.exit(0), 2_000).unref();
      // The shutdown heartbeat goes out and the port and socket are closed before the exit.
      return Promise.all([daemon?.stop(), x.close()]);
    }).finally(() => app.exit(0));
  });

  void app.whenReady().then(async () => {
    // The page asks for no camera, microphone, location, notifications, ...: all refused.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    applyLang(readLangSetting());
    log(`language: ${lang.setting} -> ${lang.lang}`);
    if (!pageBuilt()) log("the settings page is not built (run: npm run build)");
    app.dock?.hide();     // menu bar only: no Dock icon, no app menu
    // Contract F2: while the edition's gate is closed, no board link (x.started() opens it later).
    if (x.ready()) await startOurDaemon();
    tray = createTray({
      openSettings: () => { openSettings(); },
      board: (action) => { if (action === "attach") attachBoard(); else void releaseBoard(); },
      quit: () => app.quit(),
    }, x.name, x.tray());
    registerIpc(ipcMain, {
      ...createHandlers({
        state: appState, releaseBoard, attachBoard,
        login: () => loginStatus(app), setLogin: (on) => setLogin(app, on), setLanguage,
        claudeScan: () => claude.scan(), claudeFolders: () => claude.folders,
        claudePlan: (dir, action) => claude.plan(dir, action), claudeApply: (token) => claude.apply(token),
        checkFirmware: () => updater.check(daemon?.state().hello ?? null), writeFirmware, installFirmware,
        backups: () => updater.backups(), restoreFirmware,
      }),
      ...x.handlers(),
    }, (e) => isSettingsFrame(e.senderFrame), [...INVOKE_CHANNELS, ...x.channels]);
    stateChanged();
    x.started();
    if (process.env.SMOLINO_APP_CHECK === "1") await selfCheck();
    else if (x.ready()) void repairClaudeHooks();
  });
}
