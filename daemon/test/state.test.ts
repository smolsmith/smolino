// T1 (host): fixture replay through the whole pure pipeline
//   hook stdin -> filterHookInput -> wire line -> Bridge.onLine -> SessionTracker -> heartbeat
// Pass: snapshot after every step equals the fixture's expect.
// Forbidden: any SECRET marker (prompt, tool_input, tool_response, transcript_path, cwd, message,
// MCP server name ...) in a wire line, a heartbeat line or a log line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { filterHookInput, sanitizeToolName, toAgentEvent } from "../src/adapters/claude-code.ts";
import { COMPLETED_HOLD_MS, KEEPALIVE_MS, SESSION_EXPIRE_MS } from "../src/config.ts";
import { encodeHeartbeat, sanitizeMsg } from "../src/heartbeat.ts";
import { Bridge, parseWireLine } from "../src/bridge.ts";
import { SessionTracker } from "../src/sessions.ts";
import { SECRET, assertHeartbeatLine, loadFixture } from "./fixtures.ts";

const WIRE_KEYS = new Set(["v", "src", "agent", "event", "session", "tool", "ntype", "error", "sub", "interrupt"]);

function replay(name: string) {
  const wires: string[] = [];
  const sent: string[] = [];
  const logs: string[] = [];
  const bridge = new Bridge((l) => { sent.push(l); return true; }, (m) => logs.push(m));
  for (const step of loadFixture(name)) {
    if (step.tick) {
      bridge.tick(step.t);
    } else {
      const w = filterHookInput(step.input, step.argv);
      if (w !== null) {
        const line = JSON.stringify(w);
        wires.push(line);
        bridge.onLine(line, step.t);
      }
    }
    assert.deepEqual(bridge.tracker.snapshot(step.t), step.expect, `t=${step.t} ${step.argv ?? "tick"}`);
  }
  return { wires, sent, logs };
}

test("T1 two-sessions fixture: state sequence", () => {
  const { sent } = replay("two-sessions.jsonl");
  assert.ok(sent.length > 0);
  sent.forEach(assertHeartbeatLine);
});

test("T1 forbidden: no input content in wire lines, heartbeats or logs", () => {
  const { wires, sent, logs } = replay("two-sessions.jsonl");
  for (const l of [...wires, ...sent, ...logs]) assert.ok(!l.includes(SECRET), `leak: ${l}`);
  for (const l of wires) {
    for (const k of Object.keys(JSON.parse(l))) assert.ok(WIRE_KEYS.has(k), `unexpected wire key ${k}`);
    assert.ok(!l.includes("11111111-aaaa"), "raw session_id must not be sent");
  }
});

test("constants used by the fixture", () => {
  assert.equal(COMPLETED_HOLD_MS, 10_000);
  assert.equal(SESSION_EXPIRE_MS, 1_800_000);
  assert.equal(KEEPALIVE_MS, 10_000);
});

test("tool name filter: [A-Za-z0-9_] only, mcp__* -> mcp", () => {
  assert.equal(sanitizeToolName("Bash"), "Bash");
  assert.equal(sanitizeToolName("web_fetch2"), "web_fetch2");
  assert.equal(sanitizeToolName("mcp__github__create_issue"), "mcp");
  assert.equal(sanitizeToolName("mcp__"), "mcp");
  assert.equal(sanitizeToolName("Bad Name"), undefined);
  assert.equal(sanitizeToolName("Bash\n"), undefined);
  assert.equal(sanitizeToolName("x".repeat(65)), undefined);
  assert.equal(sanitizeToolName(42), undefined);
});

test("filterHookInput rejects junk", () => {
  assert.equal(filterHookInput(null), null);
  assert.equal(filterHookInput([]), null);
  assert.equal(filterHookInput({ hook_event_name: "PreToolUse" }), null, "no session_id");
  assert.equal(filterHookInput({ session_id: "a", hook_event_name: "PostToolBatch" }), null, "unmapped event");
  assert.equal(filterHookInput({ session_id: "a", hook_event_name: "UserPromptExpansion" }), null, "unmapped event");
  // stdin event name wins over argv
  assert.equal(filterHookInput({ session_id: "a", hook_event_name: "Stop" }, "PreToolUse")?.event, "Stop");
  assert.equal(filterHookInput({ session_id: "a" }, "Stop")?.event, "Stop");
});

test("toAgentEvent re-validates socket input", () => {
  const ok = { v: 1, src: "hook", agent: "claude-code", event: "PreToolUse", session: "0123456789abcdef", tool: "Bash" };
  assert.deepEqual(toAgentEvent(ok), { agent: "claude-code", session: "0123456789abcdef", kind: "tool", tool: "Bash" });
  assert.equal(toAgentEvent({ ...ok, v: 2 }), null);
  assert.equal(toAgentEvent({ ...ok, session: "raw-session-id" }), null);
  assert.equal(toAgentEvent({ ...ok, event: "Bogus" }), null);
  assert.equal(toAgentEvent({ ...ok, tool: "mcp__srv__x" })?.tool, "mcp", "filter applied again");
  assert.equal(toAgentEvent({ ...ok, tool: "a b" })?.tool, undefined);
  assert.equal(toAgentEvent({ ...ok, event: "Notification", ntype: "auth_success" }), null);
  assert.equal(toAgentEvent({ ...ok, event: "StopFailure", error: "whatever" })?.error, "unknown");
});

test("parseWireLine: other sources are routed, not applied (M5 statusline hook point)", () => {
  assert.equal(parseWireLine("not json"), null);
  assert.equal(parseWireLine('{"v":1}'), null);
  assert.deepEqual(parseWireLine('{"v":1,"src":"statusline","x":1}')?.src, "statusline");
  const logs: string[] = [];
  const b = new Bridge(() => true, (m) => logs.push(m));
  b.onLine('{"v":1,"src":"statusline","cost":1}', 0);
  b.onLine('{"v":1,"src":"SECRET-src"}', 0);
  assert.equal(b.tracker.size(), 0);
  assert.deepEqual(logs, ["ipc: ignored src=statusline", "ipc: ignored src=?"]);
});

test("heartbeat: msg ASCII and <= 23 chars, counts clamped to 255", () => {
  assert.equal(sanitizeMsg("approve: Bash"), "approve: Bash");
  assert.equal(sanitizeMsg("héllo\n"), "h?llo?");
  assert.equal(sanitizeMsg("x".repeat(40)).length, 23);
  const t = new SessionTracker();
  for (let i = 0; i < 300; i++) t.apply({ agent: "a", session: `s${i}`, kind: "prompt" }, 0);
  const s = t.snapshot(0);
  assert.equal(s.total, 255);
  assert.equal(s.running, 255);
  assertHeartbeatLine(encodeHeartbeat(s));
});

test("bridge: send on change, keepalive every 10 s, no send when unchanged", () => {
  const sent: number[] = [];
  let now = 0;
  const b = new Bridge(() => { sent.push(now); return true; }, () => {});
  b.onLine(JSON.stringify(filterHookInput({ session_id: "a", hook_event_name: "SessionStart" })), now);
  assert.deepEqual(sent, [0]);
  now = 5_000; b.tick(now);
  assert.deepEqual(sent, [0], "unchanged within keepalive");
  now = 10_000; b.tick(now);
  assert.deepEqual(sent, [0, 10_000], "keepalive");
  now = 10_500; b.resend(now);
  assert.deepEqual(sent, [0, 10_000, 10_500], "resend on serial open");
});

test("tracker: session expiry and the completed hold end exactly at their limits", () => {
  const t = new SessionTracker();
  t.apply({ agent: "a", session: "s", kind: "prompt" }, 1_000);
  t.apply({ agent: "a", session: "s", kind: "stop" }, 2_000);
  assert.equal(t.snapshot(2_000 + COMPLETED_HOLD_MS - 1).completed, true);
  assert.equal(t.snapshot(2_000 + COMPLETED_HOLD_MS - 1).msg, "done");
  assert.equal(t.snapshot(2_000 + COMPLETED_HOLD_MS).completed, false, "the hold is over at exactly 10 s");
  assert.equal(t.snapshot(2_000 + COMPLETED_HOLD_MS).msg, "idle");

  t.expire(2_000 + SESSION_EXPIRE_MS);
  assert.equal(t.size(), 1, "kept at exactly 30 min without an event");
  t.expire(2_000 + SESSION_EXPIRE_MS + 1);
  assert.equal(t.size(), 0);
  assert.equal(t.snapshot(0).msg, "no sessions");
});

test("tracker: msg priority is waiting > error > running > done > idle", () => {
  const t = new SessionTracker();
  const ev = (session: string, kind: "prompt" | "tool" | "attention" | "stop" | "fail", extra: object = {}) =>
    t.apply({ agent: "a", session, kind, ...extra }, 0);
  ev("idle", "stop");
  assert.equal(t.snapshot(0).msg, "done");
  ev("run1", "tool", { tool: "Read" });
  assert.equal(t.snapshot(0).msg, "Read");
  ev("run2", "prompt");
  assert.equal(t.snapshot(0).msg, "2x working");
  ev("bad", "fail", { error: "rate_limit" });
  assert.equal(t.snapshot(0).msg, "err:rate_limit");
  ev("bad2", "fail");
  assert.equal(t.snapshot(0).msg, "err:unknown");
  ev("wait", "tool", { tool: "Bash" });
  ev("wait", "attention");
  assert.equal(t.snapshot(0).msg, "approve: Bash");
  ev("wait2", "attention");
  assert.equal(t.snapshot(0).msg, "approve");
  assert.deepEqual({ ...t.snapshot(0), msg: "" },
    { total: 7, running: 2, waiting: 2, completed: true, msg: "", state: "permission", sub: 0 });
});

// ---------------------------------------------------------------- contract H step 1
const SID = { session_id: "11111111-aaaa-4bbb-8ccc-000000000001" };
const hookIn = (name: string, extra: object = {}) => ({
  ...SID, hook_event_name: name, transcript_path: `/tmp/${SECRET}-T.jsonl`, cwd: `/tmp/${SECRET}-CWD`, ...extra,
});

test("H1 new events: wire keys, hashed ids, agent event kinds", () => {
  const kindOf = (name: string, extra: object = {}) => {
    const w = filterHookInput(hookIn(name, extra));
    return w === null ? null : toAgentEvent(JSON.parse(JSON.stringify(w)));
  };
  assert.deepEqual(kindOf("PermissionRequest", { tool_name: "Bash", tool_input: { command: SECRET }, permission_suggestions: [{ rules: [SECRET] }] }),
    { agent: "claude-code", session: kindOf("Stop")!.session, kind: "permission", tool: "Bash" });
  assert.equal(kindOf("PermissionRequest", { tool_name: "mcp__SECRETSERVER__x" })!.tool, "mcp");
  assert.equal(kindOf("PermissionRequest")!.kind, "permission");
  assert.deepEqual(kindOf("PostToolUseFailure", { tool_name: "Bash", error: SECRET })!.kind, "tool_fail");
  assert.equal(kindOf("PostToolUseFailure", { tool_name: "Bash" })!.interrupt, undefined);
  assert.equal(kindOf("PostToolUseFailure", { tool_name: "Bash", is_interrupt: true })!.interrupt, true);
  assert.equal(kindOf("PostToolUseFailure", { tool_name: "Bash", is_interrupt: "yes" })!.interrupt, undefined);
  assert.equal(kindOf("PostToolUse", { tool_name: "Bash" })!.kind, "tool_done");
  assert.equal(kindOf("PreCompact", { trigger: "auto", custom_instructions: SECRET })!.kind, "compact_start");
  assert.equal(kindOf("PostCompact", { trigger: "auto", compact_summary: SECRET })!.kind, "compact_end");
  assert.equal(kindOf("Elicitation", { mcp_server_name: SECRET, message: SECRET })!.kind, "notify");
  for (const t of ["idle_prompt", "elicitation_dialog", "agent_needs_input"]) {
    assert.equal(kindOf("Notification", { notification_type: t, message: SECRET })!.kind, "notify", t);
  }
  assert.equal(kindOf("Notification", { notification_type: "permission_prompt", message: SECRET })!.kind, "attention");

  const start = kindOf("SubagentStart", { agent_id: "agent-abc123", agent_type: "Explore" })!;
  const stop = kindOf("SubagentStop", { agent_id: "agent-abc123", agent_type: "Explore", agent_transcript_path: SECRET, last_assistant_message: SECRET })!;
  assert.equal(start.kind, "sub_start");
  assert.equal(stop.kind, "sub_stop");
  assert.match(start.sub!, /^[0-9a-f]{16}$/);
  assert.equal(start.sub, stop.sub, "the same subagent hashes to the same id");
  assert.notEqual(kindOf("SubagentStart", { agent_id: "agent-other", agent_type: "Explore" })!.sub, start.sub);
});

test("H1 dropped in the hook process: other notifications, internal agents, bad ids", () => {
  for (const t of ["auth_success", "plugin_notification", "quota_auto_resume_fired", "SECRET", 7, undefined]) {
    assert.equal(filterHookInput(hookIn("Notification", { notification_type: t })), null, String(t));
  }
  // Claude Code's internal agents (prompt suggestions, /btw) stop with an empty agent_type.
  assert.equal(filterHookInput(hookIn("SubagentStop", { agent_id: "x", agent_type: "" })), null);
  assert.equal(filterHookInput(hookIn("SubagentStop", { agent_id: "x" })), null);
  assert.equal(filterHookInput(hookIn("SubagentStart", { agent_type: "Explore" })), null, "no agent_id");
  assert.equal(filterHookInput(hookIn("SubagentStart", { agent_id: "", agent_type: "Explore" })), null);
  assert.equal(filterHookInput(hookIn("SubagentStart", { agent_id: "x".repeat(257), agent_type: "Explore" })), null);
});

test("H1 forbidden: nothing but the listed keys leaves the hook process for any new event", () => {
  const inputs = [
    hookIn("PermissionRequest", { tool_name: "Bash", tool_input: { command: SECRET }, permission_suggestions: [SECRET], mcp_server: { name: SECRET } }),
    hookIn("PostToolUseFailure", { tool_name: "Bash", tool_input: { command: SECRET }, error: SECRET, is_interrupt: true }),
    hookIn("Notification", { notification_type: "idle_prompt", message: SECRET, title: SECRET }),
    hookIn("Elicitation", { mcp_server_name: SECRET, message: SECRET, url: SECRET, requested_schema: { [SECRET]: 1 } }),
    hookIn("SubagentStart", { agent_id: `${SECRET}-agent`, agent_type: `${SECRET}-type` }),
    hookIn("SubagentStop", { agent_id: `${SECRET}-agent`, agent_type: `${SECRET}-type`, agent_transcript_path: SECRET, last_assistant_message: SECRET }),
    hookIn("PreCompact", { trigger: "manual", custom_instructions: SECRET }),
    hookIn("PostCompact", { trigger: "manual", compact_summary: SECRET }),
  ];
  for (const i of inputs) {
    const w = filterHookInput(i);
    assert.ok(w !== null, i.hook_event_name);
    const line = JSON.stringify(w);
    assert.ok(!line.includes(SECRET), `leak: ${line}`);
    assert.ok(!line.includes("11111111-aaaa"), "raw session_id must not be sent");
    for (const k of Object.keys(w)) assert.ok(WIRE_KEYS.has(k), `unexpected wire key ${k}`);
  }
});

test("H1 toAgentEvent re-validates the new fields", () => {
  const base = { v: 1, src: "hook", agent: "claude-code", session: "0123456789abcdef" };
  assert.equal(toAgentEvent({ ...base, event: "SubagentStart" }), null, "no sub");
  assert.equal(toAgentEvent({ ...base, event: "SubagentStart", sub: "raw-agent-id" }), null);
  assert.equal(toAgentEvent({ ...base, event: "SubagentStop", sub: "0123456789abcdef" })!.kind, "sub_stop");
  assert.equal(toAgentEvent({ ...base, event: "PostToolUseFailure", interrupt: "true" })!.interrupt, undefined);
  assert.equal(toAgentEvent({ ...base, event: "PermissionRequest", tool: "a b" })!.tool, undefined);
  assert.equal(toAgentEvent({ ...base, event: "Notification", ntype: "SECRET" }), null);
});

// ---------------------------------------------------------------- contract H step 2
import { ERROR_HOLD_MS, NOTIFY_HOLD_MS, TOOL_FAIL_SHOW_MS } from "../src/config.ts";
import { STATES, type AgentEvent } from "../src/sessions.ts";

function tracker() {
  const t = new SessionTracker();
  const ev = (now: number, session: string, kind: AgentEvent["kind"], extra: Partial<AgentEvent> = {}) =>
    t.apply({ agent: "a", session, kind, ...extra }, now);
  return { t, ev, st: (now: number) => t.snapshot(now).state };
}

test("H2 one session: each event leads to its state", () => {
  const { t, ev, st } = tracker();
  assert.equal(st(0), "sleep", "no session");
  ev(0, "s", "start");            assert.equal(st(0), "idle");
  ev(1, "s", "prompt");           assert.equal(st(1), "thinking");
  ev(2, "s", "tool", { tool: "Bash" }); assert.equal(st(2), "working");
  ev(3, "s", "tool_done");        assert.equal(st(3), "thinking", "between tools the model thinks");
  ev(4, "s", "tool", { tool: "Edit" });
  ev(5, "s", "permission", { tool: "Edit" }); assert.equal(st(5), "permission");
  assert.equal(t.snapshot(5).msg, "approve: Edit");
  ev(6, "s", "attention");        assert.equal(st(6), "permission", "the notification that follows keeps it");
  ev(7, "s", "tool_done");        assert.equal(st(7), "thinking", "approved and run");
  ev(8, "s", "sub_start", { sub: "a1" }); assert.equal(st(8), "subagent");
  ev(9, "s", "sub_start", { sub: "a2" });
  assert.deepEqual([t.snapshot(9).sub, t.snapshot(9).msg], [2, "2 agents"]);
  ev(10, "s", "tool", { tool: "Read" }); assert.equal(st(10), "subagent", "a subagent's tools do not hide it");
  ev(11, "s", "sub_stop", { sub: "a1" }); assert.equal(t.snapshot(11).msg, "1 agent");
  ev(12, "s", "sub_stop", { sub: "a2" }); assert.equal(st(12), "working");
  ev(13, "s", "sub_stop", { sub: "never-started" }); assert.equal(t.snapshot(13).sub, 0);
  ev(14, "s", "compact_start");   assert.deepEqual([st(14), t.snapshot(14).msg], ["compact", "compacting"]);
  ev(15, "s", "compact_end");     assert.equal(st(15), "working");
  ev(16, "s", "stop");            assert.equal(st(16), "done");
  assert.equal(st(16 + COMPLETED_HOLD_MS), "idle");
  ev(50_000, "s", "end");         assert.equal(st(50_000), "sleep");
});

test("H2 permission is cleared by the session's next step, not by a notice or a subagent", () => {
  for (const next of ["tool", "tool_done", "tool_fail", "prompt", "stop", "fail"] as const) {
    const { ev, st } = tracker();
    ev(0, "s", "permission");
    ev(1, "s", next);
    assert.notEqual(st(1 + ERROR_HOLD_MS + COMPLETED_HOLD_MS), "permission", next);
  }
  for (const next of ["notify", "sub_start", "sub_stop", "compact_start", "compact_end", "start", "attention"] as const) {
    const { ev, st } = tracker();
    ev(0, "s", "permission");
    ev(1, "s", next, { sub: "x" });
    assert.equal(st(1), "permission", next);
  }
});

test("H2 error: StopFailure only, for ERROR_HOLD_MS; a failed tool is a mark in msg, not a state", () => {
  const { t, ev, st } = tracker();
  ev(0, "s", "prompt");
  ev(1_000, "s", "fail", { error: "rate_limit" });
  assert.equal(st(1_000), "error");
  assert.equal(st(1_000 + ERROR_HOLD_MS - 1), "error");
  assert.equal(st(1_000 + ERROR_HOLD_MS), "idle", "over at exactly 2 s");
  assert.equal(t.snapshot(1_000 + ERROR_HOLD_MS).msg, "err:rate_limit", "the text stays until the next prompt");

  ev(10_000, "s", "prompt");
  ev(11_000, "s", "tool", { tool: "Bash" });
  ev(12_000, "s", "tool_fail");
  assert.equal(st(12_000), "thinking", "never error");
  assert.equal(t.snapshot(12_000).msg, "tool failed");
  assert.equal(t.snapshot(12_000 + TOOL_FAIL_SHOW_MS - 1).msg, "tool failed");
  assert.equal(t.snapshot(12_000 + TOOL_FAIL_SHOW_MS).msg, "Bash");
  ev(20_000, "s", "tool_fail", { interrupt: true });
  assert.equal(t.snapshot(20_000).msg, "Bash", "an interrupted tool is not shown as failed");
  assert.deepEqual([t.toolFails, t.toolInterrupts], [1, 1]);
});

test("H2 notify: NOTIFY_HOLD_MS or until the session moves on; separate from permission", () => {
  const { t, ev, st } = tracker();
  ev(0, "s", "start");
  ev(1_000, "s", "notify");
  assert.deepEqual([st(1_000), t.snapshot(1_000).msg, t.snapshot(1_000).waiting], ["notify", "needs input", 0]);
  assert.equal(st(1_000 + NOTIFY_HOLD_MS - 1), "notify");
  assert.equal(st(1_000 + NOTIFY_HOLD_MS), "idle");
  ev(10_000, "s", "notify");
  ev(10_500, "s", "prompt");
  assert.equal(st(10_500), "thinking");
});

test("H2 priority across sessions is the order of STATES", () => {
  assert.deepEqual([...STATES], ["permission", "error", "notify", "done", "compact", "subagent", "working", "thinking", "idle", "sleep"]);
  // One session per state, added from the lowest priority up: the newest must win each time.
  const { ev, st } = tracker();
  const steps: Array<[string, () => void]> = [
    ["idle", () => ev(0, "idle", "start")],
    ["thinking", () => ev(0, "think", "prompt")],
    ["working", () => ev(0, "work", "tool", { tool: "Bash" })],
    ["subagent", () => ev(0, "sub", "sub_start", { sub: "a" })],
    ["compact", () => ev(0, "compact", "compact_start")],
    ["done", () => ev(0, "done", "stop")],
    ["notify", () => ev(0, "note", "notify")],
    ["error", () => ev(0, "err", "fail")],
    ["permission", () => ev(0, "perm", "permission")],
  ];
  for (const [want, add] of steps) {
    add();
    assert.equal(st(0), want);
  }
});

test("H2 lost events do not hold a state for ever", () => {
  const { ev, st } = tracker();
  ev(0, "s", "sub_start", { sub: "a" });
  ev(1, "s", "compact_start");
  ev(2, "s", "prompt");
  assert.equal(st(2), "thinking", "a new prompt forgets subagents and compaction whose end never came");
  ev(3, "s", "compact_start");
  ev(4, "s", "tool", { tool: "Bash" });
  assert.equal(st(4), "working", "compaction that was blocked sends no PostCompact");
});

test("H2 the five legacy fields still mean what protocol 1 boards read", () => {
  const { t, ev } = tracker();
  ev(0, "a", "prompt");                 // thinking
  ev(0, "b", "tool", { tool: "Bash" }); // working
  ev(0, "c", "permission");
  ev(0, "d", "stop");
  const s = t.snapshot(0);
  assert.deepEqual([s.total, s.running, s.waiting, s.completed], [4, 2, 1, true]);
});
