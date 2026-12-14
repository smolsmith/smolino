// Preload script of the settings window. The window is sandboxed, so this is plain CommonJS
// and may load `electron` only.
//
// It gives the page `window.smolino`: one function per request in shared/api.ts
// (INVOKE_CHANNELS / EVENT_CHANNELS; test/ipc.test.ts checks the two lists against this
// file). The page never gets ipcRenderer, a channel name of its choice, or Node.
// Contract F1 (docs/decisions/0012): the free edition's; the paid edition loads pro.cjs instead
// (this file's functions, then its own). pro.cjs repeats them rather than loading this file:
// a sandboxed preload's `require` takes only a subset of Electron's and Node's built-in modules
// [중] https://www.electronjs.org/docs/latest/tutorial/sandbox ("Preload scripts").
// test/pro/ipc.test.ts I4 checks that the copy matches.
const { contextBridge, ipcRenderer } = require("electron");

// Calls `fn` with each value the main process sends on `channel`; returns "stop listening".
function listen(channel, fn) {
  const listener = (_event, value) => fn(value);
  ipcRenderer.on(channel, listener);
  return () => { ipcRenderer.removeListener(channel, listener); };
}

contextBridge.exposeInMainWorld("smolino", {
  getState: () => ipcRenderer.invoke("state:get"),
  onState: (fn) => listen("state:changed", fn),
  releaseBoard: () => ipcRenderer.invoke("board:release"),
  attachBoard: () => ipcRenderer.invoke("board:attach"),
  getLogin: () => ipcRenderer.invoke("login:get"),
  setLogin: (on) => ipcRenderer.invoke("login:set", on),
  setLanguage: (setting) => ipcRenderer.invoke("lang:set", setting),
  scanClaude: () => ipcRenderer.invoke("claude:scan"),
  planClaude: (dir, action) => ipcRenderer.invoke("claude:plan", dir, action),
  applyClaude: (token) => ipcRenderer.invoke("claude:apply", token),
  checkFirmware: () => ipcRenderer.invoke("firmware:check"),
  writeFirmware: () => ipcRenderer.invoke("firmware:write"),
  installFirmware: () => ipcRenderer.invoke("firmware:install"),
  listBackups: () => ipcRenderer.invoke("firmware:backups"),
  restoreFirmware: (name) => ipcRenderer.invoke("firmware:restore", name),
  onFirmwareProgress: (fn) => listen("firmware:progress", fn),
});
