// Usage tracker (M5): agent-neutral limit-window readings -> one view for the heartbeat.
// Pure: the caller passes `now` (ms), so tests are deterministic.
//
// Merge rule (M5 contract): rate limits are per account, so every session reports the same
// windows, each from its own last API response. Per window:
//   * the reading with the later resets_at wins (a newer window replaces an older one);
//   * with the same resets_at, the higher pct wins (usage does not go down inside a window,
//     and an idle session can report an older, lower value);
//   * a window is dropped once now >= resets_at (Claude Code drops it at the same point,
//     https://code.claude.com/docs/en/statusline "rate_limits").

import { USAGE_MIN_MAX } from "./config.ts";

export const WINDOW_IDS = ["5h", "7d"] as const;
export type WindowId = (typeof WINDOW_IDS)[number];

export interface UsageReading {
  window: WindowId;
  pct: number;       // 0..100
  resetsAt: number;  // epoch seconds
}

export interface UsageEvent {
  agent: string;
  windows: UsageReading[];
}

// What the heartbeat carries per window: integer percent and whole minutes until the reset
// (the board has no clock).
export interface UsageWindowView {
  pct: number;  // 0..100 integer
  min: number;  // 0..USAGE_MIN_MAX integer, rounded up
}
export type UsageView = Partial<Record<WindowId, UsageWindowView>>;

// Contract Q: how old the numbers are. A reading counts as "read at" the time it arrived, also
// when it changes no number (the status line said the same again). The board shows it as
// "now" / "3m ago" / "stale" (docs/decisions/0005-usage-screen.md §3.4).
export const USAGE_AGE_MAX_S = 86_400;   // board app_config.h kUsageAgeMaxS

export class UsageTracker {
  private windows = new Map<WindowId, { pct: number; resetsAt: number }>();
  private readAt: number | undefined;

  // readAt: when these readings were taken (default: now); null = not known (a file from
  // before contract Q).
  apply(ev: UsageEvent, now: number, readAt: number | null = now): void {
    let took = false;
    for (const r of ev.windows) {
      if (r.resetsAt * 1000 <= now) continue;
      took = true;
      const cur = this.windows.get(r.window);
      if (cur === undefined || r.resetsAt > cur.resetsAt || (r.resetsAt === cur.resetsAt && r.pct > cur.pct)) {
        this.windows.set(r.window, { pct: r.pct, resetsAt: r.resetsAt });
      }
    }
    if (took && readAt !== null && (this.readAt === undefined || readAt > this.readAt)) this.readAt = readAt;
  }

  // When the last usable reading arrived (epoch ms), or undefined when not known.
  lastReadAt(): number | undefined {
    return this.readAt;
  }

  // Whole seconds since then, 0..USAGE_AGE_MAX_S; undefined when not known.
  ageS(now: number): number | undefined {
    if (this.readAt === undefined) return undefined;
    return Math.max(0, Math.min(USAGE_AGE_MAX_S, Math.floor((now - this.readAt) / 1000)));
  }

  expire(now: number): void {
    for (const [k, w] of this.windows) {
      if (w.resetsAt * 1000 <= now) this.windows.delete(k);
    }
  }

  // What is known now, as it was reported (for usage-store.ts), in WINDOW_IDS order.
  readings(): UsageReading[] {
    const out: UsageReading[] = [];
    for (const id of WINDOW_IDS) {
      const w = this.windows.get(id);
      if (w !== undefined) out.push({ window: id, pct: w.pct, resetsAt: w.resetsAt });
    }
    return out;
  }

  // undefined when no window is known (the heartbeat then has no "usage" key).
  view(now: number): UsageView | undefined {
    const out: UsageView = {};
    let any = false;
    for (const id of WINDOW_IDS) {
      const w = this.windows.get(id);
      if (w === undefined || w.resetsAt * 1000 <= now) continue;
      const pct = Math.max(0, Math.min(100, Math.round(w.pct)));
      const min = Math.max(0, Math.min(USAGE_MIN_MAX, Math.ceil((w.resetsAt * 1000 - now) / 60_000)));
      out[id] = { pct, min };
      any = true;
    }
    return any ? out : undefined;
  }
}

export function sameUsage(a: UsageView | undefined, b: UsageView | undefined): boolean {
  for (const id of WINDOW_IDS) {
    const x = a?.[id];
    const y = b?.[id];
    if (x === undefined && y === undefined) continue;
    if (x === undefined || y === undefined || x.pct !== y.pct || x.min !== y.min) return false;
  }
  return true;
}

// Percent values only: used to log a usage line only when a percent changes, not every minute.
export function samePct(a: UsageView | undefined, b: UsageView | undefined): boolean {
  return WINDOW_IDS.every((id) => a?.[id]?.pct === b?.[id]?.pct);
}
