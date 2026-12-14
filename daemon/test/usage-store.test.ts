// The last known usage across restarts (contract 2026-11-15). Everything stays inside a
// temporary SMOLINO_HOME.
// Pass: a daemon started after another one shows the usage the first one knew; a window
// past its reset time is not taken; a damaged file means "nothing stored".
// Forbidden: "no usage" after a restart inside the window; a value from a damaged or
// out-of-range file; a write per tick; a daemon that stops because the file cannot be
// written; a file outside SMOLINO_HOME; --dry-run reading or writing the file.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { filterHookInput } from "../src/adapters/claude-code.ts";
import { filterStatuslineInput } from "../src/adapters/claude-code-statusline.ts";
import { USAGE_AT_SAVE_MS } from "../src/config.ts";
import { startDaemon } from "../src/main.ts";
import { loadUsage, loadUsageFile, saveUsage, usagePath } from "../src/usage-store.ts";
import { UsageTracker } from "../src/usage.ts";
import { loadFixture } from "./fixtures.ts";

const dir = mkdtempSync(join(tmpdir(), "smolino-usage-"));
const saved = process.env.SMOLINO_HOME;
before(() => { process.env.SMOLINO_HOME = join(dir, "home"); });
after(() => {
  if (saved === undefined) delete process.env.SMOLINO_HOME; else process.env.SMOLINO_HOME = saved;
  try { chmodSync(join(dir, "ro"), 0o700); } catch { /* not made */ }
  rmSync(dir, { recursive: true, force: true });
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowS = (): number => Math.floor(Date.now() / 1000);
function statusline(sock: string, five: [pct: number, resetsAt: number], seven?: [number, number]): Promise<void> {
  const rate_limits: Record<string, unknown> = { five_hour: { used_percentage: five[0], resets_at: five[1] } };
  if (seven !== undefined) rate_limits.seven_day = { used_percentage: seven[0], resets_at: seven[1] };
  return new Promise((resolve) => {
    const c = connect(sock);
    c.on("error", () => resolve());
    c.on("close", () => resolve());
    // The line statusline.ts sends: Claude Code's status line input through the real filter.
    c.on("connect", () => c.end(JSON.stringify(filterStatuslineInput({ rate_limits })) + "\n"));
  });
}

// A hook event (a session starts): the daemon's state changes, the usage does not.
function hookEvent(sock: string): Promise<void> {
  const step = loadFixture("two-sessions.jsonl").find((s) => !s.tick && filterHookInput(s.input, s.argv) !== null)!;
  return new Promise((resolve) => {
    const c = connect(sock);
    c.on("error", () => resolve());
    c.on("close", () => resolve());
    c.on("connect", () => c.end(JSON.stringify(filterHookInput(step.input, step.argv)) + "\n"));
  });
}

test("US1 file: what is saved is read back; the path is in SMOLINO_HOME; private", () => {
  assert.equal(usagePath(), join(dir, "home", "usage.json"));
  assert.deepEqual(loadUsage(), [], "no file yet");
  const readings = [{ window: "5h" as const, pct: 24.5, resetsAt: 1_900_000_000 }, { window: "7d" as const, pct: 41, resetsAt: 1_900_500_000 }];
  assert.equal(saveUsage(readings), true);
  assert.deepEqual(loadUsage(), readings);
  assert.equal(readFileSync(usagePath(), "utf8"), '{"v":1,"windows":[{"window":"5h","pct":24.5,"resetsAt":1900000000},{"window":"7d","pct":41,"resetsAt":1900500000}]}\n');
  assert.equal(statSync(usagePath()).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(dir, "home")), ["usage.json"], "no temporary file left");
  assert.equal(saveUsage([]), true);
  assert.deepEqual(loadUsage(), []);
});

test("US2 a damaged or unexpected file is nothing stored", () => {
  const file = join(dir, "bad.json");
  const ok = { window: "5h", pct: 10, resetsAt: 1_900_000_000 };
  const bad: unknown[] = [
    "{ nope", "", "null", "[]", "5", { v: 2, windows: [ok] }, { windows: [ok] }, { v: 1 }, { v: 1, windows: {} }, { v: 1, windows: [null] },
    { v: 1, windows: ["5h"] }, { v: 1, windows: [{ ...ok, window: "1h" }] }, { v: 1, windows: [{ ...ok, window: 5 }] },
    { v: 1, windows: [{ ...ok, pct: 101 }] }, { v: 1, windows: [{ ...ok, pct: -1 }] }, { v: 1, windows: [{ ...ok, pct: "10" }] },
    { v: 1, windows: [{ ...ok, pct: null }] }, { v: 1, windows: [{ ...ok, resetsAt: 0 }] }, { v: 1, windows: [{ ...ok, resetsAt: 1.5 }] },
    { v: 1, windows: [{ ...ok, resetsAt: "1900000000" }] }, { v: 1, windows: [{ ...ok, resetsAt: 1e300 }] },
    { v: 1, windows: [ok, ok] }, { v: 1, windows: [ok, { ...ok, window: "7d" }, { ...ok, window: "7d" }] },
    { v: 1, windows: [ok, { ...ok, window: "7d", pct: 500 }] },
  ];
  for (const b of bad) {
    writeFileSync(file, typeof b === "string" ? b : JSON.stringify(b));
    assert.deepEqual(loadUsage(file), [], typeof b === "string" ? b : JSON.stringify(b));
  }
  writeFileSync(file, JSON.stringify({ v: 1, windows: [ok], pad: "x".repeat(5000) }));
  assert.deepEqual(loadUsage(file), [], "larger than the limit");
  writeFileSync(file, JSON.stringify({ v: 1, windows: [ok] }));
  assert.deepEqual(loadUsage(file), [ok]);
  mkdirSync(join(dir, "as-dir.json"));
  assert.deepEqual(loadUsage(join(dir, "as-dir.json")), []);
});

test("US3 tracker: readings() is what apply() took, expired windows are not taken back", () => {
  const t = new UsageTracker();
  assert.deepEqual(t.readings(), []);
  t.apply({ agent: "a", windows: [{ window: "7d", pct: 41, resetsAt: 2_000 }, { window: "5h", pct: 24, resetsAt: 1_000 }] }, 0);
  assert.deepEqual(t.readings(), [{ window: "5h", pct: 24, resetsAt: 1_000 }, { window: "7d", pct: 41, resetsAt: 2_000 }]);
  const again = new UsageTracker();
  again.apply({ agent: "stored", windows: t.readings() }, 1_500_000);      // the 5h window ended at 1,000,000 ms
  assert.deepEqual(again.readings(), [{ window: "7d", pct: 41, resetsAt: 2_000 }]);
  assert.deepEqual(again.view(1_500_000), { "7d": { pct: 41, min: 9 } });
});

test("US4 a restarted daemon shows the usage the one before knew; a newer reading replaces it", async () => {
  const file = usagePath();
  rmSync(file, { force: true });
  const reset5 = nowS() + 3_600, reset7 = nowS() + 86_400;
  const logs: string[] = [];
  const first = await startDaemon({ socket: join(dir, "u4a.sock"), log: () => {} });
  try {
    assert.deepEqual(first.state().usage, undefined);
    assert.equal(existsSync(file), false, "nothing written while nothing is known");
    await statusline(first.socket, [24, reset5], [41, reset7]);
    await wait(50);
    assert.deepEqual(loadUsage(file), [{ window: "5h", pct: 24, resetsAt: reset5 }, { window: "7d", pct: 41, resetsAt: reset7 }]);
  } finally { await first.stop(); }

  const inoBefore = statSync(file).ino;
  const second = await startDaemon({ socket: join(dir, "u4b.sock"), log: (m) => logs.push(m) });
  try {
    await hookEvent(second.socket);
    await wait(50);
    assert.equal(second.state().snapshot.total, 1);
    assert.equal(statSync(file).ino, inoBefore, "what was just read is not written back");
    const u = second.state().usage!;
    assert.deepEqual([u["5h"]!.pct, u["7d"]!.pct], [24, 41], "known at once, before any status line update");
    assert.ok(u["5h"]!.min >= 59 && u["5h"]!.min <= 60);
    assert.ok(logs.some((m) => m === "usage: 2 of 2 stored window(s) still valid"));
    await statusline(second.socket, [30, reset5]);
    await wait(50);
    assert.equal(second.state().usage!["5h"]!.pct, 30);
    assert.equal(loadUsage(file).find((r) => r.window === "5h")!.pct, 30);
    await statusline(second.socket, [12, reset5]);          // an older, lower value from an idle session
    await wait(50);
    assert.equal(second.state().usage!["5h"]!.pct, 30, "the usual merge rule still holds");
  } finally { await second.stop(); }
});

test("US5 a window past its reset time is not shown after a restart", async () => {
  const file = usagePath();
  saveUsage([{ window: "5h", pct: 90, resetsAt: nowS() - 10 }, { window: "7d", pct: 41, resetsAt: nowS() + 86_400 }], file);
  const d = await startDaemon({ socket: join(dir, "u5.sock"), log: () => {} });
  try {
    assert.deepEqual(Object.keys(d.state().usage!), ["7d"]);
  } finally { await d.stop(); }
  saveUsage([{ window: "5h", pct: 90, resetsAt: nowS() - 10 }], file);
  const none = await startDaemon({ socket: join(dir, "u5b.sock"), log: () => {} });
  try { assert.equal(none.state().usage, undefined); } finally { await none.stop(); }
});

test("US6 written when a value changes, not for a repeat and not per tick", async () => {
  const file = usagePath();
  rmSync(file, { force: true });
  const reset = nowS() + 7_200;
  const d = await startDaemon({ socket: join(dir, "u6.sock"), log: () => {} });
  try {
    await statusline(d.socket, [50, reset]);
    await wait(50);
    const stamp = statSync(file).mtimeMs, ino = statSync(file).ino;
    await statusline(d.socket, [50, reset]);
    await statusline(d.socket, [40, reset]);                 // lower: not taken, so nothing new to write
    await hookEvent(d.socket);                               // the state changes, the usage does not
    await wait(1_300);                                       // at least one tick of the daemon's timer
    assert.equal(d.state().snapshot.total, 1);
    assert.deepEqual([statSync(file).mtimeMs, statSync(file).ino], [stamp, ino], "the file was not written again");
    await statusline(d.socket, [51, reset]);
    await wait(50);
    assert.notEqual(statSync(file).ino, ino, "a changed percent is written");
  } finally { await d.stop(); }
});

test("US7 a file that cannot be written does not stop the daemon; --dry-run and null use no file", async () => {
  const ro = join(dir, "ro");
  mkdirSync(ro);
  chmodSync(ro, 0o500);
  const logs: string[] = [];
  const out: string[] = [];
  const reset = nowS() + 3_600;
  const d = await startDaemon({ socket: join(dir, "u7.sock"), usageFile: join(ro, "usage.json"), log: (m) => logs.push(m) });
  try {
    await statusline(d.socket, [10, reset]);
    await wait(50);
    assert.equal(d.state().usage!["5h"]!.pct, 10, "the daemon goes on");
    assert.ok(logs.includes("usage: could not save the last known usage"));
    assert.deepEqual(readdirSync(ro), []);
  } finally { await d.stop(); }

  const file = usagePath();
  saveUsage([{ window: "5h", pct: 77, resetsAt: reset }], file);
  const before = readFileSync(file, "utf8");
  for (const options of [{ dryOut: (l: string) => { out.push(l); } }, { usageFile: null }]) {
    const dry = await startDaemon({ socket: join(dir, "u7b.sock"), log: () => {}, ...options });
    try {
      assert.equal(dry.state().usage, undefined, "the stored value is not read");
      await statusline(dry.socket, [5, reset]);
      await wait(50);
      assert.equal(dry.state().usage!["5h"]!.pct, 5);
    } finally { await dry.stop(); }
    assert.equal(readFileSync(file, "utf8"), before, "and the file is not written");
  }
  assert.ok(out.some((l) => l.includes('"usage"')), "--dry-run still prints heartbeats with the usage");
});

// Contract Q (D7): when the numbers arrived is kept too, so the board's "3m ago" survives a
// restart. Forbidden: a file from before contract Q no longer read; a bad time taken; a
// time from the file that the daemon does not show.
test("US8 the arrival time: saved, read back, optional, checked", async () => {
  const file = join(dir, "at.json");
  const readings = [{ window: "5h" as const, pct: 24, resetsAt: 1_900_000_000 }];
  assert.equal(saveUsage(readings, file, 1_899_999_000_123), true);
  assert.equal(readFileSync(file, "utf8"), '{"v":1,"windows":[{"window":"5h","pct":24,"resetsAt":1900000000}],"at":1899999000123}\n');
  assert.deepEqual(loadUsageFile(file), { windows: readings, at: 1_899_999_000_123 });
  assert.deepEqual(loadUsage(file), readings, "the reader from before contract Q looks at v and windows only");
  saveUsage(readings, file);
  assert.deepEqual(loadUsageFile(file), { windows: readings }, "no time: a file from before contract Q");
  for (const at of [0, -5, 1.5, "1899999000123", null, 1e300]) {
    writeFileSync(file, JSON.stringify({ v: 1, windows: readings, at }));
    assert.deepEqual(loadUsageFile(file), { windows: [] }, `at ${JSON.stringify(at)}`);
  }

  const home = usagePath();
  const at = Date.now() - 180_000;
  saveUsage([{ window: "5h", pct: 33, resetsAt: nowS() + 3_600 }], home, at);
  const d = await startDaemon({ socket: join(dir, "u8.sock"), log: () => {} });
  try {
    assert.equal(d.state().usageReadAt, at, "a restarted daemon knows when its numbers arrived");
    await statusline(d.socket, [34, nowS() + 3_600]);
    await wait(50);
    assert.ok(d.state().usageReadAt! > at);
    assert.ok(loadUsageFile(home).at! > at, "and writes the new time");
  } finally { await d.stop(); }
});

// Refactoring R3 (before main.ts keepUsage moves): the same numbers arriving again are written
// only when their time is USAGE_AT_SAVE_MS or more after the time in the file.
// Forbidden: a write for a repeat inside USAGE_AT_SAVE_MS; no write after it.
test("US9 the same numbers again: the time is written only after USAGE_AT_SAVE_MS", async () => {
  const home = usagePath();
  const reset = nowS() + 3_600;
  for (const [ago, written] of [[USAGE_AT_SAVE_MS - 10_000, false], [USAGE_AT_SAVE_MS + 10_000, true]] as const) {
    const at = Date.now() - ago;
    saveUsage([{ window: "5h", pct: 33, resetsAt: reset }], home, at);
    const ino = statSync(home).ino;
    const d = await startDaemon({ socket: join(dir, "u9.sock"), log: () => {} });
    try {
      await statusline(d.socket, [33, reset]);
      await wait(50);
      assert.ok(d.state().usageReadAt! > at, "the arrival is taken");
      assert.equal(statSync(home).ino !== ino, written, `${ago} ms after the stored time`);
      assert.equal(loadUsageFile(home).at! > at, written);
    } finally { await d.stop(); }
  }
});
