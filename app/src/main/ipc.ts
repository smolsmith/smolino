// What the settings page may ask the main process to do: the fixed list in shared/api.ts
// (INVOKE_CHANNELS), one handler each, every argument checked here. The page is treated as
// untrusted input: it runs in a sandbox with no Node, but if it were ever made to run someone
// else's script, these handlers are all that script could reach.
//
// Rules: a request is answered only for the settings window's own top frame (`trusted`); a
// handler takes no file path from the page (the main process asks the user with a dialog or
// uses names it listed itself); unknown or extra arguments are refused, not ignored.
//
// No `electron` import (types only), so the tests run this file under plain Node.
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import {
  INVOKE_CHANNELS, type AppLang, type AppState, type BoardBackup, type ClaudeAction, type ClaudeApplied, type ClaudePlan, type ClaudeScan,
  type FirmwareEvent, type InvokeChannel, type LoginStatus, type ReleaseResult, type UpdateCheck,
} from "../shared/api.ts";
import { LANG_SETTINGS, type LangSetting } from "../../../daemon/src/i18n/core.ts";

export class IpcRefused extends Error {}

// What the handlers need from the rest of the app (index.ts provides the real ones). Contract F1:
// the paid edition's requests are pro/ipc.ts's, with the same rules.
export interface IpcDeps {
  state(): AppState;
  releaseBoard(): Promise<ReleaseResult>;
  attachBoard(): void;
  login(): LoginStatus;
  setLogin(on: boolean): LoginStatus;
  setLanguage(setting: LangSetting): AppLang;    // contract I18N: saves the choice, answers the language in use
  claudeScan(): ClaudeScan;
  claudeFolders(): readonly string[];            // config folders of the last scan
  claudePlan(dir: string, action: ClaudeAction): ClaudePlan;
  claudeApply(token: string): Promise<ClaudeApplied>;   // asks the user itself before writing
  checkFirmware(): Promise<UpdateCheck>;
  writeFirmware(): Promise<FirmwareEvent>;       // asks the user itself; the image is the app's own
  installFirmware(): Promise<FirmwareEvent>;     // contract U3: the same, for the first install
  backups(): BoardBackup[];                      // contract R: the backups that may be restored
  restoreFirmware(name: string): Promise<FirmwareEvent>;   // asks the user itself; name: one of backups()
}

export type Handler = (args: readonly unknown[]) => unknown;

export function noArgs(args: readonly unknown[]): void {
  if (args.length !== 0) throw new IpcRefused("this request takes no arguments");
}

export function boolArg(args: readonly unknown[]): boolean {
  if (args.length !== 1 || typeof args[0] !== "boolean") throw new IpcRefused("this request takes true or false");
  return args[0];
}

// A config folder (one this process listed in its last scan, compared as a string) and what
// to plan for it. Nothing here writes: the plan is only shown.
function claudePlanArgs(args: readonly unknown[], listed: readonly string[]): [string, ClaudeAction] {
  if (args.length !== 2) throw new IpcRefused("this request takes a folder and an action");
  const [dir, action] = args;
  if (typeof dir !== "string" || !listed.includes(dir)) throw new IpcRefused("not a listed config folder");
  if (action !== "install" && action !== "remove") throw new IpcRefused("not an action");
  return [dir, action];
}

// The token of the plan the page was shown (a UUID made by the main process).
function tokenArg(args: readonly unknown[]): string {
  if (args.length !== 1 || typeof args[0] !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(args[0])) {
    throw new IpcRefused("this request takes the token of a plan");
  }
  return args[0];
}

// Contract I18N: exactly one of the five language settings.
function langArg(args: readonly unknown[]): LangSetting {
  if (args.length !== 1) throw new IpcRefused("this request takes one language setting");
  const v = args[0];
  if (typeof v !== "string" || !(LANG_SETTINGS as readonly string[]).includes(v)) throw new IpcRefused("not a language setting");
  return v as LangSetting;
}

export function createHandlers(d: IpcDeps): Record<InvokeChannel, Handler> {
  return {
    "state:get": (a) => { noArgs(a); return d.state(); },
    "board:release": (a) => { noArgs(a); return d.releaseBoard(); },
    "board:attach": (a) => { noArgs(a); d.attachBoard(); },
    "login:get": (a) => { noArgs(a); return d.login(); },
    "login:set": (a) => d.setLogin(boolArg(a)),
    "claude:scan": (a) => { noArgs(a); return d.claudeScan(); },
    "claude:plan": (a) => d.claudePlan(...claudePlanArgs(a, d.claudeFolders())),
    "claude:apply": (a) => d.claudeApply(tokenArg(a)),
    "firmware:check": (a) => { noArgs(a); return d.checkFirmware(); },
    "firmware:write": (a) => { noArgs(a); return d.writeFirmware(); },
    "firmware:install": (a) => { noArgs(a); return d.installFirmware(); },
    "firmware:backups": (a) => { noArgs(a); return d.backups(); },
    // Contract R: one name, compared with the main process's own listing (never a path).
    "firmware:restore": (a) => {
      if (a.length !== 1) throw new IpcRefused("this request takes one backup name");
      const s = a[0];
      if (typeof s !== "string" || !d.backups().some((b) => b.name === s)) throw new IpcRefused("not a listed backup");
      return d.restoreFirmware(s);
    },
    "lang:set": (a) => d.setLanguage(langArg(a)),
  };
}

// Registers exactly `channels` (INVOKE_CHANNELS; the paid edition adds PRO_INVOKE_CHANNELS),
// with a handler each and no handler for anything else. `trusted` decides from the sending frame.
export function registerIpc(
  ipcMain: Pick<IpcMain, "handle">,
  handlers: Readonly<Record<string, Handler>>,
  trusted: (event: Pick<IpcMainInvokeEvent, "senderFrame">) => boolean,
  channels: readonly string[] = INVOKE_CHANNELS,
): void {
  const named = Object.keys(handlers);
  if (named.length !== channels.length || !channels.every((c) => Object.hasOwn(handlers, c))) {
    throw new Error("registerIpc: the handlers are not exactly the listed channels");
  }
  for (const channel of channels) {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      if (!trusted(event)) throw new IpcRefused("not the settings window");
      return handlers[channel]!(args);
    });
  }
}
