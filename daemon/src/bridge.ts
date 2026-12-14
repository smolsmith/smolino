// Bridge: socket lines in, heartbeat lines out. No I/O of its own: the caller passes each
// line with the time it arrived, a `send` function for heartbeats and a `log` function, so
// the same object runs behind the serial port, --dry-run, the tests, and later other front
// ends.
//
// Logs carry event kinds and counts only, never line contents or tool names.
//
// Transfers (contract P3, 2026-11-12): a sender's lines go out through the same `send`, the
// board's "@<word>" lines come in through onBoardLine(). Only one transfer runs at a time.
// While it runs, at most one heartbeat is sent per board answer, so the board never holds
// more than one data line and one heartbeat. Contract F1 (docs/decisions/0012): what starts
// a transfer (the pet and sound packs) is the paid part's subclass, pro/bridge-pro.ts.
//
// Usage screen (contract Q, docs/decisions/0005-usage-screen.md): socket lines with src
// "session" (the status line's context percent and model) go to SessionStats, PreToolUse
// hooks are counted in ToolCounter, and the heartbeat carries both as "q" to a board whose
// hello says use=1 or more. A change of "q" alone sends nothing: it goes with the next
// heartbeat (a state change or the keepalive), so a burst of tool calls is not a burst of lines.

import { toAgentEvent } from "./adapters/claude-code.ts";
import { toSessionEvent, toUsageEvent } from "./adapters/claude-code-statusline.ts";
import { KEEPALIVE_MS } from "./config.ts";
import { encodeHeartbeat, sameSnapshot, type QuickView } from "./heartbeat.ts";
import type { Reply } from "./ipc.ts";
import type { PetEvent, Sender, Step } from "./transfer-job.ts";
import { SessionStats } from "./session-stats.ts";
import { SessionTracker, type Snapshot } from "./sessions.ts";
import { ToolCounter } from "./tool-counter.ts";
import { UsageTracker, samePct, sameUsage, type UsageView } from "./usage.ts";
import { dt } from "./i18n/index.ts";

export type Log = (m: string) => void;

export interface BridgeOptions {
  // Called when view() would return something different from the last call of onChange
  // (a front end redraws). Never called for a heartbeat that only repeats the state.
  onChange?: () => void;
  // Tests: the day of a time, for the tool counts (tool-counter.ts; default local time).
  dayOf?: (now: number) => string;
}

// What a front end shows: the same numbers the board gets, and whether a pet is being sent.
export interface BridgeView {
  snapshot: Snapshot;
  usage: UsageView | undefined;
  // When the usage numbers last arrived (epoch ms), undefined when not known (contract Q).
  usageReadAt: number | undefined;
  transferring: boolean;
}

interface Job { sender: Sender; reply: Reply | undefined; heartbeatAllowed: boolean }

// A number from the board's hello: an integer of 1 or more, else `fallback` (absent or not valid).
export const atLeastOne = (x: number | null, fallback: number): number =>
  x !== null && Number.isInteger(x) && x >= 1 ? x : fallback;

// One socket line and its source: "hook", "statusline", "session", or one a subclass takes
// (onOtherLine; the paid part's "pet") (Bridge.onLine routes by it).
export function parseWireLine(line: string): { src: string; obj: unknown } | null {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof o !== "object" || o === null || Array.isArray(o)) return null;
  const r = o as Record<string, unknown>;
  if (r.v !== 1 || typeof r.src !== "string") return null;
  return { src: r.src, obj: o };
}

export class Bridge {
  readonly tracker = new SessionTracker();
  readonly usage = new UsageTracker();
  readonly sessionStats = new SessionStats();
  readonly tools: ToolCounter;
  private last: Snapshot | undefined;
  private lastUsage: UsageView | undefined;
  private lastSentAt = 0;
  private job: Job | undefined;
  private readonly send: (line: string) => boolean;
  protected readonly log: Log;
  private readonly onChange: (() => void) | undefined;
  private told: BridgeView | undefined;   // what onChange was last called for
  private boardProtocol = 1;              // what the board answered to hello; 1 until it does
  private boardUse = 0;                   // 1 or more: the board has the usage screen (hello "use=")
  protected overBle = false;              // the board is reached over Bluetooth (no transfers)

  constructor(send: (line: string) => boolean, log: Log, options: BridgeOptions = {}) {
    this.send = send;
    this.log = log;
    this.onChange = options.onChange;
    this.tools = new ToolCounter(options.dayOf);
  }

  get transferring(): boolean {
    return this.job !== undefined;
  }

  view(now: number): BridgeView {
    return { snapshot: this.tracker.snapshot(now), usage: this.usage.view(now), usageReadAt: this.usage.lastReadAt(), transferring: this.transferring };
  }

  // The heartbeat "q" for a board with the usage screen; undefined for any other board.
  quick(now: number): QuickView | undefined {
    if (this.boardUse < 1) return undefined;
    const q: QuickView = {};
    const age = this.usage.view(now) === undefined ? undefined : this.usage.ageS(now);
    if (age !== undefined) q.age = age;
    const s = this.sessionStats.latest();
    if (s?.ctx !== undefined) q.ctx = s.ctx;
    if (s?.mdl !== undefined) q.mdl = s.mdl;
    const tl = this.tools.top(now);
    if (tl.length > 0) q.tl = tl;
    return q;
  }

  // Separate from `last` / `lastUsage`: those follow what was sent to the board, and a
  // heartbeat can be held back during a transfer while the state still changed.
  private tell(v: BridgeView): void {
    if (this.onChange === undefined) return;
    const t = this.told;
    if (t !== undefined && t.transferring === v.transferring && t.usageReadAt === v.usageReadAt &&
        sameSnapshot(t.snapshot, v.snapshot) && sameUsage(t.usage, v.usage)) return;
    this.told = v;
    this.onChange();
  }

  onLine(line: string, now: number, reply?: Reply): void {
    const wire = parseWireLine(line);
    if (wire === null) {
      this.log("ipc: ignored malformed line");
      return;
    }
    if (wire.src === "statusline") {
      const usage = toUsageEvent(wire.obj);
      if (usage === null) {
        this.log("ipc: ignored src=statusline");
        return;
      }
      this.usage.apply(usage, now);
      this.push(now, false, "usage");
      return;
    }
    if (wire.src === "session") {
      const ev = toSessionEvent(wire.obj);
      if (ev === null) {
        this.log("ipc: ignored src=session");
        return;
      }
      this.sessionStats.apply(ev, now);   // goes with the next heartbeat
      return;
    }
    if (wire.src !== "hook") {
      if (this.onOtherLine(wire.src, wire.obj, now, reply)) return;
      this.log(`ipc: ignored src=${/^[a-z]{1,16}$/.test(wire.src) ? wire.src : "?"}`);
      return;
    }
    const ev = toAgentEvent(wire.obj);
    if (ev === null) return;
    this.tracker.apply(ev, now);
    if (ev.kind === "tool") this.tools.count(ev.tool, now);
    if (ev.kind === "end") this.sessionStats.drop(ev.session);
    // Counts only (no tool name): how often a tool fails, to decide later whether that
    // deserves a state of its own (contract H decision 1).
    if (ev.kind === "tool_fail") this.log(`tool_fail: failed=${this.tracker.toolFails} interrupted=${this.tracker.toolInterrupts}`);
    this.push(now, false, ev.kind);
  }

  // Timer: session expiry, end of the completed hold, usage window expiry, minute countdown.
  tick(now: number): void {
    if (this.job !== undefined) this.runStep(this.job.sender.onTick(now), now);
    this.tracker.expire(now);
    this.usage.expire(now);
    this.sessionStats.expire(now);
    this.push(now, now - this.lastSentAt >= KEEPALIVE_MS, "expire");
  }

  // The board's answer to the protocol question, or null when there is none (port closed,
  // no answer yet, older firmware). Decides which heartbeat fields are written; a change
  // sends the state again in the new shape.
  // packVersion: the board's "pack=", sfx: its "sfx=" (hello.ts): what the paid part's
  // transfers need (pro/bridge-pro.ts keeps them); the core does not use them.
  // use: the board's "use=" (contract Q); without it the heartbeat has no "q".
  setBoardProtocol(protocol: number | null, now: number, packVersion: number | null = null, sfx: number | null = null,
                   use: number | null = null): void {
    void packVersion;
    void sfx;
    const u = atLeastOne(use, 0);
    const p = atLeastOne(protocol, 1);
    if (p === this.boardProtocol && u === this.boardUse) return;
    this.boardProtocol = p;
    this.boardUse = u;
    this.push(now, true, "hello");
  }

  // Contract BL3: whether the open link is Bluetooth. Transfers are refused while it is.
  setOverBle(v: boolean): void {
    this.overBle = v;
  }

  // Serial (re)opened: send the current state right away. A transfer that was running is
  // over: the board may have restarted.
  resend(now: number): void {
    if (this.job !== undefined) this.runStep(this.job.sender.fail(dt("send.reopened")), now);
    this.push(now, true, "open");
  }

  // One line printed by the board. Only the "@pet" / "@sfx" lines of the running transfer are used.
  onBoardLine(line: string, now: number): void {
    if (this.job === undefined || !line.startsWith(`@${this.job.sender.word} `)) return;
    this.job.heartbeatAllowed = true;
    this.runStep(this.job.sender.onBoardLine(line, now), now);
  }

  // A socket line of another source: true when a subclass took it (contract F1). The core takes none.
  protected onOtherLine(src: string, obj: unknown, now: number, reply: Reply | undefined): boolean {
    void src; void obj; void now; void reply;
    return false;
  }

  // A transfer that does not start: logged under its word ("pet" or "sfx"), one error event.
  protected refuse(word: string, reason: string, reply: Reply | undefined): void {
    this.log(`${word}: refused (${reason})`);
    reply?.send(JSON.stringify({ pet: "error", reason } satisfies PetEvent) + "\n");
    reply?.end();
  }

  // The client's connection is kept before the sender is made (`makeSender` may throw for a
  // pack of a bad size), then the transfer's first step runs.
  protected startJob(reply: Reply | undefined, now: number, what: string, makeSender: () => Sender): void {
    reply?.keep();
    this.job = { sender: makeSender(), reply, heartbeatAllowed: true };
    this.log(what);
    this.tell(this.view(now));
    this.runStep(this.job.sender.start(now), now);
  }

  // Sends what the transfer wants sent and tells the client what happened.
  private runStep(step: Step, now: number): void {
    const job = this.job;
    if (job === undefined) return;
    const events = [...step.events];
    for (const line of step.send) {
      if (this.send(line)) continue;
      events.push(...job.sender.fail(dt("send.notConnected")).events);
      break;
    }
    for (const e of events) {
      job.reply?.send(JSON.stringify(e) + "\n");
      if (e.pet === "done") this.log(`${job.sender.word}: done, ${e.bytes} bytes, sent in ${e.sendMs} ms, stored in ${e.finishMs} ms`);
      if (e.pet === "error") this.log(`${job.sender.word}: failed (${e.reason})${job.sender.detail === undefined ? "" : ` [${job.sender.detail}]`}`);
    }
    if (!job.sender.finished) return;
    this.job = undefined;
    job.reply?.end();
    this.push(now, true, "pet");   // heartbeats held back during the transfer
  }

  private push(now: number, force: boolean, why: string): void {
    const s = this.tracker.snapshot(now);
    const u = this.usage.view(now);
    this.tell({ snapshot: s, usage: u, usageReadAt: this.usage.lastReadAt(), transferring: this.transferring });
    const changed = !sameSnapshot(this.last, s);
    const usageChanged = !sameUsage(this.lastUsage, u);
    if (!force && !changed && !usageChanged) return;
    if (this.job !== undefined) {
      // One heartbeat per board answer; the next tick or event tries again.
      if (!this.job.heartbeatAllowed) return;
      this.job.heartbeatAllowed = false;
    }
    if (this.send(encodeHeartbeat(s, u, this.boardProtocol, this.quick(now)))) this.lastSentAt = now;
    if (changed) {
      this.log(`${why}: total=${s.total} running=${s.running} waiting=${s.waiting} completed=${s.completed} state=${s.state} sub=${s.sub}`);
    }
    // Numbers only, and only when a percent changes (the minute countdown is not logged).
    if (!samePct(this.lastUsage, u)) {
      this.log(`usage: 5h=${u?.["5h"]?.pct ?? "-"} 7d=${u?.["7d"]?.pct ?? "-"}`);
    }
    this.last = s;
    this.lastUsage = u;
  }
}
