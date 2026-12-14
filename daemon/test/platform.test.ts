// Contract U4 step S1: the platform layer gives on macOS exactly what the callers computed
// before it existed (daemon/src/platform.ts).
// Pass: the socket path, PATH folders, hook-command quoting and the private-file writes are
// the same as the code they replaced.
// Forbidden: a changed default socket path; a quoted path that a shell would expand or that
// ends the quotes; a relative path accepted; a private file readable by others; a temporary
// file left behind; a write that does not go through replaceFile.
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { socketPath } from "../src/config.ts";
import { writeSettings } from "../src/claude/apply.ts";
import { plan } from "../src/claude/plan.ts";
import { ensurePrivateDir, makeWin32, platform, posix, writePrivateAtomic, type Platform } from "../src/platform.ts";

const dir = mkdtempSync(join(tmpdir(), "smolino-platform-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("S1: macOS uses the POSIX rules", { skip: process.platform === "win32" }, () => {
  assert.equal(platform, posix);
});

test("S1: default socket path is still ~/.smolino/daemon.sock", () => {
  const saved = process.env.SMOLINO_SOCKET;
  try {
    delete process.env.SMOLINO_SOCKET;
    assert.equal(socketPath(), join(homedir(), ".smolino", "daemon.sock"));
    process.env.SMOLINO_SOCKET = "/x/y.sock";
    assert.equal(socketPath(), "/x/y.sock");
  } finally {
    if (saved === undefined) delete process.env.SMOLINO_SOCKET; else process.env.SMOLINO_SOCKET = saved;
  }
  assert.equal(posix.ipcPath("/h/.smolino"), "/h/.smolino/daemon.sock");
});

test("S1: PATH folders: split at ':', relative and empty ones dropped, order kept", () => {
  assert.deepEqual(posix.pathDirs("/opt/homebrew/bin:bin::./x:/usr/bin"), ["/opt/homebrew/bin", "/usr/bin"]);
  assert.deepEqual(posix.pathDirs(undefined), []);
  assert.deepEqual(posix.pathDirs(""), []);
  assert.equal(posix.nodeExe, "node");
});

test("S1: hook-command quoting: absolute plain paths only, nothing escaped", () => {
  assert.equal(posix.quoteArg("/Applications/smolino.app/Contents/MacOS/smolino"), "\"/Applications/smolino.app/Contents/MacOS/smolino\"");
  assert.equal(posix.quoteArg("/Volumes/a b/c's/node"), "\"/Volumes/a b/c's/node\"");
  for (const bad of ["node", "./node", "~/node", "/a\"b", "/a$HOME", "/a`id`", "/a\\b", "/a\nb", "/a\rb", "/a\0b", "C:\\node.exe", ""]) {
    assert.throws(() => posix.quoteArg(bad), /cannot be used/, JSON.stringify(bad));
  }
  assert.equal(posix.isAbsolutePath("/usr/bin/node"), true);
  assert.equal(posix.isAbsolutePath("node"), false);
  assert.equal(posix.isAbsolutePath("C:\\x"), false);
});

test("S1: ownsFile: own file yes, another uid no (the path does not matter on POSIX)", () => {
  const f = join(dir, "own");
  writeFileSync(f, "x");
  const st = statSync(f);
  assert.equal(posix.ownsFile(f, st), true);
  assert.equal(posix.ownsFile("/anywhere/else", st), true);
  assert.equal(posix.ownsFile(f, Object.assign(Object.create(Object.getPrototypeOf(st)), st, { uid: st.uid + 1 })), false);
});

test("S1: POSIX may write hook commands; the IPC path is a file; Homebrew node places", () => {
  assert.equal(posix.kind, "posix");
  assert.equal(posix.hookCommands, true);
  assert.equal(posix.ipcIsPipe, false);
  assert.deepEqual(posix.stableNodePaths, ["/opt/homebrew/bin/node", "/usr/local/bin/node"]);
});

test("S1: writePrivateAtomic: 0600, replaces, no temporary file left, goes through replaceFile", () => {
  const home = join(dir, "home");
  ensurePrivateDir(home);
  assert.equal(lstatSync(home).mode & 0o777, 0o700);
  const f = join(home, "a.json");
  writePrivateAtomic(f, "one\n");
  writePrivateAtomic(f, Buffer.from("two\n"));
  assert.equal(readFileSync(f, "utf8"), "two\n");
  assert.equal(statSync(f).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(home), ["a.json"]);

  const calls: [string, string][] = [];
  const spy: Platform = { ...posix, replaceFile: (tmp, dest) => { calls.push([tmp, dest]); posix.replaceFile(tmp, dest); } };
  writePrivateAtomic(f, "three\n", spy);
  assert.deepEqual(calls, [[`${f}.tmp-${process.pid}`, f]]);
  assert.equal(readFileSync(f, "utf8"), "three\n");
  assert.equal(existsSync(`${f}.tmp-${process.pid}`), false);
});

// ---- Contract U4 step S2: the Windows rules, tested here on macOS with stand-ins for rename,
// the wait and the home folder. Not tested: a real Windows pipe, ACLs, rename (step S5).
// Forbidden: a pipe name that shows the user or the home path; a relative, quoted or network
// PATH folder used; a Windows path put in a hook command; a file outside the home accepted;
// endless retries or a failure reported as success; a settings file made or changed on Windows.

const WIN_HOME = "C:\\Users\\Kim";
const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });
const anyStat = statSync(dir);

test("S2 W1: pipe name per home folder, hashed, case-insensitive", () => {
  const w = makeWin32({ home: WIN_HOME });
  const a = w.ipcPath(`${WIN_HOME}\\.smolino`);
  assert.match(a, /^\\\\\.\\pipe\\smolino-[0-9a-f]{16}$/);
  assert.equal(w.ipcPath(`${WIN_HOME}\\.smolino`), a);
  assert.equal(w.ipcPath("c:\\users\\kim\\.smolino"), a);
  assert.notEqual(w.ipcPath("C:\\Users\\Lee\\.smolino"), a);
  assert.ok(!/kim|users/i.test(a), a);
  assert.equal(w.ipcIsPipe, true);
  assert.equal(w.kind, "win32");
});

test("S2 W2: PATH split at ';', drive-absolute folders only, order kept; node.exe", () => {
  const w = makeWin32({ home: WIN_HOME });
  assert.deepEqual(w.pathDirs("C:\\a;rel;;\"C:\\q\";\\\\srv\\x;D:\\b\\;C:/fwd"),["C:\\a", "D:\\b\\"]);
  assert.deepEqual(w.pathDirs(undefined), []);
  assert.equal(w.nodeExe, "node.exe");
  assert.deepEqual(w.stableNodePaths, []);
});

test("S2 W3: Windows paths: drive-absolute only; no hook commands before step S5", () => {
  const w = makeWin32({ home: WIN_HOME });
  assert.equal(w.isAbsolutePath("C:\\Program Files\\nodejs\\node.exe"), true);
  for (const p of ["node.exe", ".\\node.exe", "\\\\srv\\share\\node.exe", "/usr/bin/node", "C:node.exe", ""]) {
    assert.equal(w.isAbsolutePath(p), false, JSON.stringify(p));
  }
  assert.equal(w.hookCommands, false);
  assert.throws(() => w.quoteArg("C:\\Program Files\\nodejs\\node.exe"), /cannot be used/);
});

test("S2 W4: owner rule on Windows: inside the home folder only", () => {
  const w = makeWin32({ home: WIN_HOME });
  assert.equal(w.ownsFile("C:\\Users\\Kim\\.claude\\settings.json", anyStat), true);
  assert.equal(w.ownsFile("c:\\users\\kim\\.smolino\\a.json", anyStat), true);
  assert.equal(w.ownsFile("C:\\Users\\Kim\\..foo\\x", anyStat), true);
  for (const p of [WIN_HOME, "C:\\Users\\Lee\\x", "C:\\Users\\Kim\\..\\Lee\\x", "C:\\Users\\Kimchi\\x",
    "D:\\Users\\Kim\\x", "\\\\srv\\Users\\Kim\\x", "Users\\Kim\\x", ""]) {
    assert.equal(w.ownsFile(p, anyStat), false, p);
  }
  assert.equal(makeWin32({ home: "" }).ownsFile("C:\\x", anyStat), false);
});

test("S2 W5: replaceFile retries EPERM/EBUSY/EACCES a few times, nothing else", () => {
  const run = (codes: (string | null)[]) => {
    const calls: string[] = [];
    const waits: number[] = [];
    let i = 0;
    const w = makeWin32({
      home: WIN_HOME,
      rename: (tmp, dest) => { calls.push(`${tmp}>${dest}`); const c = codes[i++] ?? null; if (c !== null) throw errno(c); },
      sleep: (ms) => { waits.push(ms); },
    });
    let error: string | undefined;
    try { w.replaceFile("t", "d"); } catch (e) { error = (e as NodeJS.ErrnoException).code; }
    return { calls: calls.length, waits, error };
  };
  assert.deepEqual(run(["EPERM", "EBUSY", null]), { calls: 3, waits: [10, 20], error: undefined });
  assert.deepEqual(run(["EACCES", null]), { calls: 2, waits: [10], error: undefined });
  const busy = run(Array(20).fill("EBUSY"));
  assert.equal(busy.error, "EBUSY");
  assert.equal(busy.calls, 5);
  assert.deepEqual(busy.waits, [10, 20, 40, 80]);
  assert.ok(busy.waits.reduce((a, b) => a + b, 0) <= 150);
  assert.deepEqual(run(["ENOENT"]), { calls: 1, waits: [], error: "ENOENT" });
});

test("S2 W6: a failed replace keeps the old file and leaves no temporary file", () => {
  const home = join(dir, "w6");
  ensurePrivateDir(home);
  const f = join(home, "a.json");
  writePrivateAtomic(f, "old\n");
  const failing: Platform = { ...posix, replaceFile: () => { throw errno("EBUSY"); } };
  assert.throws(() => writePrivateAtomic(f, "new\n", failing), /EBUSY/);
  assert.equal(readFileSync(f, "utf8"), "old\n");
  assert.deepEqual(readdirSync(home), ["a.json"]);
});

test("S2 W7: Claude Code connection is off on Windows: no plan, no write, file untouched", () => {
  const w = makeWin32({ home: WIN_HOME });
  const src = { runtime: { kind: "node" as const, node: "/opt/tools/bin/node" }, root: "/work/smolino" };
  assert.deepEqual(plan(null, src, "install", w), { ok: false, problem: "unsupported-os" });
  assert.deepEqual(plan("{}\n", src, "remove", w), { ok: false, problem: "unsupported-os" });
  assert.equal(plan("{}\n", src, "install").ok, true);   // the same input on this Mac still plans

  const conf = join(dir, "w7");
  ensurePrivateDir(conf);
  const file = join(conf, "settings.json");
  assert.deepEqual(writeSettings({ file, expected: null, newText: "{}\n" }, w), { ok: false, problem: "unsupported-os", backup: null });
  assert.equal(existsSync(file), false);
  writeFileSync(file, "{}\n");
  assert.deepEqual(writeSettings({ file, expected: "{}\n", newText: "{\"x\":1}\n" }, w), { ok: false, problem: "unsupported-os", backup: null });
  assert.equal(readFileSync(file, "utf8"), "{}\n");
  assert.deepEqual(readdirSync(conf), ["settings.json"]);
});
