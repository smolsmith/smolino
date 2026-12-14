// Contract U3: where the read of the whole board is kept before a first install. No `electron`
// import (test/backup.test.ts). The folder is only for this user (0700, also when it was there
// already), the file too (0600), and an existing file is never written over ("wx": a second
// backup in the same second fails, and then nothing is written to the board).
//
// Contract R (restore, 2026-11-28): next to each backup a note `<name>.json` (also 0600, "wx")
// says what it is: its size and sha256, when it was made, the id of the board it was read from
// (a hash of the MAC, daemon/src/flash/preflight.ts boardId; never the MAC, but the MAC can be
// found again from it, so the note is kept like the MAC: 0600, never logged or shared) and whether it was
// read in a recovery install (then it may not be the board as shipped). Only a backup with a
// sound note is listed and may be restored; before a restore its bytes are checked against the
// note again. Names come only from this folder's listing; a name from the page is compared with
// it and must have the exact backup form, so no path is ever built from the page's text.
import { chmodSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

export const BACKUP_DIR_NAME = "backup";
export const BACKUP_BYTES = 16 * 1024 * 1024;
export const BACKUP_NAME = /^board-backup-\d{8}-\d{6}\.bin$/;
const NOTE_MAX_BYTES = 1024;

export function backupName(t: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `board-backup-${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}.bin`;
}

// What the note says (schema 1, exactly these keys).
export interface BackupNote { schema: 1; size: number; sha256: string; made: string; board: string; recovering: boolean }
// A backup as the page lists it: no board id, no path.
export interface BackupEntry { name: string; made: string; recovering: boolean }

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

// home: ~/.smolino (or SMOLINO_HOME). Resolves with the backup's full path. The note is written
// after the backup; if it cannot be, this throws (the install then writes nothing), and the
// backup without a note is never listed.
export function saveBackupIn(
  home: string, bytes: Uint8Array, meta: { board: string; recovering: boolean }, now: Date = new Date(),
): string {
  if (!/^[0-9a-f]{64}$/.test(meta.board)) throw new Error("the board id is not 64 hex digits");
  const dir = join(home, BACKUP_DIR_NAME);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const name = backupName(now);
  const file = join(dir, name);
  writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
  const note: BackupNote = {
    schema: 1, size: bytes.length, sha256: sha256(bytes), made: now.toISOString(), board: meta.board, recovering: meta.recovering,
  };
  writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(note)}\n`, { flag: "wx", mode: 0o600 });
  return file;
}

// The note as JSON text, or null unless it is exactly the expected shape.
export function parseNote(text: string): BackupNote | null {
  let o: unknown;
  try { o = JSON.parse(text); } catch { return null; }
  if (typeof o !== "object" || o === null || Array.isArray(o)) return null;
  const n = o as Record<string, unknown>;
  const keys = Object.keys(n).sort().join(",");
  if (keys !== "board,made,recovering,schema,sha256,size") return null;
  if (n.schema !== 1 || n.size !== BACKUP_BYTES || typeof n.recovering !== "boolean") return null;
  if (typeof n.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(n.sha256)) return null;
  if (typeof n.board !== "string" || !/^[0-9a-f]{64}$/.test(n.board)) return null;
  if (typeof n.made !== "string" || Number.isNaN(Date.parse(n.made))) return null;
  return n as unknown as BackupNote;
}

// A regular file (not a link) read whole, at most `max` bytes, else null.
function readPlain(file: string, max: number): Buffer | null {
  try { if (!lstatSync(file).isFile()) return null; } catch { return null; }
  let fd: number;
  try { fd = openSync(file, "r"); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    const buf = Buffer.alloc(st.size + 1);
    let n = 0;
    for (let k; n < buf.length && (k = readSync(fd, buf, n, buf.length - n, n)) > 0;) n += k;
    return n === st.size ? buf.subarray(0, n) : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function noteOf(dir: string, name: string): BackupNote | null {
  const text = readPlain(join(dir, `${name}.json`), NOTE_MAX_BYTES);
  return text === null ? null : parseNote(text.toString("utf8"));
}

// The bytes a restore needs at 0x0 and 0x8000 (daemon/src/flash/preflight.ts checkRestoreImage):
// a backup without them (e.g. read from an erased board in a recovery install) is never listed,
// so the page never offers one that would always be refused.
function headsLookRestorable(file: string): boolean {
  let fd: number;
  try { fd = openSync(file, "r"); } catch { return false; }
  try {
    const a = Buffer.alloc(1), b = Buffer.alloc(2);
    return readSync(fd, a, 0, 1, 0) === 1 && a[0] === 0xe9 && readSync(fd, b, 0, 2, 0x8000) === 2 && b[0] === 0xaa && b[1] === 0x50;
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
}

// The backups that may be restored, newest first: the exact name form, a regular file of 16 MB
// with a bootloader and a table at their places, a sound note. Not read whole here (that is done
// for the one chosen).
export function listBackupsIn(home: string): BackupEntry[] {
  const dir = join(home, BACKUP_DIR_NAME);
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  const out: BackupEntry[] = [];
  for (const name of names) {
    if (!BACKUP_NAME.test(name)) continue;
    try {
      const st = lstatSync(join(dir, name));
      if (!st.isFile() || st.size !== BACKUP_BYTES) continue;
    } catch { continue; }
    if (!headsLookRestorable(join(dir, name))) continue;
    const note = noteOf(dir, name);
    if (note !== null) out.push({ name, made: note.made, recovering: note.recovering });
  }
  return out.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

export type BackupRead =
  | { bytes: Uint8Array; board: string; recovering: boolean }
  | { problem: "name" | "not-listed" | "unreadable" | "changed" };

// The chosen backup, checked again: a name of the exact form that the listing has now, its note,
// and its bytes against the note (size and sha256).
export function readBackupIn(home: string, name: string): BackupRead {
  if (!BACKUP_NAME.test(name)) return { problem: "name" };
  if (!listBackupsIn(home).some((e) => e.name === name)) return { problem: "not-listed" };
  const dir = join(home, BACKUP_DIR_NAME);
  const note = noteOf(dir, name);
  const bytes = readPlain(join(dir, name), BACKUP_BYTES);
  if (note === null || bytes === null) return { problem: "unreadable" };
  if (bytes.length !== note.size || sha256(bytes) !== note.sha256) return { problem: "changed" };
  return { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), board: note.board, recovering: note.recovering };
}
