// Reading and writing a Claude Code user settings file for plan.ts (P4 contract, step 7).
// The only code in smolino that writes a file outside ~/.smolino. What is written is decided
// by plan.ts and shown to the user first; this file only does the writing, and refuses
// whenever it is not sure the file is still the one that was shown.
//
// Order of a write (writeSettings):
//   1. the file must be a plain file of this user, not a link, with one name
//   2. its bytes must equal the text the plan was made from (else: it changed, stop)
//   3. a backup of the bytes read in step 2 (the file's own bytes, not text encoded again)
//      is made next to it, never over an existing file, and read back
//   4. the new text goes to a new temporary file next to it, is synced, and takes the
//      file's place in one rename (a reader sees the old file or the new one, never a part)
//   5. the file is read back and must equal the new text
// A failure before step 4's rename leaves the settings file untouched. The backup is kept in
// every case; removing it is the user's call.
//
// Not covered: another program writing the file between step 2 and the rename (a few
// milliseconds; its change would be lost, and is in the backup only if made before step 2).
import {
  closeSync, fchmodSync, fsyncSync, lstatSync, openSync, readFileSync, statSync, unlinkSync, writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { platform, type Platform } from "../platform.ts";

export const SETTINGS_NAME = "settings.json";
const MAX_SETTINGS_BYTES = 4 * 1024 * 1024;

// link: a symbolic link (the real file may be shared, e.g. a dotfiles folder; replacing the
// link would cut that). not-a-file: a folder or something else. other-owner: not this
// user's. linked: the file has a second name (hard link). too-large, unreadable: as named.
// other-owner on Windows: outside the home folder (platform.ts ownsFile, contract U4 S2).
export type ReadProblem = "link" | "not-a-file" | "other-owner" | "linked" | "too-large" | "unreadable" | "no-folder";

export type SettingsFile =
  | { kind: "absent" }                                  // the folder is there, the file is not
  | { kind: "file"; text: string; bytes: Buffer; mode: number }   // bytes: the file as read; text: the same, decoded
  | { kind: "refused"; problem: ReadProblem };

// The settings file of a config folder, with the checks a later write depends on.
export function readSettings(file: string, p: Platform = platform): SettingsFile {
  try {
    if (!statSync(dirname(file)).isDirectory()) return { kind: "refused", problem: "no-folder" };
  } catch {
    return { kind: "refused", problem: "no-folder" };
  }
  let st;
  try {
    st = lstatSync(file);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "absent" } : { kind: "refused", problem: "unreadable" };
  }
  if (st.isSymbolicLink()) return { kind: "refused", problem: "link" };
  if (!st.isFile()) return { kind: "refused", problem: "not-a-file" };
  if (!p.ownsFile(file, st)) return { kind: "refused", problem: "other-owner" };
  if (st.nlink !== 1) return { kind: "refused", problem: "linked" };
  if (st.size > MAX_SETTINGS_BYTES) return { kind: "refused", problem: "too-large" };
  try {
    const bytes = readFileSync(file);
    const text = bytes.toString("utf8");
    // Bytes that are not UTF-8 would not survive being written back.
    if (!Buffer.from(text, "utf8").equals(bytes)) return { kind: "refused", problem: "unreadable" };
    return { kind: "file", text, bytes, mode: st.mode & 0o777 };
  } catch {
    return { kind: "refused", problem: "unreadable" };
  }
}

// changed: the file is not what the plan was made from. backup-failed / write-failed /
// verify-failed: as named; `backup` then says where the old content is, if it was saved.
// unsupported-os: smolino writes no hook commands on this system yet (Windows until U4 S5).
export type WriteProblem = ReadProblem | "changed" | "backup-failed" | "write-failed" | "verify-failed" | "unsupported-os";
export type WriteResult =
  | { ok: true; backup: string | null }                 // backup null: there was no file before
  | { ok: false; problem: WriteProblem; backup: string | null };

export interface WriteRequest {
  file: string;                // <config folder>/settings.json
  expected: string | null;     // the text the plan was made from; null: no file then
  newText: string;
  now?: Date;                  // for the backup's name (tests)
}

const two = (n: number): string => String(n).padStart(2, "0");
const stamp = (d: Date): string =>
  `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

// Writes `data` to a file that must not exist yet, with exactly `mode`, and syncs it.
// Throws (code EEXIST) without touching a file that is already there; a file this call
// made and could not finish is removed again.
function writeNew(path: string, data: Buffer, mode: number): void {
  const fd = openSync(path, "wx", mode);
  try {
    fchmodSync(fd, mode);      // openSync's mode is cut by the umask
    writeSync(fd, data);
    fsyncSync(fd);
  } catch (e) {
    try { unlinkSync(path); } catch { /* already gone */ }
    throw e;
  } finally {
    closeSync(fd);
  }
}

// Saves `data` (bytes exactly as read from `file`) as
// settings.json.smolino-backup-YYYYMMDD-HHMMSS next to it, or with -2 .. -9 when that name
// is taken. Returns the backup's path once it has been read back equal, else null.
export function makeBackup(file: string, data: Buffer, now: Date): string | null {
  const base = `${file}.smolino-backup-${stamp(now)}`;
  for (let n = 1; n <= 9; n++) {
    const path = n === 1 ? base : `${base}-${n}`;
    try {
      writeNew(path, data, 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      return null;
    }
    try {
      return readFileSync(path).equals(data) ? path : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function writeSettings(req: WriteRequest, p: Platform = platform): WriteResult {
  // plan.ts refuses first; this is the second lock, before the file is even read.
  if (!p.hookCommands) return { ok: false, problem: "unsupported-os", backup: null };
  if (basename(req.file) !== SETTINGS_NAME) return { ok: false, problem: "not-a-file", backup: null };
  const current = readSettings(req.file, p);
  if (current.kind === "refused") return { ok: false, problem: current.problem, backup: null };
  if ((current.kind === "absent") !== (req.expected === null)) return { ok: false, problem: "changed", backup: null };
  if (current.kind === "file" && current.text !== req.expected) return { ok: false, problem: "changed", backup: null };

  let backup: string | null = null;
  if (current.kind === "file") {
    backup = makeBackup(req.file, current.bytes, req.now ?? new Date());
    if (backup === null) return { ok: false, problem: "backup-failed", backup: null };
  }

  const tmp = join(dirname(req.file), `${SETTINGS_NAME}.smolino-tmp-${process.pid}`);
  try {
    writeNew(tmp, Buffer.from(req.newText, "utf8"), current.kind === "file" ? current.mode : 0o600);
  } catch {
    return { ok: false, problem: "write-failed", backup };
  }
  try {
    p.replaceFile(tmp, req.file);
  } catch {
    try { unlinkSync(tmp); } catch { /* already gone */ }
    return { ok: false, problem: "write-failed", backup };
  }
  try {
    const dir = openSync(dirname(req.file), "r");
    try { fsyncSync(dir); } finally { closeSync(dir); }
  } catch { /* the rename is done; only its durability over a power cut is not confirmed */ }

  const after = readSettings(req.file, p);
  if (after.kind !== "file" || after.text !== req.newText) return { ok: false, problem: "verify-failed", backup };
  return { ok: true, backup };
}
