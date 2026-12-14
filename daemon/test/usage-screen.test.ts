// Contract Q (host): the data for the board's usage screen (docs/decisions/0005-usage-screen.md).
//   D1  the status line's session line carries the hashed session, ctx and mdl, nothing else
//   D2  its session id is the one the hooks send
//   D3  tool counts: short labels only, MCP and unknown tools grouped, a new day starts over
//   D4  per-session numbers: the session that reported last, dropped on end and expiry
//   D5  heartbeat "q": only for a board with use=1, values outside their rule left out, no
//       extra heartbeat for a tool call or a session line
//   D7  usage age
// Forbidden: the raw session_id, cwd, transcript_path, workspace, cost, line counts or a raw
// MCP / unknown tool name in a wire line or heartbeat; a "q" for a board without use=1; a
// heartbeat per tool call; a line over 1024 bytes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { filterHookInput, toAgentEvent } from "../src/adapters/claude-code.ts";
import { filterSessionInput, filterStatuslineInput, toSessionEvent } from "../src/adapters/claude-code-statusline.ts";
import { HEARTBEAT_MAX_BYTES, KEEPALIVE_MS, SESSION_EXPIRE_MS } from "../src/config.ts";
import { Bridge } from "../src/bridge.ts";
import { encodeHeartbeat } from "../src/heartbeat.ts";
import { SessionStats } from "../src/session-stats.ts";
import { TOOL_COUNT_MAX, ToolCounter, toolLabel } from "../src/tool-counter.ts";
import { USAGE_AGE_MAX_S, UsageTracker } from "../src/usage.ts";
import { SECRET } from "./fixtures.ts";

const NOW_S = 1_800_000_000;
const NOW = NOW_S * 1000;
const SID = `${SECRET}-0b1c2d3e-session-id`;

// The status line docs' example input ("Available data", read 2026-11-21) with a marker in
// every field that must not leave the status line process. model.display_name is sent
// (decision 7), so it carries none.
function docInput(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cwd: `/Users/${SECRET}/cwd`,
    session_id: SID,
    session_name: `${SECRET}-name`,
    transcript_path: `/Users/${SECRET}/t.jsonl`,
    model: { id: `${SECRET}-model-id`, display_name: "Opus" },
    workspace: { current_dir: `/Users/${SECRET}/cwd`, project_dir: `/Users/${SECRET}/p`, added_dirs: [`/Users/${SECRET}/x`],
                 git_worktree: SECRET, repo: { host: "github.com", owner: SECRET, name: SECRET } },
    version: "2.1.400",
    output_style: { name: SECRET },
    cost: { total_cost_usd: 0.01234, total_duration_ms: 45000, total_api_duration_ms: 2300, total_lines_added: 156, total_lines_removed: 23 },
    context_window: { total_input_tokens: 15500, total_output_tokens: 1200, context_window_size: 200000, used_percentage: 8,
                      remaining_percentage: 92, current_usage: { input_tokens: 8500, output_tokens: 1200 } },
    exceeds_200k_tokens: false,
    rate_limits: { five_hour: { used_percentage: 23.5, resets_at: NOW_S + 3600 }, seven_day: { used_percentage: 41.2, resets_at: NOW_S + 86400 } },
    ...over,
  };
}
const NOT_SENT = [SECRET, "0.01234", "45000", "2300", "156", "15500", "200000", "8500", "2.1.400"];

function hook(event: string, extra: Record<string, unknown> = {}, sid = SID): string {
  return JSON.stringify(filterHookInput({ hook_event_name: event, session_id: sid, ...extra })) + "\n";
}

test("D1 session line: ses, ctx, mdl only; nothing else of the input", () => {
  const w = filterSessionInput(docInput())!;
  assert.deepEqual(Object.keys(w), ["v", "src", "agent", "ses", "ctx", "mdl"]);
  assert.deepEqual([w.v, w.src, w.agent, w.ctx, w.mdl], [1, "session", "claude-code", 8, "Opus"]);
  assert.match(w.ses, /^[0-9a-f]{16}$/);
  const line = JSON.stringify(w);
  for (const n of NOT_SENT) assert.ok(!line.includes(n), `${n} leaked into ${line}`);
  // The usage line from the same input is still the M5 one.
  assert.deepEqual(Object.keys(filterStatuslineInput(docInput())!).sort(), ["agent", "five_hour", "seven_day", "src", "v"]);
});

test("D1 session line: absent, null and odd values", () => {
  assert.equal(filterSessionInput(docInput({ session_id: undefined })), null, "no session id");
  assert.equal(filterSessionInput(docInput({ session_id: "" })), null);
  assert.equal(filterSessionInput(docInput({ model: undefined, context_window: undefined })), null, "nothing to send");
  const early = filterSessionInput(docInput({ context_window: { used_percentage: null } }))!;
  assert.deepEqual(Object.keys(early), ["v", "src", "agent", "ses", "mdl"], "ctx null early in a session: left out");
  assert.equal(filterSessionInput(docInput({ context_window: { used_percentage: 150 } }))!.ctx, undefined);
  assert.equal(filterSessionInput(docInput({ context_window: { used_percentage: "61" } }))!.ctx, undefined);
  assert.equal(filterSessionInput(docInput({ context_window: { used_percentage: 61.5 } }))!.ctx, 62);
  assert.equal(filterSessionInput(docInput({ model: { display_name: "Opus ✨ 5.5" } }))!.mdl, "Opus ? 5.5");
  assert.equal(filterSessionInput(docInput({ model: { display_name: "Claude Opus 5.5 (1M context)" } }))!.mdl, "Claude Opus");
  assert.equal(filterSessionInput(docInput({ model: { display_name: "   " } }))!.mdl, undefined);
  assert.equal(filterSessionInput(docInput({ model: { display_name: 42 } }))!.mdl, undefined);
  assert.equal(filterSessionInput("not an object"), null);
});

test("D1 daemon side: the session line is checked again", () => {
  const good = filterSessionInput(docInput())!;
  assert.deepEqual(toSessionEvent(JSON.parse(JSON.stringify(good))), { agent: "claude-code", session: good.ses, ctx: 8, mdl: "Opus" });
  for (const bad of [
    { ...good, v: 2 }, { ...good, src: "statusline" }, { ...good, agent: "other" }, { ...good, ses: SID },
    { ...good, ses: "ABCDEF0123456789" }, { ...good, ctx: 8.5 }, { ...good, ctx: 101 }, { ...good, ctx: "8" },
    { ...good, mdl: "x".repeat(13) }, { ...good, mdl: "a\nb" }, { ...good, mdl: "" },
    { v: 1, src: "session", agent: "claude-code", ses: good.ses },
  ]) assert.equal(toSessionEvent(bad), null, JSON.stringify(bad));
});

test("D2 the session line names a session the way the hooks do", () => {
  const fromHook = JSON.parse(hook("SessionStart")).session;
  assert.equal(filterSessionInput(docInput())!.ses, fromHook);
});

test("D3 tool labels: built-in short names, MCP and unknown grouped", () => {
  assert.equal(toolLabel("Bash"), "Bash");
  assert.equal(toolLabel("WebSearch"), "Web");
  assert.equal(toolLabel("NotebookEdit"), "Notebook");
  assert.equal(toolLabel("mcp"), "MCP");
  assert.equal(toolLabel("MySecretTool"), "Other");
  assert.equal(toolLabel(undefined), "Other");
  assert.equal(toolLabel("constructor"), "Other", "no object prototype keys");
  // Through the real hook path: the MCP server name is gone before the daemon.
  const ev = toAgentEvent(JSON.parse(hook("PreToolUse", { tool_name: `mcp__${SECRET}server__do`, tool_input: { cmd: SECRET } })))!;
  const c = new ToolCounter(() => "d1");
  c.count(ev.tool, NOW);
  assert.deepEqual(c.top(NOW), [["MCP", 1]]);
});

test("D3 tool counts: largest first, ties by label, capped, a new day starts over", () => {
  let day = "d1";
  const c = new ToolCounter(() => day);
  assert.deepEqual(c.top(NOW), []);
  for (const [t, n] of [["Read", 3], ["Bash", 5], ["Edit", 3], ["Grep", 1], ["MultiEdit", 1]] as const) {
    for (let i = 0; i < n; i++) c.count(t, NOW);
  }
  assert.deepEqual(c.top(NOW), [["Bash", 5], ["Edit", 4], ["Read", 3]]);
  assert.equal(c.top(NOW, 5).length, 4);
  day = "d2";
  assert.deepEqual(c.top(NOW), [], "midnight: nothing yet today");
  c.count("Bash", NOW);
  assert.deepEqual(c.top(NOW), [["Bash", 1]]);
  for (let i = 0; i < TOOL_COUNT_MAX + 10; i++) c.count("Read", NOW);
  assert.deepEqual(c.top(NOW)[0], ["Read", TOOL_COUNT_MAX]);
});

test("D4 per-session numbers: last reporter wins, ctx unknown is unknown, end and expiry drop", () => {
  const s = new SessionStats();
  assert.equal(s.latest(), undefined);
  s.apply({ agent: "a", session: "aaaaaaaaaaaaaaaa", ctx: 40, mdl: "Opus" }, NOW);
  s.apply({ agent: "a", session: "bbbbbbbbbbbbbbbb", ctx: 70, mdl: "Sonnet" }, NOW + 1000);
  assert.deepEqual(s.latest(), { ctx: 70, mdl: "Sonnet" });
  s.apply({ agent: "a", session: "aaaaaaaaaaaaaaaa", ctx: 41, mdl: "Opus" }, NOW + 1000);
  assert.deepEqual(s.latest(), { ctx: 41, mdl: "Opus" }, "same millisecond: the later report");
  s.apply({ agent: "a", session: "aaaaaaaaaaaaaaaa", mdl: "Opus" }, NOW + 2000);
  assert.deepEqual(s.latest(), { mdl: "Opus" }, "after /compact: ctx not known, not the old 41");
  s.drop("aaaaaaaaaaaaaaaa");
  assert.deepEqual(s.latest(), { ctx: 70, mdl: "Sonnet" });
  s.expire(NOW + 1000 + SESSION_EXPIRE_MS);
  assert.equal(s.latest(), undefined);
  assert.equal(s.size, 0);
});

function bridgeWith(use: number | null) {
  const sent: string[] = [];
  const logs: string[] = [];
  const b = new Bridge((l) => { sent.push(l); return true; }, (m) => logs.push(m), { dayOf: () => "d1" });
  b.setBoardProtocol(2, NOW, 2, 1, use);
  return { b, sent, logs, last: () => JSON.parse(sent.at(-1)!) as Record<string, unknown> };
}

test("D5 a board without use=1 never gets q, and its lines are the ones before contract Q", () => {
  for (const use of [null, 0]) {
    const { b, sent } = bridgeWith(use);
    b.onLine(JSON.stringify(filterStatuslineInput(docInput())), NOW);
    b.onLine(JSON.stringify(filterSessionInput(docInput())), NOW);
    b.onLine(hook("PreToolUse", { tool_name: "Bash" }), NOW);
    b.tick(NOW + KEEPALIVE_MS);
    assert.ok(sent.length > 0);
    for (const l of sent) assert.ok(!l.includes('"q"'), l);
    const view = b.view(NOW + KEEPALIVE_MS);
    assert.equal(sent.at(-1), encodeHeartbeat(view.snapshot, view.usage, 2), "same bytes as without contract Q");
  }
});

test("D5 a board with use=1: q on the next heartbeat, no line of its own for tools or sessions", () => {
  const { b, sent, logs, last } = bridgeWith(1);
  b.onLine(JSON.stringify(filterStatuslineInput(docInput())), NOW);
  assert.deepEqual(last().q, { age: 0 }, "usage known, nothing else yet");
  b.onLine(hook("PreToolUse", { tool_name: "Bash", tool_input: { command: SECRET } }), NOW);
  const afterFirstTool = sent.length;
  for (let i = 1; i < 20; i++) b.onLine(hook("PreToolUse", { tool_name: "Bash" }), NOW + i);
  b.onLine(JSON.stringify(filterSessionInput(docInput())), NOW + 30);
  assert.equal(sent.length, afterFirstTool, "19 more tool calls and a session line: no heartbeat");
  b.tick(NOW + 30_000);   // keepalive (the first tool call's heartbeat was at NOW)
  assert.equal(sent.length, afterFirstTool + 1);
  assert.deepEqual(last().q, { age: 30, ctx: 8, mdl: "Opus", tl: [["Bash", 20]] });
  for (const l of [...sent, ...logs]) for (const n of NOT_SENT) assert.ok(!l.includes(n), `${n} in ${l}`);
  // SessionEnd drops that session's numbers.
  b.onLine(hook("SessionEnd", { reason: "other" }), NOW + 31_000);
  assert.deepEqual(last().q, { age: 31, tl: [["Bash", 20]] });
  for (const l of sent) assert.ok(Buffer.byteLength(l) <= HEARTBEAT_MAX_BYTES);
});

test("D5 q: no age without usage, a bad session line ignored and logged without its content", () => {
  const { b, logs, last } = bridgeWith(1);
  b.onLine(JSON.stringify(filterSessionInput(docInput())), NOW);
  b.tick(NOW + KEEPALIVE_MS);
  assert.deepEqual(last().q, { ctx: 8, mdl: "Opus" }, "no usage known: no age");
  b.onLine(JSON.stringify({ v: 1, src: "session", agent: "claude-code", ses: SID, ctx: 9 }), NOW + 1);
  assert.ok(logs.includes("ipc: ignored src=session"));
  for (const l of logs) assert.ok(!l.includes(SECRET));
});

test("D5 encode: values outside their rule are left out, an empty q is no q", () => {
  const snap = { total: 1, running: 0, waiting: 0, completed: false, msg: "", state: "idle" as const, sub: 0 };
  const line = (q: Parameters<typeof encodeHeartbeat>[3]) => JSON.parse(encodeHeartbeat(snap, undefined, 2, q)).q;
  assert.equal(line(undefined), undefined);
  assert.equal(line({}), undefined);
  assert.equal(line({ age: -1, ctx: 101, mdl: "a\nb" }), undefined);
  assert.deepEqual(line({ age: USAGE_AGE_MAX_S, ctx: 0, mdl: "x".repeat(12) }), { age: USAGE_AGE_MAX_S, ctx: 0, mdl: "x".repeat(12) });
  assert.equal(line({ age: USAGE_AGE_MAX_S + 1 }), undefined);
  assert.equal(line({ age: 1.5 }), undefined);
  assert.equal(line({ mdl: "x".repeat(13) }), undefined);
  assert.deepEqual(line({ tl: [["Web Search", 1], ["Bash", -1], ["Edit", 65_536], ["Read", 2], ["Grep", 1], ["Glob", 1], ["Write", 1]] }),
    { tl: [["Read", 2], ["Grep", 1], ["Glob", 1]] }, "bad pairs dropped, then at most three");
  assert.equal(line({ tl: [["Notebooks", 1]] }), undefined, "label over 8 letters");
});

test("D7 usage age: from the arrival of a usable reading, capped, unknown for a stored file without time", () => {
  const u = new UsageTracker();
  assert.equal(u.ageS(NOW), undefined);
  const ev = { agent: "x", windows: [{ window: "5h" as const, pct: 10, resetsAt: NOW_S + 3600 }] };
  u.apply(ev, NOW);
  assert.equal(u.ageS(NOW + 125_900), 125);
  u.apply(ev, NOW + 60_000);
  assert.equal(u.ageS(NOW + 125_900), 65, "the same numbers again still count as a reading");
  u.apply({ agent: "x", windows: [{ window: "5h", pct: 10, resetsAt: NOW_S - 1 }] }, NOW + 90_000);
  assert.equal(u.ageS(NOW + 125_900), 65, "an expired window is not a reading");
  u.apply(ev, NOW + 100_000, NOW + 10_000);
  assert.equal(u.lastReadAt(), NOW + 60_000, "an older stored time never moves it back");
  assert.equal(u.ageS(NOW + 60_000 + 10 * 86_400_000), USAGE_AGE_MAX_S);
  assert.equal(u.ageS(NOW), 0, "a clock that went back: 0, not negative");
  const stored = new UsageTracker();
  stored.apply(ev, NOW, null);
  assert.equal(stored.ageS(NOW), undefined);
  assert.ok(stored.view(NOW) !== undefined, "the numbers are still taken");
});
