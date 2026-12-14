// Contract U3 (A7): the backup file before a first install (src/main/backup.ts).
// Pass: the file lands in <home>/backup with the read bytes, folder 0700 (also an existing one
// with wider rights), file 0600, the name from the time; a second save in the same second is
// refused and leaves the first file as it was.
// Forbidden: an existing file written over, a file readable by others.
// Contract R (2026-11-28):
// A12 pass: next to the backup a note (0600) with size, sha256, time, the board id and the
//     recovery mark; no board id without 64 hex digits. Forbidden: a note with anything else.
// A13 pass: the listing has only backups of the exact name form, 16 MB regular files (no links)
//     with 0xE9 at 0x0 and 0xAA 0x50 at 0x8000
//     with a sound note, newest first, without board id or path. Forbidden: a noteless, short,
//     linked or oddly named file listed.
// A14 pass: reading a chosen backup checks the name form, the listing, the note and the bytes
//     (size, sha256). Forbidden: bytes returned for "../x", a name not listed, a changed file.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BACKUP_BYTES, backupName, listBackupsIn, parseNote, readBackupIn, saveBackupIn } from "../src/main/backup.ts";

const home = mkdtempSync(join(tmpdir(), "smolino-u3-backup-"));
after(() => rmSync(home, { recursive: true, force: true }));
const BOARD = "ab".repeat(32);
const meta = { board: BOARD, recovering: false };

test("A7 the backup file: where, which rights, never over another", () => {
  const t = new Date(2026, 10, 27, 9, 5, 7);
  assert.equal(backupName(t), "board-backup-20261127-090507.bin");
  const bytes = new Uint8Array(4096).map((_, i) => i & 0xff);
  const file = saveBackupIn(home, bytes, meta, t);
  assert.equal(file, join(home, "backup", "board-backup-20261127-090507.bin"));
  assert.deepEqual(new Uint8Array(readFileSync(file)), bytes);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(join(home, "backup")).mode & 0o777, 0o700);
  // The same second again: refused, the first file unchanged.
  assert.throws(() => saveBackupIn(home, new Uint8Array(16), meta, t), /EEXIST/);
  assert.deepEqual(new Uint8Array(readFileSync(file)), bytes);
  // A folder that was there with wider rights is narrowed.
  const other = mkdtempSync(join(tmpdir(), "smolino-u3-backup-"));
  try {
    mkdirSync(join(other, "backup"));
    chmodSync(join(other, "backup"), 0o755);
    saveBackupIn(other, bytes, meta, t);
    assert.equal(statSync(join(other, "backup")).mode & 0o777, 0o700);
  } finally {
    rmSync(other, { recursive: true, force: true });
  }
});

function whole(seed: number): Uint8Array {
  const b = new Uint8Array(BACKUP_BYTES);
  for (let i = 0; i < b.length; i += 4096) b[i] = (i >> 12) ^ seed;
  b[0] = 0xe9;                       // a bootloader at 0x0 and a table at 0x8000 (what a restore needs)
  b.set([0xaa, 0x50], 0x8000);
  return b;
}

test("A12 the note next to the backup", () => {
  const h = mkdtempSync(join(tmpdir(), "smolino-r-"));
  try {
    const t = new Date(2026, 10, 28, 10, 0, 1);
    const file = saveBackupIn(h, whole(1), { board: BOARD, recovering: true }, t);
    const note = join(h, "backup", "board-backup-20261128-100001.bin.json");
    assert.equal(statSync(note).mode & 0o777, 0o600);
    const n = JSON.parse(readFileSync(note, "utf8"));
    assert.deepEqual(Object.keys(n).sort(), ["board", "made", "recovering", "schema", "sha256", "size"]);
    assert.equal(n.board, BOARD);
    assert.equal(n.recovering, true);
    assert.equal(n.size, BACKUP_BYTES);
    assert.match(n.sha256, /^[0-9a-f]{64}$/);
    assert.equal(file, join(h, "backup", "board-backup-20261128-100001.bin"));
    assert.throws(() => saveBackupIn(h, whole(1), { board: "x", recovering: false }, new Date(2026, 10, 28, 10, 0, 2)), /board id/);
    // The note's shape is exact.
    assert.notEqual(parseNote(JSON.stringify(n)), null);
    assert.equal(parseNote(JSON.stringify({ ...n, extra: 1 })), null);
    assert.equal(parseNote(JSON.stringify({ ...n, size: 1 })), null);
    assert.equal(parseNote(JSON.stringify({ ...n, board: "AB".repeat(32) })), null);
    assert.equal(parseNote("not json"), null);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("A13 the listing: only sound backups, newest first", () => {
  const h = mkdtempSync(join(tmpdir(), "smolino-r-"));
  try {
    assert.deepEqual(listBackupsIn(h), []);   // no folder yet
    saveBackupIn(h, whole(1), meta, new Date(2026, 10, 28, 9, 0, 0));
    saveBackupIn(h, whole(2), { board: BOARD, recovering: true }, new Date(2026, 10, 28, 11, 0, 0));
    const dir = join(h, "backup");
    // Not listed: no note (a U3 backup from before contract R), short, oddly named, a link.
    writeFileSync(join(dir, "board-backup-20261128-120000.bin"), whole(3));
    writeFileSync(join(dir, "board-backup-20261128-130000.bin"), new Uint8Array(16));
    writeFileSync(join(dir, "board-backup-20261128-130000.bin.json"), readFileSync(join(dir, "board-backup-20261128-090000.bin.json")));
    writeFileSync(join(dir, "other.bin"), whole(4));
    symlinkSync(join(dir, "board-backup-20261128-090000.bin"), join(dir, "board-backup-20261128-140000.bin"));
    writeFileSync(join(dir, "board-backup-20261128-140000.bin.json"), readFileSync(join(dir, "board-backup-20261128-090000.bin.json")));
    // A sound note but no bootloader at 0x0 (an erased board's read): never listed.
    const erased = whole(6);
    erased[0] = 0xff;
    saveBackupIn(h, erased, meta, new Date(2026, 10, 28, 15, 0, 0));
    // The backup is fine but its note is a link: not listed.
    writeFileSync(join(dir, "board-backup-20261128-160000.bin"), whole(7));
    symlinkSync(join(dir, "board-backup-20261128-090000.bin.json"), join(dir, "board-backup-20261128-160000.bin.json"));
    const list = listBackupsIn(h);
    assert.deepEqual(list.map((e) => e.name), ["board-backup-20261128-110000.bin", "board-backup-20261128-090000.bin"]);
    assert.deepEqual(list.map((e) => e.recovering), [true, false]);
    assert.deepEqual(Object.keys(list[0]!).sort(), ["made", "name", "recovering"]);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("A14 reading the chosen backup checks it again", () => {
  const h = mkdtempSync(join(tmpdir(), "smolino-r-"));
  try {
    saveBackupIn(h, whole(5), meta, new Date(2026, 10, 28, 9, 0, 0));
    const name = "board-backup-20261128-090000.bin";
    const ok = readBackupIn(h, name);
    assert.ok("bytes" in ok);
    assert.equal(ok.bytes.length, BACKUP_BYTES);
    assert.equal(ok.board, BOARD);
    for (const bad of ["../board-backup-20261128-090000.bin", "/etc/passwd", "board-backup-20261128-090000.bin/", "x"]) {
      assert.deepEqual(readBackupIn(h, bad), { problem: "name" }, bad);
    }
    assert.deepEqual(readBackupIn(h, "board-backup-20261128-090001.bin"), { problem: "not-listed" });
    // A changed byte (same size): refused.
    const file = join(h, "backup", name);
    const b = readFileSync(file);
    b[1234] = b[1234]! ^ 1;
    writeFileSync(file, b);
    assert.deepEqual(readBackupIn(h, name), { problem: "changed" });
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});
