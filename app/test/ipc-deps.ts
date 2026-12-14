// The free edition's IPC dependencies, faked (test/ipc.test.ts, test/pro/ipc.test.ts). Each
// call is written to `calls`.
import { NO_STATE } from "../src/shared/api.ts";
import type { IpcDeps } from "../src/main/ipc.ts";

export const LISTED_BACKUP = { name: "board-backup-20261128-091659.bin", made: "2026-11-28T00:16:59.000Z", recovering: false };

export function fakeDeps(calls: string[], over: Partial<IpcDeps> = {}): IpcDeps {
  return {
    state: () => { calls.push("state"); return NO_STATE; },
    releaseBoard: async () => { calls.push("release"); return "released"; },
    attachBoard: () => { calls.push("attach"); },
    login: () => { calls.push("login"); return { available: false, enabled: false }; },
    setLogin: (on) => { calls.push(`setLogin ${on}`); return { available: true, enabled: on }; },
    claudeScan: () => { calls.push("scan"); return { folders: [] }; },
    claudeFolders: () => ["/home/u/.claude", "/home/u/.claude-work"],
    claudePlan: (dir, action) => { calls.push(`plan ${dir} ${action}`); return { ok: false, problem: "x" }; },
    claudeApply: async (token) => { calls.push(`apply ${token}`); return { ok: false, problem: "declined", backup: null }; },
    checkFirmware: async () => {
      calls.push("firmware");
      return { canWrite: false, block: "no-manifest", canInstall: false, installBlock: "no-manifest", verdict: { kind: "no-manifest" }, bundled: null, board: null };
    },
    writeFirmware: async () => { calls.push("writeFirmware"); return { fw: "error", failure: "cancelled", wrote: false }; },
    installFirmware: async () => { calls.push("installFirmware"); return { fw: "error", failure: "cancelled", wrote: false, mode: "install" }; },
    backups: () => [LISTED_BACKUP],
    restoreFirmware: async (name) => { calls.push(`restore ${name}`); return { fw: "error", failure: "cancelled", wrote: false, mode: "restore" }; },
    setLanguage: (setting) => { calls.push(`lang ${setting}`); return { setting, lang: setting === "auto" ? "en" : setting }; },
    ...over,
  };
}
