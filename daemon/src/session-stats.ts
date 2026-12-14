// Per-session numbers from the status line (contract Q, docs/decisions/0005-usage-screen.md):
// the context window percent and the model name of each session, so that the board's usage
// screen can show those of the session that reported last (decision 6). Pure: the caller
// passes `now` (ms).
//
// A session is the hashed id the hooks use too (adapters/claude-code.ts hashedId), so a
// SessionEnd hook drops it here. One that reports nothing for SESSION_EXPIRE_MS is dropped
// like a session in sessions.ts.

import { SESSION_EXPIRE_MS } from "./config.ts";

export interface SessionEvent {
  agent: string;
  session: string;
  ctx?: number;   // 0..100 integer; absent: not known now (early in a session, after /compact)
  mdl?: string;   // printable ASCII, already cut to its limit
}

export interface SessionView {
  ctx?: number;
  mdl?: string;
}

interface Entry { ctx?: number; mdl?: string; at: number; seq: number }

export class SessionStats {
  private readonly entries = new Map<string, Entry>();
  private seq = 0;   // order of reports within the same millisecond

  // The latest report of a session replaces the earlier one: a missing ctx means "not
  // known now", not "unchanged".
  apply(ev: SessionEvent, now: number): void {
    const e: Entry = { at: now, seq: ++this.seq };
    if (ev.ctx !== undefined) e.ctx = ev.ctx;
    if (ev.mdl !== undefined) e.mdl = ev.mdl;
    this.entries.set(ev.session, e);
  }

  drop(session: string): void {
    this.entries.delete(session);
  }

  expire(now: number): void {
    for (const [k, e] of this.entries) {
      if (now - e.at >= SESSION_EXPIRE_MS) this.entries.delete(k);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  // The session that reported last, or undefined when none is known.
  latest(): SessionView | undefined {
    let best: Entry | undefined;
    for (const e of this.entries.values()) {
      if (best === undefined || e.at > best.at || (e.at === best.at && e.seq > best.seq)) best = e;
    }
    if (best === undefined) return undefined;
    const out: SessionView = {};
    if (best.ctx !== undefined) out.ctx = best.ctx;
    if (best.mdl !== undefined) out.mdl = best.mdl;
    return out;
  }
}
