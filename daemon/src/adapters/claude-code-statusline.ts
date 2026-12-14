// Claude Code statusline adapter (M5).
//
// Two halves, both pure:
//   filterStatuslineInput  runs inside the statusline process. Takes the statusline stdin JSON
//                          and copies only rate_limits.{five_hour,seven_day}.{used_percentage,
//                          resets_at}. session_id, cwd, transcript_path, model, cost, workspace,
//                          context_window, pr, spend_limit ... are never copied, so they never
//                          reach the socket.
//   toUsageEvent           runs inside the daemon. Re-validates a wire object (local socket, still
//                          external input) and maps it to an agent-neutral UsageEvent.
//
// Input fields: https://code.claude.com/docs/en/statusline ("Available data"):
//   rate_limits.five_hour.used_percentage / seven_day.used_percentage: 0 to 100
//   rate_limits.*.resets_at: Unix epoch seconds
//   rate_limits is present only for Pro/Max/Ultra after the first API response, and each window
//   may be absent on its own.

//
// Contract Q (2026-11-21, docs/decisions/0005-usage-screen.md) adds a second line, built by
// filterSessionInput from the same input: the hashed session id (hashedId, the same as the
// hooks), context_window.used_percentage and model.display_name. Nothing else: cost, lines,
// cwd, workspace, transcript_path and the raw session_id are not copied. It is its own
// line (src "session") so that a daemon from before contract Q, which ignores an unknown
// src, still takes the usage line above unchanged.

import type { SessionEvent } from "../session-stats.ts";
import type { UsageEvent, UsageReading, WindowId } from "../usage.ts";
import { AGENT, hashedId } from "./claude-code.ts";

// Plausible epoch-second range (2001..2286); anything else is not a timestamp.
const EPOCH_MIN_S = 1_000_000_000;
const EPOCH_MAX_S = 9_999_999_999;

export interface WireWindow {
  pct: number;        // 0..100 (clamped), not rounded
  resets_at: number;  // epoch seconds, integer
}

// One line on the socket. Version 1, source "statusline".
export interface WireUsage {
  v: 1;
  src: "statusline";
  agent: typeof AGENT;
  five_hour?: WireWindow;
  seven_day?: WireWindow;
}

const WINDOWS: ReadonlyArray<[keyof Pick<WireUsage, "five_hour" | "seven_day">, WindowId]> = [
  ["five_hour", "5h"],
  ["seven_day", "7d"],
];

type Obj = Record<string, unknown>;
function isObj(x: unknown): x is Obj {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

// Percentage: finite and >= 0; above 100 is clamped to 100 (the docs give 0..100 for these two
// windows; only spend_limit, which we do not read, may exceed 100).
function pctOf(x: unknown): number | undefined {
  if (typeof x !== "number" || !Number.isFinite(x) || x < 0) return undefined;
  return Math.min(x, 100);
}

function resetsAtOf(x: unknown): number | undefined {
  if (typeof x !== "number" || !Number.isInteger(x)) return undefined;
  return x >= EPOCH_MIN_S && x <= EPOCH_MAX_S ? x : undefined;
}

function windowOf(x: unknown): WireWindow | undefined {
  if (!isObj(x)) return undefined;
  const pct = pctOf(x.used_percentage);
  const resets_at = resetsAtOf(x.resets_at);
  if (pct === undefined || resets_at === undefined) return undefined;
  return { pct, resets_at };
}

export function filterStatuslineInput(raw: unknown): WireUsage | null {
  if (!isObj(raw) || !isObj(raw.rate_limits)) return null;
  const rl = raw.rate_limits;
  const out: WireUsage = { v: 1, src: "statusline", agent: AGENT };
  let any = false;
  for (const [key] of WINDOWS) {
    const w = windowOf(rl[key]);
    if (w !== undefined) {
      out[key] = w;
      any = true;
    }
  }
  return any ? out : null;
}

// Text for Claude Code's own status line row (user decision D3): "5h 24% · 7d 41%".
// Built from stdin alone, so it works with the daemon off (principle 7). "" when no window.
export function statuslineText(w: WireUsage | null): string {
  if (w === null) return "";
  const parts: string[] = [];
  for (const [key, id] of WINDOWS) {
    const win = w[key];
    if (win !== undefined) parts.push(`${id} ${Math.round(win.pct)}%`);
  }
  return parts.join(" · ");
}

// ---------------------------------------------------------------- session line (contract Q)
// One line on the socket. Version 1, source "session".
export interface WireSession {
  v: 1;
  src: "session";
  agent: typeof AGENT;
  ses: string;   // hashedId(session_id): 16 hex
  ctx?: number;  // context_window.used_percentage, integer 0..100
  mdl?: string;  // model.display_name, printable ASCII, 1..MODEL_MAX_CHARS
}

export const MODEL_MAX_CHARS = 12;     // board app_config.h kModelMaxChars
const SES_RE = /^[0-9a-f]{16}$/;
const MODEL_RE = new RegExp(`^[\\x20-\\x7e]{1,${MODEL_MAX_CHARS}}$`);

// Integer percent, or undefined for null (early in a session, after /compact) and anything
// that is not a finite number in 0..100.
function ctxOf(x: unknown): number | undefined {
  if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 100) return undefined;
  return Math.round(x);
}

// Printable ASCII only ('?' for anything else), trimmed, cut to MODEL_MAX_CHARS.
function modelOf(x: unknown): string | undefined {
  if (typeof x !== "string") return undefined;
  const s = x.replace(/[^\x20-\x7e]/g, "?").trim().slice(0, MODEL_MAX_CHARS).trim();
  return s.length > 0 ? s : undefined;
}

// null when there is no usable session id, or neither value is known.
export function filterSessionInput(raw: unknown): WireSession | null {
  if (!isObj(raw)) return null;
  const ses = hashedId(raw.session_id);
  if (ses === undefined) return null;
  const ctx = isObj(raw.context_window) ? ctxOf(raw.context_window.used_percentage) : undefined;
  const mdl = isObj(raw.model) ? modelOf(raw.model.display_name) : undefined;
  if (ctx === undefined && mdl === undefined) return null;
  const out: WireSession = { v: 1, src: "session", agent: AGENT, ses };
  if (ctx !== undefined) out.ctx = ctx;
  if (mdl !== undefined) out.mdl = mdl;
  return out;
}

// Daemon side: the same checks again (the socket is still external input).
export function toSessionEvent(w: unknown): SessionEvent | null {
  if (!isObj(w)) return null;
  if (w.v !== 1 || w.src !== "session" || w.agent !== AGENT) return null;
  if (typeof w.ses !== "string" || !SES_RE.test(w.ses)) return null;
  const ev: SessionEvent = { agent: AGENT, session: w.ses };
  if (w.ctx !== undefined) {
    if (typeof w.ctx !== "number" || !Number.isInteger(w.ctx) || w.ctx < 0 || w.ctx > 100) return null;
    ev.ctx = w.ctx;
  }
  if (w.mdl !== undefined) {
    if (typeof w.mdl !== "string" || !MODEL_RE.test(w.mdl)) return null;
    ev.mdl = w.mdl;
  }
  return ev.ctx === undefined && ev.mdl === undefined ? null : ev;
}

export function toUsageEvent(w: unknown): UsageEvent | null {
  if (!isObj(w)) return null;
  if (w.v !== 1 || w.src !== "statusline" || w.agent !== AGENT) return null;
  const windows: UsageReading[] = [];
  for (const [key, id] of WINDOWS) {
    const x = w[key];
    if (!isObj(x)) continue;
    const pct = pctOf(x.pct);
    const resetsAt = resetsAtOf(x.resets_at);
    if (pct !== undefined && resetsAt !== undefined) windows.push({ window: id, pct, resetsAt });
  }
  return windows.length > 0 ? { agent: AGENT, windows } : null;
}
