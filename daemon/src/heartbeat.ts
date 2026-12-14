// Snapshot -> one heartbeat line for the M3 firmware (firmware/REFERENCE.md "Heartbeat snapshot";
// parser firmware/src/smolino_apps/heartbeat.h reads total/running/waiting/completed/msg).
//
// M5 extension (smolino only, not in REFERENCE.md): optional "usage" object,
//   "usage":{"5h":{"pct":24,"min":134},"7d":{"pct":41,"min":5012}}
// pct 0..100 integer, min = whole minutes until the window resets (0..USAGE_MIN_MAX). A window
// that is not known is left out; with no window the key is left out. The board rejects a line
// whose "usage" has another shape.
//
// Line protocol 2 (contract H, 2026-11-16; firmware app_config.h kLineProtocol):
//   "st":"working","sub":2
// st = Snapshot.state, one of sessions.ts STATES; sub = live subagents, 0..255. They are
// written only for a board that answered the hello question with protocol 2 or more; any
// other board gets exactly the protocol 1 line.

//
// Contract Q (2026-11-21, docs/decisions/0005-usage-screen.md §4): optional "q" object for the
// board's usage screen,
//   "q":{"age":37,"ctx":61,"mdl":"Opus 5.5","tl":[["Bash",41],["Edit",18],["Read",12]]}
// age = seconds since the usage numbers arrived (0..USAGE_AGE_MAX_S), ctx = context percent and
// mdl = model name of the session that reported last, tl = today's tool calls, largest first
// (at most TOOL_TOP, label [A-Za-z]{1..TOOL_LABEL_MAX_CHARS}, count 0..TOOL_COUNT_MAX). Every
// member is optional; a value outside its rule is left out here, so the board never gets one.
// Written only for a board whose hello says use=1 or more (the caller passes q only then).
// Boards from before contract Q drop "q" in their JSON filter (heartbeat.cpp).

import { MODEL_MAX_CHARS } from "./adapters/claude-code-statusline.ts";
import { COUNT_MAX, HEARTBEAT_MAX_BYTES, MSG_MAX_CHARS } from "./config.ts";
import { STATES, type Snapshot } from "./sessions.ts";
import { TOOL_COUNT_MAX, TOOL_LABEL_MAX_CHARS, TOOL_TOP } from "./tool-counter.ts";
import { USAGE_AGE_MAX_S, WINDOW_IDS, type UsageView } from "./usage.ts";

export interface QuickView {
  age?: number;
  ctx?: number;
  mdl?: string;
  tl?: Array<[string, number]>;
}

const MODEL_RE = new RegExp(`^[\\x20-\\x7e]{1,${MODEL_MAX_CHARS}}$`);
const LABEL_RE = new RegExp(`^[A-Za-z]{1,${TOOL_LABEL_MAX_CHARS}}$`);
const intIn = (n: unknown, lo: number, hi: number): n is number => Number.isInteger(n) && (n as number) >= lo && (n as number) <= hi;

function quickField(q: QuickView | undefined): Record<string, unknown> | undefined {
  if (q === undefined) return undefined;
  const out: Record<string, unknown> = {};
  if (intIn(q.age, 0, USAGE_AGE_MAX_S)) out.age = q.age;
  if (intIn(q.ctx, 0, 100)) out.ctx = q.ctx;
  if (typeof q.mdl === "string" && MODEL_RE.test(q.mdl)) out.mdl = q.mdl;
  const tl = (q.tl ?? []).filter(([name, n]) => LABEL_RE.test(name) && intIn(n, 0, TOOL_COUNT_MAX)).slice(0, TOOL_TOP);
  if (tl.length > 0) out.tl = tl.map(([name, n]) => [name, n]);
  return Object.keys(out).length > 0 ? out : undefined;
}

// Printable ASCII only, cut to MSG_MAX_CHARS. The board would turn other bytes into '?'
// (heartbeat.cpp copyPrintable); doing it here keeps the line short and predictable.
export function sanitizeMsg(s: string): string {
  return s.replace(/[^\x20-\x7e]/g, "?").slice(0, MSG_MAX_CHARS);
}

function count(n: number): number {
  return Number.isInteger(n) ? Math.max(0, Math.min(n, COUNT_MAX)) : 0;
}

function usageField(u: UsageView | undefined): Record<string, { pct: number; min: number }> | undefined {
  if (u === undefined) return undefined;
  const out: Record<string, { pct: number; min: number }> = {};
  let any = false;
  for (const id of WINDOW_IDS) {
    const w = u[id];
    if (w === undefined) continue;
    out[id] = { pct: w.pct, min: w.min };
    any = true;
  }
  return any ? out : undefined;
}

export function encodeHeartbeat(s: Snapshot, usage?: UsageView, protocol = 1, quick?: QuickView): string {
  const o: Record<string, unknown> = {
    total: count(s.total),
    running: count(s.running),
    waiting: count(s.waiting),
    completed: s.completed === true,
    msg: sanitizeMsg(s.msg),
  };
  if (protocol >= 2) {
    o.st = STATES.includes(s.state) ? s.state : "idle";
    o.sub = count(s.sub);
  }
  const u = usageField(usage);
  if (u !== undefined) o.usage = u;
  const q = quickField(quick);
  if (q !== undefined) o.q = q;
  const line = JSON.stringify(o) + "\n";
  // Cannot happen with the fields above (max ~170 bytes); guard so a future field can't
  // silently produce a line the board drops whole (app_config.h kLineCap).
  if (Buffer.byteLength(line) > HEARTBEAT_MAX_BYTES) throw new Error("heartbeat too long");
  return line;
}

// Sent once on shutdown so the board leaves "busy"/"attention" instead of waiting 30 s for
// the connection timeout.
export const SHUTDOWN_SNAPSHOT: Snapshot = { total: 0, running: 0, waiting: 0, completed: false, msg: "", state: "sleep", sub: 0 };

export function sameSnapshot(a: Snapshot | undefined, b: Snapshot): boolean {
  return a !== undefined && a.total === b.total && a.running === b.running &&
    a.waiting === b.waiting && a.completed === b.completed && a.msg === b.msg &&
    a.state === b.state && a.sub === b.sub;
}
