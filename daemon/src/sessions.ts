// Session tracker: agent-neutral events -> one aggregate snapshot (M4 decision 3). Pure: the
// caller passes `now`, so fixture replay in tests is deterministic.

import { COMPLETED_HOLD_MS, COUNT_MAX, ERROR_HOLD_MS, NOTIFY_HOLD_MS, SESSION_EXPIRE_MS, TOOL_FAIL_SHOW_MS } from "./config.ts";

export type AgentEventKind =
  | "start"      // session registered (idle)
  | "prompt"     // user submitted a prompt -> running
  | "tool"       // tool about to run -> running (remembers tool name)
  | "tool_done"  // tool finished -> running, waiting cleared
  | "tool_fail"  // tool failed -> as tool_done (contract H: a short mark, not an error state)
  | "attention"  // a permission prompt is on screen (notification) -> waiting
  | "permission" // the agent is about to ask for permission -> waiting
  | "notify"     // the agent wants the user to look, without a permission prompt
  | "sub_start"  // a subagent started
  | "sub_stop"   // a subagent finished
  | "compact_start" // context compaction started
  | "compact_end"   // context compaction finished
  | "stop"       // turn finished -> idle + completed hold
  | "fail"       // turn ended by an API error -> idle + error
  | "end";       // session ended -> removed

export interface AgentEvent {
  agent: string;
  session: string;
  kind: AgentEventKind;
  tool?: string;
  error?: string;
  sub?: string;        // sub_start / sub_stop: which subagent (an opaque id)
  interrupt?: boolean; // tool_fail: the tool was aborted, not reported as failed
}

// What the board shows, one name per situation (contract H). Highest priority first: when
// several sessions are in different states, the first one in this list wins.
export const STATES = ["permission", "error", "notify", "done", "compact", "subagent", "working", "thinking", "idle", "sleep"] as const;
export type StateName = (typeof STATES)[number];

// The five fields every board reads (firmware/src/smolino_apps/heartbeat.h, struct Snapshot)
// plus, for a board that speaks line protocol 2, the state and the subagent count.
export interface Snapshot {
  total: number;
  running: number;
  waiting: number;
  completed: boolean;
  msg: string;
  state: StateName;
  sub: number;
}

// thinking: the model is working, no tool is running. working: a tool is running.
type Phase = "idle" | "thinking" | "working" | "waiting";

interface Session {
  phase: Phase;
  lastAt: number;
  tool?: string;
  stoppedAt?: number;
  error?: string;
  failAt?: number;       // when the API error came (error state for ERROR_HOLD_MS)
  notifyAt?: number;     // when the last notice came (notify state for NOTIFY_HOLD_MS)
  toolFailAt?: number;   // when a tool last failed (msg only)
  compacting: boolean;
  subs: Set<string>;     // subagents that started and have not stopped
}

export class SessionTracker {
  private sessions = new Map<string, Session>();
  // Failed tools since the daemon started, for the log (contract H decision 1: watch how
  // often this happens before giving it a state of its own). Interrupted ones apart.
  toolFails = 0;
  toolInterrupts = 0;

  apply(ev: AgentEvent, now: number): void {
    const key = `${ev.agent}:${ev.session}`;
    if (ev.kind === "end") {
      this.sessions.delete(key);
      return;
    }
    // Any event registers an unknown session, so a daemon started mid-session still counts it.
    let s = this.sessions.get(key);
    if (s === undefined) {
      s = { phase: "idle", lastAt: now, compacting: false, subs: new Set() };
      this.sessions.set(key, s);
    }
    s.lastAt = now;

    switch (ev.kind) {
      case "start":
        // SessionStart also fires on resume/clear/compact; keep the current phase.
        break;
      case "prompt":
        s.phase = "thinking";
        s.tool = undefined;
        s.stoppedAt = undefined;
        s.error = undefined;
        s.failAt = undefined;
        s.notifyAt = undefined;
        s.toolFailAt = undefined;
        s.compacting = false;
        s.subs.clear();   // a SubagentStop that never came must not hold the state for ever
        break;
      case "tool":
        s.phase = "working";
        s.tool = ev.tool;
        s.notifyAt = undefined;
        s.compacting = false;
        break;
      case "tool_done":
        s.phase = "thinking";
        s.notifyAt = undefined;
        break;
      case "tool_fail":
        s.phase = "thinking";
        s.notifyAt = undefined;
        if (ev.interrupt === true) {
          this.toolInterrupts++;
        } else {
          this.toolFails++;
          s.toolFailAt = now;
        }
        break;
      case "attention":
      case "permission":
        s.phase = "waiting";
        if (ev.tool !== undefined) s.tool = ev.tool;
        break;
      case "notify":
        s.notifyAt = now;
        break;
      case "sub_start":
        if (ev.sub !== undefined && s.subs.size < COUNT_MAX) s.subs.add(ev.sub);
        break;
      case "sub_stop":
        if (ev.sub !== undefined) s.subs.delete(ev.sub);
        break;
      case "compact_start":
        s.compacting = true;
        break;
      case "compact_end":
        s.compacting = false;
        break;
      case "stop":
        s.phase = "idle";
        s.tool = undefined;
        s.stoppedAt = now;
        s.notifyAt = undefined;
        s.compacting = false;
        break;
      case "fail":
        s.phase = "idle";
        s.tool = undefined;
        s.stoppedAt = undefined;
        s.error = ev.error ?? "unknown";
        s.failAt = now;
        s.notifyAt = undefined;
        s.compacting = false;
        break;
    }
  }

  // Remove sessions without events for SESSION_EXPIRE_MS (crash, kill -9: no SessionEnd).
  expire(now: number): void {
    for (const [k, s] of this.sessions) {
      if (now - s.lastAt > SESSION_EXPIRE_MS) this.sessions.delete(k);
    }
  }

  size(): number {
    return this.sessions.size;
  }

  // The state of one session; STATES gives the order the conditions are tried in.
  private stateOf(s: Session, now: number): StateName {
    if (s.phase === "waiting") return "permission";
    if (s.failAt !== undefined && now - s.failAt < ERROR_HOLD_MS) return "error";
    if (s.notifyAt !== undefined && now - s.notifyAt < NOTIFY_HOLD_MS) return "notify";
    if (s.stoppedAt !== undefined && now - s.stoppedAt < COMPLETED_HOLD_MS) return "done";
    if (s.compacting) return "compact";
    if (s.subs.size > 0) return "subagent";
    if (s.phase === "working") return "working";
    if (s.phase === "thinking") return "thinking";
    return "idle";
  }

  snapshot(now: number): Snapshot {
    let running = 0;
    let waiting = 0;
    let completed = false;
    let sub = 0;
    let best = STATES.length - 1;          // index into STATES; "sleep" until a session says more
    let toolFailed = false;
    // Most recent session (by lastAt) per category supplies the msg detail.
    let waitS: Session | undefined;
    let runS: Session | undefined;
    let errS: Session | undefined;

    for (const s of this.sessions.values()) {
      best = Math.min(best, STATES.indexOf(this.stateOf(s, now)));
      sub += s.subs.size;
      if (s.phase === "thinking" || s.phase === "working") {
        running++;
        if (runS === undefined || s.lastAt >= runS.lastAt) runS = s;
        if (s.toolFailAt !== undefined && now - s.toolFailAt < TOOL_FAIL_SHOW_MS) toolFailed = true;
      } else if (s.phase === "waiting") {
        waiting++;
        if (waitS === undefined || s.lastAt >= waitS.lastAt) waitS = s;
      } else {
        if (s.stoppedAt !== undefined && now - s.stoppedAt < COMPLETED_HOLD_MS) completed = true;
        if (s.error !== undefined && (errS === undefined || s.lastAt >= errS.lastAt)) errS = s;
      }
    }

    const total = this.sessions.size;
    const state = STATES[best]!;
    // msg priority: waiting > err > (what the state says) > running > done > idle. The first
    // two and the last three are as in M4 decision 3; a board on line protocol 1 has only
    // the counts and this text.
    let msg: string;
    if (waitS !== undefined) msg = waitS.tool !== undefined ? `approve: ${waitS.tool}` : "approve";
    else if (errS !== undefined) msg = `err:${errS.error}`;
    else if (state === "notify") msg = "needs input";
    else if (state === "compact") msg = "compacting";
    else if (state === "subagent") msg = sub === 1 ? "1 agent" : `${Math.min(sub, COUNT_MAX)} agents`;
    else if (toolFailed) msg = "tool failed";
    else if (runS !== undefined) {
      const what = runS.tool ?? "working";
      msg = running > 1 ? `${running}x ${what}` : what;
    } else if (completed) msg = "done";
    else msg = total > 0 ? "idle" : "no sessions";

    return {
      total: Math.min(total, COUNT_MAX),
      running: Math.min(running, COUNT_MAX),
      waiting: Math.min(waiting, COUNT_MAX),
      completed,
      msg,
      state,
      sub: Math.min(sub, COUNT_MAX),
    };
  }
}
