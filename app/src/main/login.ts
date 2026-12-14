// "Open at login" (P4 step 6). Electron registers the running app as a macOS login item
// (app.setLoginItemSettings). In a development run the running app is the Electron binary in
// node_modules, not smolino, so the option is offered only in a packaged app.
// Not established: how a packaged but unsigned app behaves as a login item (packaging is
// outside P4; to be checked when the app is packaged).
//
// No `electron` import (types only): the tests pass a stand-in for `app`.
import type { App } from "electron";
import type { LoginStatus } from "../shared/api.ts";

type LoginApp = Pick<App, "isPackaged" | "getLoginItemSettings" | "setLoginItemSettings">;

export function loginStatus(app: LoginApp): LoginStatus {
  if (!app.isPackaged) return { available: false, enabled: false };
  return { available: true, enabled: app.getLoginItemSettings().openAtLogin };
}

// Returns the status read back after the change, not the value asked for.
export function setLogin(app: LoginApp, on: boolean): LoginStatus {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on });
  return loginStatus(app);
}
