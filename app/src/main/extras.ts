// What the paid edition adds to the app's main process (contract F1, docs/decisions/0012). The
// app imports "#app-extras" (app/package.json "imports"): extras-none.ts in the free edition,
// pro/entry.ts with the "smolino-pro" condition (vite.main.config.ts --mode main-pro; tests:
// node --conditions=smolino-pro). Types only.
import type { BrowserWindow } from "electron";
import type { Daemon, DaemonOptions, DaemonState } from "../../../daemon/src/main.ts";
import type { AppState } from "../shared/api.ts";
import type { Handler } from "./ipc.ts";
import type { TrayExtras } from "./tray.ts";

// What the extras may use of the app (index.ts gives the real ones to createAppExtras(core),
// before the daemon starts).
export interface AppCore {
  daemon(): Daemon | undefined;
  flashing(): boolean;                     // a firmware write holds the port
  log(m: string): void;
  toPage(channel: string, value: unknown): void;
  stateChanged(): void;
  settingsWindow(): BrowserWindow | undefined;
  resources: string;                       // the repository (development) or the package's Resources folder
  mainUrl: string;                         // import.meta.url of index.ts (bundled: dist/main/index.mjs)
  // Contract F2: the board link (the daemon) started or stopped while the app runs, when the
  // edition's gate opens or closes. Starting a running one or stopping a stopped one does nothing.
  startBridge(): Promise<void>;
  stopBridge(): Promise<void>;
}

export interface AppExtras {
  preload: string;                         // the preload script's file name in src/preload (windows.ts)
  name: string;                            // the product's name: window title, menu-bar tooltip
  devFirmwareDir: string;                  // app/dist/<this> holds the edition's firmware in development
  // May the app write its firmware over the board's Smolino firmware (the update, contract U2)?
  // The free edition only installs first and restores (F1-H5).
  updates: boolean;
  // Extra daemon options for this run; portEnv: SMOLINO_APP_PORT.
  daemonOptions(portEnv: string | undefined): Partial<DaemonOptions>;
  // The state's parts the extras fill (shared/pro/api.ts ProStatePart); {} leaves NO_STATE's.
  state(d: DaemonState): Partial<AppState>;
  channels: readonly string[];             // requests added to INVOKE_CHANNELS
  handlers(): Record<string, Handler>;     // one per channel
  tray(): TrayExtras | undefined;
  close(): Promise<void>;                  // before the app exits
  // Contract F2: false while the edition's gate is closed: the app then starts no daemon and
  // repairs no Claude Code hooks, and the page shows only the gate (AppState.gate).
  ready(): boolean;
  // State parts that do not come from the daemon (AppState.gate), in every state.
  baseState(): Partial<AppState>;
  started(): void;                         // once, after the app is ready and the requests are registered
}
