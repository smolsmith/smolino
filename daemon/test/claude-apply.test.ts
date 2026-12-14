// apply.ts and folders.ts (P4 step 7): reading and writing a Claude Code settings file.
// Every file here is under one temporary folder; `inside()` fails the test if a path is not.
// Pass: a backup equal to the old bytes before any change; the new text in place with the
// old mode; any doubt (changed since the plan, a link, another owner's, too large) stops
// before anything is written.
// Forbidden: a write without a backup of an existing file; a file left half written or a
// temporary file left behind; a backup written over an existing file; a change to a file
// that differs from the one the plan was made from; any path outside the temporary folder.
import assert from "node:assert/strict";
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { makeBackup, readSettings, writeSettings } from "../src/claude/apply.ts";
import { configFolders, nodeCandidates, nodeOnPath } from "../src/claude/folders.ts";
import { plan } from "../src/claude/plan.ts";
import { SRC, notOurs, settings, text } from "./claude-fixtures.ts";
import { setLang } from "../src/i18n/index.ts";

// Contract I18N: these tests check the Korean messages.
setLang("ko");

const root = mkdtempSync(join(tmpdir(), "smolino-claude-"));
after(() => {
  for (const d of readdirSync(root)) { try { chmodSync(join(root, d), 0o700); } catch { /* a file */ } }
  rmSync(root, { recursive: true, force: true });
});
const inside = (p: string): string => { assert.ok(p.startsWith(root + "/"), `outside the test folder: ${p}`); return p; };
let n = 0;
function folder(content?: string, mode = 0o644): { dir: string; file: string } {
  const dir = inside(join(root, `c${n++}`));
  mkdirSync(dir);
  const file = join(dir, "settings.json");
  if (content !== undefined) { writeFileSync(file, content); chmodSync(file, mode); }
  return { dir, file };
}
const NOW = new Date(2026, 10, 15, 9, 8, 7);
const BACKUP = "settings.json.smolino-backup-20261115-090807";
const mode = (p: string): number => statSync(p).mode & 0o777;

test("W1 write: backup of the old bytes first, new text in place, mode kept, nothing left over", () => {
  for (const m of [0o644, 0o600, 0o664]) {       // 664: more than a new file gets by default
    const old = text(settings());
    const { dir, file } = folder(old, m);
    const r = writeSettings({ file, expected: old, newText: "{\n  \"new\": true\n}\n", now: NOW });
    assert.deepEqual(r, { ok: true, backup: join(dir, BACKUP) });
    assert.equal(readFileSync(file, "utf8"), "{\n  \"new\": true\n}\n");
    assert.equal(readFileSync(join(dir, BACKUP), "utf8"), old);
    assert.equal(mode(file), m, "the settings file keeps its mode");
    assert.equal(mode(join(dir, BACKUP)), 0o600, "the backup is private");
    assert.deepEqual(readdirSync(dir).sort(), ["settings.json", BACKUP]);
  }
});

test("W2 the file is not what the plan was made from: nothing is written, no backup", () => {
  const old = text(settings());
  const cases: [string, string | undefined, string | null][] = [
    ["edited meanwhile", old + " ", old],
    ["appeared meanwhile", old, null],
    ["vanished meanwhile", undefined, old],
  ];
  for (const [name, onDisk, expected] of cases) {
    const { dir, file } = folder(onDisk);
    assert.deepEqual(writeSettings({ file, expected, newText: "{}\n", now: NOW }), { ok: false, problem: "changed", backup: null }, name);
    assert.deepEqual(readdirSync(dir), onDisk === undefined ? [] : ["settings.json"], name);
    if (onDisk !== undefined) assert.equal(readFileSync(file, "utf8"), onDisk, name);
  }
});

test("W3 a link, a folder, a second name, a huge or non-UTF-8 file: refused when read and when written", () => {
  const old = "{}\n";
  const target = folder(old);
  const link = folder();
  symlinkSync(target.file, link.file);
  const asDir = folder();
  mkdirSync(asDir.file);
  const hard = folder(old);
  linkSync(hard.file, join(hard.dir, "other-name.json"));
  const huge = folder(" ".repeat(4 * 1024 * 1024 + 1));
  const binary = folder();
  writeFileSync(binary.file, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  const cases: [string, string, string][] = [
    ["link", link.file, "link"], ["folder", asDir.file, "not-a-file"], ["hard link", hard.file, "linked"],
    ["huge", huge.file, "too-large"], ["binary", binary.file, "unreadable"],
    ["no folder", inside(join(root, "nope", "settings.json")), "no-folder"],
  ];
  for (const [name, file, problem] of cases) {
    assert.deepEqual(readSettings(file), { kind: "refused", problem }, name);
    assert.deepEqual(writeSettings({ file, expected: old, newText: "{}\n", now: NOW }), { ok: false, problem, backup: null }, name);
  }
  assert.equal(readFileSync(target.file, "utf8"), old, "the link's target is untouched");
  assert.ok(lstatSync(link.file).isSymbolicLink(), "the link is still a link");
  assert.deepEqual(readdirSync(hard.dir).sort(), ["other-name.json", "settings.json"]);
  // Only <folder>/settings.json is ever written.
  const other = folder();
  const elsewhere = join(other.dir, "settings.local.json");
  writeFileSync(elsewhere, old);
  assert.deepEqual(writeSettings({ file: elsewhere, expected: old, newText: "{}\n" }), { ok: false, problem: "not-a-file", backup: null });
  assert.equal(readFileSync(elsewhere, "utf8"), old);
});

test("W4 a backup never goes over an existing file", () => {
  const old = "{ \"old\": 1 }\n";
  const { dir, file } = folder(old);
  writeFileSync(join(dir, BACKUP), "an earlier backup");
  const r = writeSettings({ file, expected: old, newText: "{}\n", now: NOW });
  assert.deepEqual(r, { ok: true, backup: join(dir, `${BACKUP}-2`) });
  assert.equal(readFileSync(join(dir, BACKUP), "utf8"), "an earlier backup");
  assert.equal(readFileSync(join(dir, `${BACKUP}-2`), "utf8"), old);

  const full = folder(old);
  writeFileSync(join(full.dir, BACKUP), "1");
  for (let i = 2; i <= 9; i++) writeFileSync(join(full.dir, `${BACKUP}-${i}`), String(i));
  assert.deepEqual(writeSettings({ file: full.file, expected: old, newText: "{}\n", now: NOW }), { ok: false, problem: "backup-failed", backup: null });
  assert.equal(readFileSync(full.file, "utf8"), old);
  assert.equal(readdirSync(full.dir).length, 10);
});

test("W5 a failed backup or a failed write leaves the settings file as it was", () => {
  const old = "{ \"old\": 1 }\n";
  const ro = folder(old);
  chmodSync(ro.dir, 0o500);                       // nothing can be created in the folder
  assert.deepEqual(writeSettings({ file: ro.file, expected: old, newText: "{}\n", now: NOW }), { ok: false, problem: "backup-failed", backup: null });
  chmodSync(ro.dir, 0o700);
  assert.deepEqual(readdirSync(ro.dir), ["settings.json"]);
  assert.equal(readFileSync(ro.file, "utf8"), old);

  // The temporary file's name is taken (not ours to remove): the write stops after the backup.
  const { dir, file } = folder(old);
  const tmp = join(dir, `settings.json.smolino-tmp-${process.pid}`);
  writeFileSync(tmp, "someone else's");
  const r = writeSettings({ file, expected: old, newText: "{}\n", now: NOW });
  assert.deepEqual(r, { ok: false, problem: "write-failed", backup: join(dir, BACKUP) });
  assert.equal(readFileSync(file, "utf8"), old);
  assert.equal(readFileSync(tmp, "utf8"), "someone else's");
  assert.equal(readFileSync(join(dir, BACKUP), "utf8"), old);
});

test("W6 no file yet: a new private file, no backup", () => {
  const { dir, file } = folder();
  assert.deepEqual(readSettings(file), { kind: "absent" });
  assert.deepEqual(writeSettings({ file, expected: null, newText: "{}\n", now: NOW }), { ok: true, backup: null });
  assert.equal(readFileSync(file, "utf8"), "{}\n");
  assert.equal(mode(file), 0o600);
  assert.deepEqual(readdirSync(dir), ["settings.json"]);
});

test("W7 plan and write together: install, then remove, gives back the first bytes", () => {
  const old = text(settings({ statusLine: "other" }));
  const { dir, file } = folder(old);
  const read = readSettings(file);
  assert.ok(read.kind === "file");
  const install = plan(read.text, SRC, "install");
  assert.ok(install.ok && install.newText !== null);
  assert.equal(writeSettings({ file, expected: read.text, newText: install.newText, now: NOW }).ok, true);
  const installed = readFileSync(file, "utf8");
  assert.deepEqual(notOurs(JSON.parse(installed)), notOurs(JSON.parse(old)));

  // A plan made from the old text can no longer be written.
  assert.equal((writeSettings({ file, expected: old, newText: "{}\n", now: NOW }) as { problem: string }).problem, "changed");
  assert.equal(readFileSync(file, "utf8"), installed);

  const remove = plan(installed, SRC, "remove");
  assert.ok(remove.ok && remove.newText !== null);
  assert.equal(writeSettings({ file, expected: installed, newText: remove.newText, now: new Date(2026, 10, 15, 9, 9, 0) }).ok, true);
  assert.equal(readFileSync(file, "utf8"), old);
  assert.equal(readdirSync(dir).filter((f) => f.includes("smolino-backup")).length, 2);
  assert.equal(readdirSync(dir).filter((f) => f.includes("smolino-tmp")).length, 0);
});

test("F1 config folders: CLAUDE_CONFIG_DIR, ~/.claude, and ~/.claude-* that look like one", () => {
  const home = inside(join(root, "home"));
  mkdirSync(home);
  const mk = (name: string, ...inner: string[]): string => {
    mkdirSync(join(home, name));
    for (const i of inner) i.endsWith("/") ? mkdirSync(join(home, name, i)) : writeFileSync(join(home, name, i), "{}");
    return join(home, name);
  };
  const def = mk(".claude");
  const a = mk(".claude-a", "settings.json");
  const b = mk(".claude-b", "projects/");
  mk(".claude-empty");                                  // nothing that says "config folder"
  mk(".claudex", "settings.json");                      // not ~/.claude-<name>
  mk(".claude-bad name", "settings.json");
  writeFileSync(join(home, ".claude.json"), "{}");
  symlinkSync(a, join(home, ".claude-link"));           // a link is not followed
  const elsewhere = mk("custom-config");

  assert.deepEqual(configFolders({}, home), [{ dir: def, source: "default" }, { dir: a, source: "scan" }, { dir: b, source: "scan" }]);
  assert.deepEqual(configFolders({ CLAUDE_CONFIG_DIR: a }, home)[0], { dir: a, source: "env" });
  assert.equal(configFolders({ CLAUDE_CONFIG_DIR: a }, home).length, 3, "listed once");
  assert.deepEqual(configFolders({ CLAUDE_CONFIG_DIR: elsewhere }, home).map((f) => f.source), ["env", "default", "scan", "scan"]);
  // A relative name is not used, even one that is a folder from where this runs.
  assert.deepEqual(configFolders({ CLAUDE_CONFIG_DIR: relative(process.cwd(), elsewhere) }, home).map((f) => f.source), ["default", "scan", "scan"]);
  assert.deepEqual(configFolders({ CLAUDE_CONFIG_DIR: join(home, "missing") }, home).map((f) => f.source), ["default", "scan", "scan"]);
  assert.deepEqual(configFolders({}, join(home, "no-such-home")), []);
});

test("F2 node on PATH: the first executable named node, as PATH names it", () => {
  const bin1 = inside(join(root, "bin1")), bin2 = join(root, "bin2"), real = join(root, "real");
  for (const d of [bin1, bin2, real]) mkdirSync(d);
  writeFileSync(join(real, "node-26"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(bin1, "node"), "not executable", { mode: 0o644 });
  symlinkSync(join(real, "node-26"), join(bin2, "node"));
  assert.equal(nodeOnPath(`relative:${bin1}:${bin2}:${real}`), join(bin2, "node"), "the link's own path, not its target");
  assert.equal(nodeOnPath(`${bin1}`), undefined);
  assert.equal(nodeOnPath(""), undefined);
  assert.equal(nodeOnPath(undefined), nodeOnPath(process.env.PATH));
  // Fixed places first (only those that hold an executable node), then PATH's, each once.
  const fixed = join(bin2, "node"), versioned = join(real, "node-26");
  writeFileSync(join(real, "node"), "#!/bin/sh\n", { mode: 0o755 });
  assert.deepEqual(nodeCandidates(real, [join(bin1, "node"), fixed, join(root, "missing", "node")]), [fixed, join(real, "node")]);
  assert.deepEqual(nodeCandidates(bin2, [fixed]), [fixed]);
  assert.deepEqual(nodeCandidates("", []), []);
  assert.ok(existsSync(versioned));
  assert.ok(existsSync(root));
});

test("W8 the backup is the file's own bytes", () => {
  // Through a write: text with multi-byte characters and a byte-order mark inside a string.
  const old = '{\n  "note": "한글 \u00e9 \ud83d\ude00 \ufeff",\n  "x": 1\n}\n';
  const { dir, file } = folder(old);
  const onDisk = readFileSync(file);
  const read = readSettings(file);
  assert.ok(read.kind === "file" && read.bytes.equals(onDisk));
  const r = writeSettings({ file, expected: old, newText: "{}\n", now: NOW });
  assert.ok(r.ok && r.backup !== null);
  assert.ok(readFileSync(r.backup).equals(onDisk));

  // A file with bytes that are not UTF-8 is refused before anything is written (W3), so no
  // write ever backs one up; the backup function itself still copies such bytes unchanged.
  const bad = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0xc3, 0x28, 0x80, 0x22, 0x7d, 0x00, 0x0a]);
  const b = folder();
  writeFileSync(b.file, bad);
  assert.ok(!Buffer.from(bad.toString("utf8"), "utf8").equals(bad), "decoding and encoding again would change these bytes");
  const backup = makeBackup(b.file, readFileSync(b.file), NOW);
  assert.equal(backup, join(b.dir, BACKUP));
  assert.ok(readFileSync(backup!).equals(bad));
  assert.equal(mode(backup!), 0o600);
  assert.deepEqual(writeSettings({ file: b.file, expected: bad.toString("utf8"), newText: "{}\n", now: NOW }), { ok: false, problem: "unreadable", backup: null });
  assert.ok(readFileSync(b.file).equals(bad));
  assert.deepEqual(readdirSync(b.dir).sort(), ["settings.json", BACKUP]);
  assert.ok(dir.startsWith(root));
});
