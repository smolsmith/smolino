// The settings window: the app's only window, made when asked for and closed like any window
// (the app stays in the menu bar).
//
// The page is our own built files (dist/renderer) and nothing else: no Node in the page,
// sandboxed, isolated from the preload script, no new windows, no navigation. What the page
// may ask the main process for is the fixed list in ipc.ts.
import { BrowserWindow, app, type WebFrameMain } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const APP_DIR = join(import.meta.dirname, "..", "..");
const PAGE = join(APP_DIR, "dist", "renderer", "index.html");
const PAGE_URL = pathToFileURL(PAGE).href;
// Contract F1 (docs/decisions/0012): the edition's preload script, a file of the app's own
// src/preload folder (a bare file name, never a path), and its name for the title. Set once at
// start-up by index.ts from #app-extras, before any window.
let preload = join(APP_DIR, "src", "preload", "index.cjs");
let title = "Smolino";
export function setEdition(preloadFile: string, name: string): void {
  if (!/^[a-z]+\.cjs$/.test(preloadFile)) throw new Error("setEdition: not a preload file name");
  preload = join(APP_DIR, "src", "preload", preloadFile);
  title = name;
}

let win: BrowserWindow | undefined;

export const pageBuilt = (): boolean => existsSync(PAGE);

// Opens the window or brings the open one to the front.
export function openSettings(): BrowserWindow {
  if (win !== undefined && !win.isDestroyed()) {
    win.show();
    win.focus();
    return win;
  }
  const w = new BrowserWindow({
    width: 820, height: 700, minWidth: 780, minHeight: 560,
    show: false, title, fullscreenable: false,
    webPreferences: {
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  });
  w.setMenuBarVisibility(false);
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  // The page is one document; it never goes anywhere else.
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.webContents.on("will-attach-webview", (e) => e.preventDefault());
  w.once("ready-to-show", () => w.show());
  w.on("closed", () => { if (win === w) win = undefined; });
  void w.loadURL(PAGE_URL);
  win = w;
  return w;
}

export function settingsWindow(): BrowserWindow | undefined {
  return win !== undefined && !win.isDestroyed() ? win : undefined;
}

// True for the top frame of the settings window while it shows our page. Every request
// from a page is checked with this before it is answered (ipc.ts).
export function isSettingsFrame(frame: WebFrameMain | null): boolean {
  const w = settingsWindow();
  return frame !== null && w !== undefined && frame === w.webContents.mainFrame && frame.url === PAGE_URL;
}
