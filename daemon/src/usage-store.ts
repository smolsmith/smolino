// The last known usage, kept across restarts (contract 2026-11-15): the daemon learns the
// usage only when Claude Code next refreshes its status line, so without this a freshly
// started daemon shows none for a while. The file holds each window's percent and reset
// time, and (contract Q) when they arrived; nothing else (no session, path or model).
//
// The file is read as input like any other: anything that is not exactly the expected shape
// is taken as "nothing stored". A stored value is the last one known, so it can be lower
// than the real one until the next status line update; UsageTracker.apply() then replaces
// it by its usual rule, and a window whose reset time has passed is dropped there too.
import { readFileSync, statSync } from "node:fs";
import { ensurePrivateDir, writePrivateAtomic } from "./platform.ts";
import { dirname, join } from "node:path";
import { smolinoHome } from "./config.ts";
import { USAGE_AT_SAVE_MS } from "./config.ts";
import { WINDOW_IDS, type UsageReading, type UsageTracker, type WindowId } from "./usage.ts";

const MAX_FILE_BYTES = 4 * 1024;

export function usagePath(): string {
  return join(smolinoHome(), "usage.json");
}

const isWindow = (v: unknown): v is WindowId => typeof v === "string" && (WINDOW_IDS as readonly string[]).includes(v);

// What the file holds. `at` (contract Q): when the readings arrived, epoch ms; absent in a
// file from before contract Q, which is still read (and a daemon from before contract Q
// reads a file with it, since it looks at "v" and "windows" only).
export interface StoredUsage {
  windows: UsageReading[];
  at?: number;
}

const NOTHING: StoredUsage = { windows: [] };

// No windows when the file is missing, too large, not JSON or not the shape saveUsage() writes.
export function loadUsageFile(file: string = usagePath()): StoredUsage {
  let v: unknown;
  try {
    if (statSync(file).size > MAX_FILE_BYTES) return NOTHING;
    v = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return NOTHING;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return NOTHING;
  const o = v as Record<string, unknown>;
  if (o.v !== 1 || !Array.isArray(o.windows) || o.windows.length > WINDOW_IDS.length) return NOTHING;
  if (o.at !== undefined && (typeof o.at !== "number" || !Number.isSafeInteger(o.at) || o.at <= 0)) return NOTHING;
  const out: UsageReading[] = [];
  for (const w of o.windows) {
    if (typeof w !== "object" || w === null) return NOTHING;
    const r = w as Record<string, unknown>;
    if (!isWindow(r.window) || out.some((x) => x.window === r.window)) return NOTHING;
    if (typeof r.pct !== "number" || !(r.pct >= 0 && r.pct <= 100)) return NOTHING;
    if (typeof r.resetsAt !== "number" || !Number.isSafeInteger(r.resetsAt) || r.resetsAt <= 0) return NOTHING;
    out.push({ window: r.window, pct: r.pct, resetsAt: r.resetsAt });
  }
  return o.at === undefined ? { windows: out } : { windows: out, at: o.at as number };
}

export function loadUsage(file: string = usagePath()): UsageReading[] {
  return loadUsageFile(file).windows;
}

// Whole file at once (temporary file, then rename), private. false when it could not be
// written; the caller goes on without it.
export function saveUsage(readings: readonly UsageReading[], file: string = usagePath(), at?: number): boolean {
  try {
    ensurePrivateDir(dirname(file));
    const body = at === undefined ? { v: 1, windows: readings } : { v: 1, windows: readings, at };
    writePrivateAtomic(file, JSON.stringify(body) + "\n");
    return true;
  } catch {
    return false;
  }
}

// The daemon's copy of the file (moved from main.ts in refactoring R3). file null: no file
// is read or written (--dry-run, tests).
export class UsageKeeper {
  private saved = "";                       // the readings as last read from or written to the file
  private savedAt: number | undefined;      // and when they arrived (contract Q)
  private readonly file: string | null;
  private readonly log: (m: string) => void;

  constructor(file: string | null, log: (m: string) => void) {
    this.file = file;
    this.log = log;
  }

  // The last known usage, so there is something to show before Claude Code's next status
  // line update. A window whose reset time has passed is not taken.
  restore(tracker: UsageTracker, now: number): void {
    if (this.file === null) return;
    const stored = loadUsageFile(this.file);
    if (stored.windows.length > 0) {
      // A file from before contract Q has no time: the age stays unknown until the next reading.
      tracker.apply({ agent: "stored", windows: stored.windows }, now, stored.at ?? null);
      this.log(`usage: ${tracker.readings().length} of ${stored.windows.length} stored window(s) still valid`);
    }
    this.saved = JSON.stringify(tracker.readings());
    this.savedAt = tracker.lastReadAt();
  }

  // Written when a percent or a reset time changes, never for the minute countdown; and
  // when the same numbers arrived again USAGE_AT_SAVE_MS after the time in the file, so that
  // after a restart the board's "3m ago" is right to about a minute without a write per
  // status line update.
  keep(tracker: UsageTracker): void {
    if (this.file === null) return;
    const readings = tracker.readings();
    const at = tracker.lastReadAt();
    const key = JSON.stringify(readings);
    const atMoved = at !== undefined && (this.savedAt === undefined || at - this.savedAt >= USAGE_AT_SAVE_MS);
    if (key === this.saved && !atMoved) return;
    this.saved = key;
    this.savedAt = at;
    if (!saveUsage(readings, this.file, at)) this.log("usage: could not save the last known usage");
  }
}
