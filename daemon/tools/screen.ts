// Contract SC (docs/decisions/0013, 2026-12-10): the screen check tool for the development
// firmware (env amoled216-m3-dev / amoled216-m3-pro-dev, the `scr` command). Run by hand, on
// the user's instruction, with the app's daemon off the port (menu bar: release the board).
// Not part of the daemon or the app.
//
//   node tools/screen.ts cap [name]      one capture of what the board shows now
//   node tools/screen.ts cmd "<line>"    one test command (screen-lib.ts allowedCommand only)
//   node tools/screen.ts run             every state, the usage screen and rotations 1..3,
//                                        then a contact sheet; the board is put back after
//   --port /dev/cu.usbmodemN             else the first port with the board's USB ids
//
// While it runs it sends a fixed heartbeat every 2 s (made-up numbers, below), so the screen
// does not go dark and shows the same data each time. It sends nothing else than that, hello
// is not sent, and the commands allowedCommand() lets through. Pictures go to
// ~/.smolino/screens/ (folder 0700, files 0600; the newest 20 entries are kept).
import { chmodSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SerialPort } from "serialport";
import { BAUD_RATE, smolinoHome } from "../src/config.ts";
import { encodeHeartbeat } from "../src/heartbeat.ts";
import { findBoardPort } from "../src/serial.ts";
import type { Snapshot } from "../src/sessions.ts";
import { STATES, ScrCollector, allowedCommand, contactSheet, encodePng, toRgb, type Frame } from "./screen-lib.ts";

const KEEP = 20;
const HEARTBEAT_EVERY_MS = 2_000;
const SETTLE_MS = 1_500;            // after a command, before the capture: animation frames drawn
const SCR_GAP_MS = 5_300;           // the board allows one dump per 5 s (screen_dump.h kMinIntervalMs)
const SCR_TIMEOUT_MS = 30_000;

const FIXTURE: Snapshot = { total: 1, running: 1, waiting: 0, completed: false, msg: "screen check", state: "working", sub: 0 };
const USAGE = { "5h": { pct: 42, min: 134 }, "7d": { pct: 17, min: 5012 } };
const QUICK = { age: 5, ctx: 61, mdl: "Opus 5.5", tl: [["Bash", 41], ["Edit", 18], ["Read", 12]] as Array<[string, number]> };

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const stamp = (): string => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
const say = (s: string): void => { process.stdout.write(s + "\n"); };

class Board {
  private rx = "";
  private listeners = new Set<(line: string) => void>();
  private beat: NodeJS.Timeout | undefined;
  private lastScr = 0;
  private readonly port: SerialPort;

  private constructor(port: SerialPort) {
    this.port = port;
    port.on("data", (d: Buffer) => {
      this.rx += d.toString("latin1");
      let i: number;
      while ((i = this.rx.indexOf("\n")) >= 0) {
        const line = this.rx.slice(0, i).replace(/\r$/, "");
        this.rx = this.rx.slice(i + 1);
        if (!line.startsWith("@scr d ")) say(`[board] ${line.slice(0, 160)}`);
        for (const fn of this.listeners) fn(line);
      }
      if (this.rx.length > 4096) this.rx = "";
    });
  }

  static async open(path: string): Promise<Board> {
    const port = new SerialPort({ path, baudRate: BAUD_RATE, autoOpen: false, hupcl: false });
    await new Promise<void>((ok, no) => port.open((e) => (e ? no(e) : ok())));
    // As daemon/src/serial.ts: DTR/RTS low right away (the reset question is noted there).
    await new Promise<void>((ok) => port.set({ dtr: false, rts: false }, () => ok()));
    return new Board(port);
  }

  private write(line: string): Promise<void> {
    return new Promise((ok) => { this.port.write(line); this.port.drain(() => ok()); });
  }

  startHeartbeat(): void {
    const send = (): void => { void this.write(encodeHeartbeat(FIXTURE, USAGE, 2, QUICK)); };
    send();
    this.beat = setInterval(send, HEARTBEAT_EVERY_MS);
  }

  async cmd(line: string): Promise<void> {
    if (!allowedCommand(line)) throw new Error(`not an allowed command: ${JSON.stringify(line)}`);
    await this.write(line + "\n");
  }

  waitLine(re: RegExp, ms: number): Promise<RegExpMatchArray | undefined> {
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.listeners.delete(fn); resolve(undefined); }, ms);
      const fn = (line: string): void => {
        const m = line.match(re);
        if (m) { clearTimeout(t); this.listeners.delete(fn); resolve(m); }
      };
      this.listeners.add(fn);
    });
  }

  // Until the board takes the next `scr` (one per 5 s).
  async readyForScr(): Promise<void> {
    const wait = this.lastScr + SCR_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
  }

  async capture(): Promise<Frame> {
    await this.readyForScr();
    const c = new ScrCollector();
    const result = new Promise<Frame>((resolve, reject) => {
      const t = setTimeout(() => { this.listeners.delete(fn); reject(new Error("no frame within 30 s")); }, SCR_TIMEOUT_MS);
      const fn = (line: string): void => {
        const done = (f?: Frame, err?: Error): void => { clearTimeout(t); this.listeners.delete(fn); if (f) resolve(f); else reject(err); };
        if (line.startsWith("[dev] scr:") && !line.startsWith("[dev] scr: sent")) return done(undefined, new Error(line));
        const r = c.feed(line);
        if (r.kind === "frame") done(r.frame);
        else if (r.kind === "error") done(undefined, new Error(`@scr: ${r.reason}`));
      };
      this.listeners.add(fn);
    });
    await this.cmd("scr");
    try {
      return await result;
    } finally {
      this.lastScr = Date.now();
    }
  }

  async close(): Promise<void> {
    if (this.beat) clearInterval(this.beat);
    await new Promise<void>((ok) => this.port.close(() => ok()));
  }
}

function screensDir(): string {
  const dir = join(smolinoHome(), "screens");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

function prune(dir: string): void {
  const entries = readdirSync(dir).map((name) => ({ name, t: statSync(join(dir, name)).mtimeMs })).sort((a, b) => b.t - a.t);
  for (const e of entries.slice(KEEP)) rmSync(join(dir, e.name), { recursive: true, force: true });
}

function savePng(path: string, w: number, h: number, rgb: Buffer): void {
  writeFileSync(path, encodePng(w, h, rgb), { mode: 0o600 });
  say(`saved ${path}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const pi = args.indexOf("--port");
  const portArg = pi >= 0 ? args.splice(pi, 2)[1] : undefined;
  const [what = "", arg] = args;
  if (!["cap", "cmd", "run"].includes(what)) {
    say('usage: node tools/screen.ts cap [name] | cmd "<line>" | run   [--port /dev/cu.usbmodemN]');
    process.exitCode = 2;
    return;
  }
  if (what === "cmd" && (arg === undefined || !allowedCommand(arg))) {
    say(`not an allowed command: ${JSON.stringify(arg ?? "")} (state <name|auto> | screen usage|char | rot [auto|0..3] | scr)`);
    process.exitCode = 2;
    return;
  }
  const path = portArg ?? (await findBoardPort());
  if (path === undefined) throw new Error("no board on USB");
  let board: Board;
  try {
    board = await Board.open(path);
  } catch (e) {
    throw new Error(`cannot open ${path}: ${(e as Error).message} (is the app holding it? menu bar: release the board)`);
  }
  const dir = screensDir();
  board.startHeartbeat();
  await sleep(SETTLE_MS);
  try {
    if (what === "cmd") {
      await board.cmd(arg!);
      await sleep(500);
    } else if (what === "cap") {
      const f = await board.capture();
      const name = (arg ?? "cap").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
      savePng(join(dir, `${stamp()}-${name}.png`), f.w, f.h, toRgb(f));
      prune(dir);
    } else {
      await run(board, dir);
    }
  } finally {
    await board.close();
  }
}

async function run(board: Board, top: string): Promise<void> {
  const dir = join(top, `run-${stamp()}`);
  mkdirSync(dir, { mode: 0o700 });
  await board.cmd("rot");
  const rot = await board.waitLine(/^\[m3\] rot (\d) \((auto|manual)/, 3_000);
  const restoreRot = rot === undefined || rot[2]!.startsWith("auto") ? "rot auto" : `rot ${rot[1]}`;
  const shots: Array<{ name: string; frame: Frame }> = [];
  // The scene's command goes out only when the board will take the next dump, then SETTLE_MS:
  // the name and msg show for 5 s after a change (app_config.h kTextShowMs), so the capture
  // must come well inside that (first run 2026-12-10 waited 5.3 s and missed them).
  const shoot = async (name: string, ...cmds: string[]): Promise<void> => {
    await board.readyForScr();
    for (const c of cmds) await board.cmd(c);
    await sleep(SETTLE_MS);
    const frame = await board.capture();
    shots.push({ name, frame });
    savePng(join(dir, `${String(shots.length).padStart(2, "0")}-${name}.png`), frame.w, frame.h, toRgb(frame));
  };
  try {
    await board.cmd("rot 0");
    await board.cmd("screen char");
    for (const s of STATES) await shoot(`state-${s}`, `state ${s}`);
    await board.cmd("state auto");
    await shoot("usage", "screen usage");
    await board.cmd("screen char");
    await board.cmd("state idle");
    for (const r of [1, 2, 3]) await shoot(`rot-${r}`, `rot ${r}`);
  } finally {
    // Put the board back as it was, whatever happened above.
    await board.cmd("state auto");
    await board.cmd("screen char");
    await board.cmd(restoreRot);
    await sleep(300);
    say(`board put back: state auto, screen char, ${restoreRot}`);
  }
  const sheet = contactSheet(shots.map((s) => s.frame), 5);
  savePng(join(dir, "sheet.png"), sheet.w, sheet.h, sheet.rgb);
  writeFileSync(join(dir, "index.txt"), shots.map((s, i) => `${i + 1}\t${s.name}\trot ${s.frame.rotation}`).join("\n") + "\n", { mode: 0o600 });
  say(`${shots.length} pictures in ${dir} (sheet.png: 5 per row, in index.txt order)`);
  prune(top);
}

main().catch((e: unknown) => {
  say(`screen: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
