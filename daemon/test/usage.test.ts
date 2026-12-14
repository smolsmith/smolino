// M5 U1-U4, U6 (host): statusline filter, wire re-validation, usage merge, heartbeat "usage",
// Bridge routing and logs.
// Forbidden: session_id / cwd / transcript_path / cost / model (or any SECRET marker) in a wire
// line, heartbeat or log; pct > 100 sent; an older window overriding a newer one; a line over
// 1024 bytes; line contents in logs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { filterStatuslineInput, statuslineText, toUsageEvent } from "../src/adapters/claude-code-statusline.ts";
import { HEARTBEAT_MAX_BYTES, USAGE_MIN_MAX } from "../src/config.ts";
import { encodeHeartbeat } from "../src/heartbeat.ts";
import { Bridge } from "../src/bridge.ts";
import { logTime } from "../src/main.ts";
import { UsageTracker, samePct, sameUsage } from "../src/usage.ts";
import { SECRET } from "./fixtures.ts";

// Epoch seconds used as "now" in these tests and two reset times after it.
const NOW_S = 1_800_000_000;
const NOW = NOW_S * 1000;
const R5 = NOW_S + 2 * 3600 + 14 * 60;   // 2 h 14 min later
const R7 = NOW_S + 3 * 86400 + 30;       // 3 days and 30 s later

// Statusline stdin shaped like the docs example (https://code.claude.com/docs/en/statusline
// "Available data"), with a marker in every field that must not leave the process.
function statuslineInput(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    hook_event_name: "Status",
    session_id: `${SECRET}-session-id`,
    transcript_path: `/Users/${SECRET}/t.jsonl`,
    cwd: `/Users/${SECRET}/cwd`,
    model: { id: `${SECRET}-model`, display_name: `${SECRET}-Opus` },
    workspace: { current_dir: `/${SECRET}/a`, project_dir: `/${SECRET}/b` },
    version: "2.1.321",
    output_style: { name: SECRET },
    cost: { total_cost_usd: 98.7654, total_duration_ms: 45000, total_lines_added: 156 },
    context_window: { used_percentage: 8, context_window_size: 200000 },
    rate_limits: {
      five_hour: { used_percentage: 23.5, resets_at: R5 },
      seven_day: { used_percentage: 41.2, resets_at: R7 },
      spend_limit: { used_percentage: 62.8, resets_at: R7, used_usd: 314.12 },
    },
    ...over,
  };
}

// The cost value as it would appear if copied into a line.
const COST_TEXT = "98.7654";

function assertClean(line: string): void {
  assert.ok(!line.includes(SECRET), `leak: ${line}`);
  assert.ok(!line.includes(COST_TEXT), `cost leak: ${line}`);
  assert.ok(!line.includes("314.12"), `spend leak: ${line}`);
}

test("U1 filter keeps only the four rate-limit numbers", () => {
  const w = filterStatuslineInput(statuslineInput());
  assert.ok(w !== null);
  assert.deepEqual(Object.keys(w).sort(), ["agent", "five_hour", "seven_day", "src", "v"]);
  assert.deepEqual(Object.keys(w.five_hour!).sort(), ["pct", "resets_at"]);
  assert.deepEqual(Object.keys(w.seven_day!).sort(), ["pct", "resets_at"]);
  assert.deepEqual(w.five_hour, { pct: 23.5, resets_at: R5 });
  assert.deepEqual(w.seven_day, { pct: 41.2, resets_at: R7 });
  const line = JSON.stringify(w);
  assertClean(line);
  for (const k of ["session_id", "cwd", "transcript_path", "cost", "model", "workspace", "spend_limit", "context_window"]) {
    assert.ok(!line.includes(k), `key ${k} on the wire`);
  }
});

test("U2 absent, partial and malformed rate limits", () => {
  assert.equal(filterStatuslineInput(statuslineInput({ rate_limits: undefined })), null);
  assert.equal(filterStatuslineInput(null), null);
  assert.equal(filterStatuslineInput([1, 2]), null);
  assert.equal(filterStatuslineInput(statuslineInput({ rate_limits: "x" })), null);
  assert.equal(filterStatuslineInput(statuslineInput({ rate_limits: {} })), null);

  const only5 = filterStatuslineInput(statuslineInput({ rate_limits: { five_hour: { used_percentage: 5, resets_at: R5 } } }));
  assert.deepEqual(Object.keys(only5!).sort(), ["agent", "five_hour", "src", "v"]);

  const bad = [
    { used_percentage: Number.NaN, resets_at: R5 },
    { used_percentage: -1, resets_at: R5 },
    { used_percentage: "50", resets_at: R5 },
    { used_percentage: 50, resets_at: R5 + 0.5 },
    { used_percentage: 50, resets_at: 12345 },
    { used_percentage: 50 },
    { resets_at: R5 },
  ];
  for (const b of bad) {
    assert.equal(filterStatuslineInput(statuslineInput({ rate_limits: { five_hour: b } })), null, JSON.stringify(b));
  }
  const over = filterStatuslineInput(statuslineInput({ rate_limits: { five_hour: { used_percentage: 130, resets_at: R5 } } }));
  assert.equal(over!.five_hour!.pct, 100, "clamped to 100");

  // daemon side re-validation of socket input
  assert.equal(toUsageEvent({ v: 1, src: "statusline", agent: "other", five_hour: { pct: 1, resets_at: R5 } }), null);
  assert.equal(toUsageEvent({ v: 1, src: "hook", agent: "claude-code", five_hour: { pct: 1, resets_at: R5 } }), null);
  assert.equal(toUsageEvent({ v: 1, src: "statusline", agent: "claude-code" }), null);
  assert.equal(toUsageEvent({ v: 1, src: "statusline", agent: "claude-code", five_hour: { pct: -3, resets_at: R5 } }), null);
  assert.deepEqual(
    toUsageEvent({ v: 1, src: "statusline", agent: "claude-code", seven_day: { pct: 500, resets_at: R7 }, five_hour: "x" })?.windows,
    [{ window: "7d", pct: 100, resetsAt: R7 }],
  );
});

test("U3 merge: later window wins, same window higher pct wins, expiry at resets_at", () => {
  const t = new UsageTracker();
  const ev = (pct: number, resetsAt: number) => ({ agent: "a", windows: [{ window: "5h" as const, pct, resetsAt }] });
  t.apply(ev(30, R5), NOW);
  t.apply(ev(20, R5), NOW);            // idle session, older lower value
  assert.equal(t.view(NOW)?.["5h"]?.pct, 30);
  t.apply(ev(40, R5), NOW);
  assert.equal(t.view(NOW)?.["5h"]?.pct, 40);
  t.apply(ev(90, R5 - 3600), NOW);     // a reading from the previous window
  assert.equal(t.view(NOW)?.["5h"]?.pct, 40, "older window must not override");
  t.apply(ev(2, R5 + 5 * 3600), NOW);  // the next window: lower pct, later reset
  assert.equal(t.view(NOW)?.["5h"]?.pct, 2);

  const u = new UsageTracker();
  u.apply(ev(10, R5), NOW);
  u.apply(ev(99, NOW_S - 1), NOW);     // already past: ignored
  assert.equal(u.view(NOW)?.["5h"]?.pct, 10);
  assert.equal(u.view(R5 * 1000), undefined, "gone at resets_at");
  u.expire(R5 * 1000);
  assert.equal(u.view(NOW), undefined, "expire() removed it");
});

test("U4 heartbeat usage: ints, minutes rounded up, keys only when known, <= 1024 bytes", () => {
  const snap = { total: 1, running: 1, waiting: 0, completed: false, msg: "Bash" };
  const plain = JSON.parse(encodeHeartbeat(snap));
  assert.equal("usage" in plain, false, "no usage key without data");
  assert.equal("usage" in JSON.parse(encodeHeartbeat(snap, {})), false);

  const t = new UsageTracker();
  t.apply({ agent: "a", windows: [{ window: "5h", pct: 23.5, resetsAt: R5 }, { window: "7d", pct: 41.2, resetsAt: R7 }] }, NOW);
  const v = t.view(NOW)!;
  assert.deepEqual(v["5h"], { pct: 24, min: 134 });
  assert.deepEqual(v["7d"], { pct: 41, min: 3 * 1440 + 1 }, "30 s rounds up to a minute");
  const line = encodeHeartbeat(snap, v);
  assert.deepEqual(JSON.parse(line).usage, { "5h": { pct: 24, min: 134 }, "7d": { pct: 41, min: 4321 } });

  const far = new UsageTracker();
  far.apply({ agent: "a", windows: [{ window: "7d", pct: 100, resetsAt: NOW_S + 40 * 86400 }] }, NOW);
  assert.equal(far.view(NOW)!["7d"]!.min, USAGE_MIN_MAX, "capped");

  const worst = encodeHeartbeat(
    { total: 255, running: 255, waiting: 255, completed: true, msg: "x".repeat(40) },
    { "5h": { pct: 100, min: USAGE_MIN_MAX }, "7d": { pct: 100, min: USAGE_MIN_MAX } },
  );
  assert.ok(Buffer.byteLength(worst) <= HEARTBEAT_MAX_BYTES);
  assert.ok(Buffer.byteLength(worst) <= 200, `worst case ${Buffer.byteLength(worst)} bytes`);

  assert.ok(sameUsage(undefined, undefined));
  assert.ok(!sameUsage(undefined, v));
  assert.ok(!sameUsage(v, { ...v, "5h": { pct: 24, min: 133 } }));
  assert.ok(samePct(v, { ...v, "5h": { pct: 24, min: 133 } }), "minute change is not a pct change");
});

test("U6 bridge: statusline routed, countdown resent, logs numbers only with open/expire labels", () => {
  const sent: string[] = [];
  const logs: string[] = [];
  const b = new Bridge((l) => { sent.push(l); return true; }, (m) => logs.push(m));
  b.resend(NOW);
  assert.equal(logs[0], "open: total=0 running=0 waiting=0 completed=false state=sleep sub=0");

  const wire = JSON.stringify(filterStatuslineInput(statuslineInput()));
  b.onLine(wire, NOW + 100);
  assert.equal(sent.length, 2, "usage change sends at once");
  assert.deepEqual(JSON.parse(sent[1]).usage, { "5h": { pct: 24, min: 134 }, "7d": { pct: 41, min: 4321 } });
  assert.deepEqual(logs.slice(1), ["usage: 5h=24 7d=41"]);

  b.onLine(wire, NOW + 200);           // same values again: nothing new
  assert.equal(sent.length, 2);

  b.tick(NOW + 60_000);                // countdown 134 -> 133: sent, not logged
  assert.equal(sent.length, 3);
  assert.equal(JSON.parse(sent[2]).usage["5h"].min, 133);
  assert.equal(logs.length, 2, "minute countdown is not logged");

  b.tick(R5 * 1000);                   // 5h window over
  const last = JSON.parse(sent[sent.length - 1]);
  assert.deepEqual(Object.keys(last.usage), ["7d"]);
  assert.equal(logs[logs.length - 1], "usage: 5h=- 7d=41");

  // session change from the timer is labelled "expire"
  const b2 = new Bridge(() => true, (m) => logs.push(m));
  b2.onLine(JSON.stringify({ v: 1, src: "hook", agent: "claude-code", event: "Stop", session: "0123456789abcdef" }), 0);
  b2.tick(20_000);
  assert.equal(logs[logs.length - 1], "expire: total=1 running=0 waiting=0 completed=false state=idle sub=0");

  b.onLine('{"v":1,"src":"statusline","agent":"claude-code","five_hour":{"pct":"SECRET","resets_at":1}}', NOW);
  assert.equal(logs[logs.length - 1], "ipc: ignored src=statusline");
  for (const l of [wire, ...sent, ...logs]) assertClean(l);
});

test("U6 log time is local HH:MM:SS", () => {
  const d = new Date(2026, 10, 10, 9, 5, 7); // local time
  assert.equal(logTime(d), "09:05:07");
});

test("D3 status line text", () => {
  assert.equal(statuslineText(filterStatuslineInput(statuslineInput())), "5h 24% · 7d 41%");
  assert.equal(statuslineText(null), "");
  const only7 = filterStatuslineInput(statuslineInput({ rate_limits: { seven_day: { used_percentage: 0.4, resets_at: R7 } } }));
  assert.equal(statuslineText(only7), "7d 0%");
});
