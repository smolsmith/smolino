// The one place for what differs between operating systems (contract U4, decision 0007 item 1):
// the hook -> daemon IPC path, private files and their replacement, file ownership, PATH, the
// path form a hook command accepts.
//
// Step S1 (2026-11-29): macOS behaviour moved here unchanged; on macOS every value it gives
// equals what the callers computed before (test/platform.test.ts).
// Step S2 (2026-11-30): the Windows rules (`makeWin32`), chosen by process.platform. Tested on
// macOS with stand-ins only; a real Windows run is step S5. On Windows:
//   * IPC is a named pipe whose name is a hash of the smolino home folder (no user name in it);
//   * a file counts as the user's when it is inside the home folder (no uid on Windows; the
//     home folder's default ACL is [확인 필요], to measure with icacls in S5);
//   * a rename that another program blocks for a moment (EPERM, EBUSY, EACCES: a virus
//     scanner, the indexer) is tried again a few times;
//   * smolino writes no Claude Code hook command yet (`hookCommands` false, `quoteArg` refuses):
//     the command form there is decided in S5 (decision 0007 "U4 일시 중지" question 1).
//
// No `electron` import, no npm dependency: hook.ts and statusline.ts load this file.
import { createHash } from "node:crypto";
import { mkdirSync, renameSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { join, win32 as winPath } from "node:path";

export interface Platform {
  readonly kind: "posix" | "win32";
  // smolino may write Claude Code hook and status line commands here.
  readonly hookCommands: boolean;
  // ipcPath names a named pipe (no folder, no file to check, chmod or remove).
  readonly ipcIsPipe: boolean;
  // Places where a `node` keeps its path over upgrades, best first (claude/folders.ts).
  readonly stableNodePaths: readonly string[];
  // Where the daemon listens and the hook connects (from the smolino home folder).
  ipcPath(home: string): string;
  // The folders of a PATH value, in order, absolute ones only.
  pathDirs(pathVar: string | undefined): string[];
  // The file name of the Node executable in a PATH folder.
  readonly nodeExe: string;
  // An absolute path as a hook command may name it.
  isAbsolutePath(p: string): boolean;
  // A path as one double-quoted word of a hook command. Characters that would end the quotes
  // or be expanded inside them are refused, not escaped.
  quoteArg(p: string): string;
  // The file at `path` (whose lstat is `st`) belongs to the user running this process.
  ownsFile(path: string, st: Stats): boolean;
  // `tmp` takes the place of `dest` in one step (a reader sees the old file or the new one).
  replaceFile(tmp: string, dest: string): void;
}

export const posix: Platform = {
  kind: "posix",
  hookCommands: true,
  ipcIsPipe: false,
  // Homebrew's bin folder on Apple silicon and on Intel Macs.
  stableNodePaths: ["/opt/homebrew/bin/node", "/usr/local/bin/node"],
  ipcPath: (home) => join(home, "daemon.sock"),
  pathDirs: (pathVar) => (pathVar ?? "").split(":").filter((d) => d.startsWith("/")),
  nodeExe: "node",
  isAbsolutePath: (p) => p.startsWith("/"),
  quoteArg: (p) => {
    if (!p.startsWith("/") || /["$`\\\n\r\0]/.test(p)) throw new Error("path cannot be used in a hook command");
    return `"${p}"`;
  },
  // No getuid (not POSIX): nothing can be shown to be ours.
  ownsFile: (_path, st) => typeof process.getuid === "function" && st.uid === process.getuid(),
  replaceFile: (tmp, dest) => renameSync(tmp, dest),
};

// ---- Windows ------------------------------------------------------------------------------

// A drive-absolute path, C:\... . Not: relative, drive-relative (C:x), UNC (\\server\...), C:/.
const DRIVE_ABS = /^[A-Za-z]:\\/;
// The waits between rename tries: 4 more tries, 150 ms at most in all.
export const REPLACE_WAITS_MS: readonly number[] = [10, 20, 40, 80];
const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

// Blocks this thread for `ms` (the callers are synchronous; used only between rename tries).
// Atomics.wait on Node's and Electron main's thread: not run there yet [미확인, step S5]. If
// it throws, the replace fails and writePrivateAtomic keeps the old file.
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// `p` is strictly inside `home` (both drive-absolute). Case is ignored: Windows paths are
// usually case-insensitive [추측: not looked up; per-folder case sensitivity not considered,
// step S5]. If a parent folder is case-sensitive, a path under <home in lower case> would
// wrongly count as inside <home>; checked with the case rule in S5 (Windows writes are off
// until then).
function insideHome(p: string, home: string): boolean {
  if (!DRIVE_ABS.test(p) || !DRIVE_ABS.test(home)) return false;
  const rel = winPath.relative(home.toLowerCase(), p.toLowerCase());
  return rel !== "" && rel !== ".." && !rel.startsWith("..\\") && !winPath.isAbsolute(rel);
}

export interface Win32Deps {
  home?: string;                                   // default os.homedir() (tests: a fixed one)
  rename?: (tmp: string, dest: string) => void;    // default renameSync
  sleep?: (ms: number) => void;                    // default a blocking wait
}

export function makeWin32(deps: Win32Deps = {}): Platform {
  const home = (): string => deps.home ?? homedir();
  const rename = deps.rename ?? renameSync;
  const sleep = deps.sleep ?? sleepSync;
  return {
    kind: "win32",
    hookCommands: false,
    ipcIsPipe: true,
    stableNodePaths: [],                           // step S5
    // A second daemon on this name gets EADDRINUSE: libuv makes the pipe with
    // FILE_FLAG_FIRST_PIPE_INSTANCE [중: decision 0007 U4 S0; not run on Windows, step S5].
    // The name can be computed by anyone who knows the home path (see ipc.ts, 0007 "U4 S2").
    ipcPath: (smolinoHome) =>
      `\\\\.\\pipe\\smolino-${createHash("sha256").update(`smolino-ipc-v1:${smolinoHome.toLowerCase()}`).digest("hex").slice(0, 16)}`,
    pathDirs: (pathVar) => (pathVar ?? "").split(";").filter((d) => DRIVE_ABS.test(d)),
    nodeExe: "node.exe",
    isAbsolutePath: (p) => DRIVE_ABS.test(p),
    quoteArg: () => {
      throw new Error("path cannot be used in a hook command (Windows hook commands: contract U4 step S5)");
    },
    ownsFile: (path) => insideHome(path, home()),
    replaceFile: (tmp, dest) => {
      for (let i = 0; ; i++) {
        try {
          rename(tmp, dest);
          return;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code ?? "";
          if (!RETRY_CODES.has(code) || i >= REPLACE_WAITS_MS.length) throw e;
          sleep(REPLACE_WAITS_MS[i]!);
        }
      }
    },
  };
}

export const win32: Platform = makeWin32();

export const platform: Platform = process.platform === "win32" ? win32 : posix;

// A private folder (0700 when made; an existing folder is left as it is). On Windows the mode
// is not used; the folder's ACL is whatever Windows gives a new folder there, presumably
// inherited from the home folder [확인 필요: icacls in step S5, like the home ACL above].
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

// The whole file at once, private (0600): a temporary file next to it, then replaceFile. When
// the replace fails, the old file stays and the temporary file is removed.
export function writePrivateAtomic(path: string, data: Buffer | string, p: Platform = platform): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data, { mode: 0o600 });
  try {
    p.replaceFile(tmp, path);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* already gone */ }
    throw e;
  }
}
