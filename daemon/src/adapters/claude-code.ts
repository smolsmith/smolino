// Claude Code hook adapter.
//
// Two halves, both pure:
//   filterHookInput  runs inside the hook process. Takes the hook's stdin JSON and keeps only
//                    the fields the daemon needs. prompt, tool_input, tool_response,
//                    transcript_path, cwd, message, last_assistant_message ... are never copied,
//                    so they never reach the socket (M4 decision 5).
//   toAgentEvent     runs inside the daemon. Re-validates a wire object (the socket is local but
//                    still external input) and maps it to an agent-neutral AgentEvent.
//
// Hook input fields: https://code.claude.com/docs/en/hooks ("Common input fields",
// PreToolUse/PostToolUse input, Notification input `notification_type`, StopFailure input
// `error`, SessionEnd input `reason`).
//
// Contract H (2026-11-16) adds, from the same page (read 2026-11-16):
//   PermissionRequest     `tool_name` ("PermissionRequest input"). Observed only: hook.ts
//                         prints nothing, and it is registered async, where "response fields
//                         like `decision` ... have no effect" ("Run hooks in the background").
//   PostToolUseFailure    `is_interrupt` ("PostToolUseFailure input")
//   SubagentStart / Stop  `agent_id`, `agent_type`. SubagentStop also fires for Claude Code's
//                         internal agents, with an empty `agent_type` ("SubagentStop input"):
//                         those are dropped here.
//   PreCompact / PostCompact, Elicitation: no field is read.
//   Notification          four `notification_type` values only (NOTIFY_TYPES and
//                         permission_prompt); `message` and `title` are never copied.
// Not registered: UserPromptExpansion (UserPromptSubmit follows it), PostToolBatch (its input
// carries every tool response of the batch).

import { createHash } from "node:crypto";
import type { AgentEvent } from "../sessions.ts";

export const AGENT = "claude-code";

export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "Notification",
  "Elicitation",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "PostCompact",
  "Stop",
  "StopFailure",
  "SessionEnd",
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

// StopFailure `error` values listed in the hooks docs ("StopFailure input"). Anything else -> "unknown".
const STOP_FAILURE_ERRORS = new Set([
  "rate_limit", "overloaded", "authentication_failed", "oauth_org_not_allowed", "account_on_hold",
  "billing_error", "invalid_request", "model_not_found", "server_error", "max_output_tokens",
  "cloud_credential_error", "unknown",
]);

// Notification types that mean "look at the session" without being a permission prompt.
export const NOTIFY_TYPES: ReadonlySet<string> = new Set(["idle_prompt", "elicitation_dialog", "agent_needs_input"]);
const PERMISSION_NTYPE = "permission_prompt";

const TOOL_RE = /^[A-Za-z0-9_]{1,64}$/;
const SESSION_RE = /^[0-9a-f]{16}$/;

// One line on the socket. Version 1, source "hook". M5 adds other `src` values (statusline).
export interface WireEvent {
  v: 1;
  src: "hook";
  agent: typeof AGENT;
  event: HookEvent;
  session: string;   // sha256(session_id) first 16 hex chars; the raw id is not sent
  tool?: string;
  ntype?: string;
  error?: string;
  sub?: string;       // sha256(agent_id) first 16 hex chars (SubagentStart / SubagentStop)
  interrupt?: true;   // PostToolUseFailure with is_interrupt === true
}

type Obj = Record<string, unknown>;
function isObj(x: unknown): x is Obj {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isHookEvent(x: unknown): x is HookEvent {
  return typeof x === "string" && (HOOK_EVENTS as readonly string[]).includes(x);
}

// Only [A-Za-z0-9_]; MCP tools (mcp__<server>__<tool>) show as "mcp" so the server name is
// not exposed (user decision 3, 2026-11-09).
export function sanitizeToolName(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  if (name.startsWith("mcp__")) return "mcp";
  return TOOL_RE.test(name) ? name : undefined;
}

// Session ids and subagent ids leave the hook process only as this. Also used by the
// statusline's session line (contract Q), so both name a session the same way.
export function hashedId(id: unknown): string | undefined {
  if (typeof id !== "string" || id.length === 0 || id.length > 256) return undefined;
  return createHash("sha256").update(id).digest("hex").slice(0, 16);
}

export function filterHookInput(raw: unknown, argvEvent?: string): WireEvent | null {
  if (!isObj(raw)) return null;
  const name = raw.hook_event_name ?? argvEvent;
  if (!isHookEvent(name)) return null;
  const session = hashedId(raw.session_id);
  if (session === undefined) return null;

  const out: WireEvent = { v: 1, src: "hook", agent: AGENT, event: name, session };
  switch (name) {
    case "PreToolUse":
    case "PostToolUse":
    case "PostToolUseFailure":
    case "PermissionRequest": {
      const tool = sanitizeToolName(raw.tool_name);
      if (tool !== undefined) out.tool = tool;
      if (name === "PostToolUseFailure" && raw.is_interrupt === true) out.interrupt = true;
      break;
    }
    case "Notification": {
      // Any other type changes nothing in the daemon, so it is not sent at all.
      const t = raw.notification_type;
      if (typeof t !== "string" || !(t === PERMISSION_NTYPE || NOTIFY_TYPES.has(t))) return null;
      out.ntype = t;
      break;
    }
    case "SubagentStart":
    case "SubagentStop": {
      if (typeof raw.agent_type !== "string" || raw.agent_type.length === 0) return null;
      const sub = hashedId(raw.agent_id);
      if (sub === undefined) return null;
      out.sub = sub;
      break;
    }
    case "StopFailure":
      out.error = typeof raw.error === "string" && STOP_FAILURE_ERRORS.has(raw.error)
        ? raw.error
        : "unknown";
      break;
    default:
      break;
  }
  return out;
}

export function toAgentEvent(w: unknown): AgentEvent | null {
  if (!isObj(w)) return null;
  if (w.v !== 1 || w.src !== "hook" || w.agent !== AGENT) return null;
  if (!isHookEvent(w.event)) return null;
  if (typeof w.session !== "string" || !SESSION_RE.test(w.session)) return null;
  const session = w.session;
  const tool = sanitizeToolName(w.tool);

  switch (w.event) {
    case "SessionStart":
      return { agent: AGENT, session, kind: "start" };
    case "UserPromptSubmit":
      return { agent: AGENT, session, kind: "prompt" };
    case "PreToolUse":
      return tool === undefined
        ? { agent: AGENT, session, kind: "tool" }
        : { agent: AGENT, session, kind: "tool", tool };
    case "PostToolUse":
      return { agent: AGENT, session, kind: "tool_done" };
    case "PostToolUseFailure":
      return w.interrupt === true
        ? { agent: AGENT, session, kind: "tool_fail", interrupt: true }
        : { agent: AGENT, session, kind: "tool_fail" };
    case "PermissionRequest":
      return tool === undefined
        ? { agent: AGENT, session, kind: "permission" }
        : { agent: AGENT, session, kind: "permission", tool };
    case "Notification":
      // The permission prompt means "waiting" (also the only sign of it when the
      // PermissionRequest hook is not installed); three more types are a plain notice;
      // auth_success ... are ignored.
      if (w.ntype === PERMISSION_NTYPE) return { agent: AGENT, session, kind: "attention" };
      return typeof w.ntype === "string" && NOTIFY_TYPES.has(w.ntype) ? { agent: AGENT, session, kind: "notify" } : null;
    case "Elicitation":
      return { agent: AGENT, session, kind: "notify" };
    case "SubagentStart":
    case "SubagentStop":
      if (typeof w.sub !== "string" || !SESSION_RE.test(w.sub)) return null;
      return { agent: AGENT, session, kind: w.event === "SubagentStart" ? "sub_start" : "sub_stop", sub: w.sub };
    case "PreCompact":
      return { agent: AGENT, session, kind: "compact_start" };
    case "PostCompact":
      return { agent: AGENT, session, kind: "compact_end" };
    case "Stop":
      return { agent: AGENT, session, kind: "stop" };
    case "StopFailure": {
      const error = typeof w.error === "string" && STOP_FAILURE_ERRORS.has(w.error) ? w.error : "unknown";
      return { agent: AGENT, session, kind: "fail", error };
    }
    case "SessionEnd":
      return { agent: AGENT, session, kind: "end" };
  }
}
