// smolino daemon: hook lines on a local socket -> session tracker -> heartbeat on USB serial.
// Manual start only (M4): run in its own terminal, stop with Ctrl+C. See --help.
//
// This file only wires the parts together (arguments, socket, serial port, timer, shutdown);
// what is sent and when is decided in bridge.ts.
//
// startDaemon() is the same wiring without the command line, for a front end that runs the
// daemon inside its own process (P4 contract, 2026-11-14: the desktop app). It reads no
// arguments, installs no signal handlers and never exits the process.
//
// Contract F1 (docs/decisions/0012): the optional features (the Bluetooth link, the battery,
// the sound settings, the pet and sound pack transfers) are behind "#extras" (extras.ts);
// this file has the USB link, the hook socket, the hello check and the heartbeats.

import { parseArgs } from "node:util";
import { SerialPort } from "serialport";
import { createExtras } from "#extras";
import type { Bridge, BridgeView, Log } from "./bridge.ts";
import { TICK_MS, socketPath } from "./config.ts";
import type { AltLink, DaemonExtraApi, DaemonExtraOptions, DaemonExtraState } from "./extras.ts";
import { SHUTDOWN_SNAPSHOT, encodeHeartbeat } from "./heartbeat.ts";
import { HelloCheck, type BoardHello } from "./hello.ts";
import { startIpc, type IpcServer } from "./ipc.ts";
import { SerialLink, type LinkState, type PortFactory, type PortFinder } from "./serial.ts";
import { UsageKeeper, usagePath } from "./usage-store.ts";
import { setLangSource } from "./i18n/index.ts";
import type { Lang } from "./i18n/core.ts";

const HELP = `usage: node src/main.ts --port <device> [--echo] [--socket <path>]
       node src/main.ts --dry-run          heartbeats to stdout, no serial
       node src/main.ts --list             list serial ports
  --port     board device, e.g. /dev/cu.usbmodemXXXX (the daemon holds it exclusively;
             stop the daemon before pio upload or pio device monitor)
  --echo     print board output (instead of pio device monitor)
  --socket   hook socket path (default ~/.smolino/daemon.sock, env SMOLINO_SOCKET)`;

// Local wall-clock time HH:MM:SS (toTimeString() starts with it).
export function logTime(d: Date = new Date()): string {
  return d.toTimeString().slice(0, 8);
}

const defaultLog: Log = (m) => process.stderr.write(`${logTime()} [smolino] ${m}\n`);

async function listPorts(): Promise<void> {
  for (const p of await SerialPort.list()) {
    process.stdout.write(`${p.path}\tvid=${p.vendorId ?? "-"} pid=${p.productId ?? "-"} ${p.manufacturer ?? ""}\n`);
  }
}

// The optional features add their own options (DaemonExtraOptions, extras.ts).
export interface DaemonOptions extends DaemonExtraOptions {
  port?: string | PortFinder;             // board device, or how to find it; without it there is no board
  socket?: string;                        // default socketPath()
  log?: Log;
  dryOut?: (line: string) => void;        // without a port: heartbeat lines go here (--dry-run)
  onBoardLine?: (line: string) => void;   // every board line, after the bridge has seen it
  // Where the last known usage is kept across restarts (usage-store.ts). Default: the
  // file in ~/.smolino, except with dryOut (--dry-run), which reads and writes none. null: none.
  usageFile?: string | null;
  factory?: PortFactory;                  // tests
  retryMs?: number;                       // tests
  // Contract I18N (docs/decisions/0010): the language of the messages the app shows, read each
  // time one is made. Absent: English (the command line).
  lang?: () => Lang;
}

// "none": started without a port. The others are the serial link's states.
export type BoardState = "none" | LinkState;
// hello: what the board said about its protocol and firmware (hello.ts).
// link: which link the board is reached over now. The optional features add their own
// fields (DaemonExtraState, extras.ts).
export interface DaemonState extends BridgeView, DaemonExtraState { board: BoardState; hello: BoardHello; link: ActiveLink }
// Contract BL3: which link the board is reached over now (USB first, decision 3); "ble" is
// the second link of extras.ts, when there is one.
export type ActiveLink = "usb" | "ble" | null;

// "transferring": a pet is being sent; the port is kept until that ends (P4 decision).
export type ReleaseResult = "released" | "transferring" | "none";

// The optional features add their own methods (DaemonExtraApi, extras.ts).
export interface Daemon extends DaemonExtraApi {
  readonly socket: string;
  state(): DaemonState;
  // `fn` is called after every change of state(). Returns the function that stops it.
  subscribe(fn: (s: DaemonState) => void): () => void;
  releaseBoard(): Promise<ReleaseResult>;
  attachBoard(): void;
  stop(): Promise<void>;                  // sends the shutdown heartbeat, closes port and socket
}

// Throws when the socket cannot be opened (another daemon is running, bad path).
export async function startDaemon(o: DaemonOptions = {}): Promise<Daemon> {
  if (o.lang !== undefined) setLangSource(o.lang);
  const log = o.log ?? defaultLog;
  const x = createExtras();
  const subscribers = new Set<(s: DaemonState) => void>();
  let link: SerialLink | undefined;
  let alt: AltLink | undefined;               // contract BL3: the second link, when the extras make one
  let releasing: Promise<void> | undefined;   // a release() that has not closed the port yet
  // USB first (decision 3): the second link is used only while the USB port is not open.
  const activeLink = (): ActiveLink => (link?.state === "open" ? "usb" : alt?.isOpen === true ? "ble" : null);
  const writeActive = (line: string): boolean => {
    const a = activeLink();
    return a === "usb" ? link!.write(line) : a === "ble" ? alt!.write(line) : false;
  };
  const send = o.port === undefined && !x.altLinkWanted(o)
    ? (line: string) => { o.dryOut?.(line); return o.dryOut !== undefined; }
    : writeActive;
  const hello = new HelloCheck();
  const state = (): DaemonState => ({
    ...bridge.view(Date.now()), board: activeLink() === "ble" ? "open" : link?.state ?? (alt !== undefined ? "closed" : "none"),
    hello: hello.state,
    link: activeLink(),
    ...x.state(Date.now()),
  });
  const usageFile = o.usageFile !== undefined ? o.usageFile : o.dryOut !== undefined ? null : usagePath();
  const usageKeeper = new UsageKeeper(usageFile, log);
  const changed = (): void => {
    usageKeeper.keep(bridge.usage);
    if (subscribers.size === 0) return;
    const s = state();
    for (const fn of [...subscribers]) fn(s);
  };
  const bridge: Bridge = x.makeBridge(o, send, log, { onChange: changed });

  usageKeeper.restore(bridge.usage, Date.now());

  const sock = o.socket ?? socketPath();
  const ipc: IpcServer = await startIpc(sock, (line, reply) => bridge.onLine(line, Date.now(), reply), log);
  log(`listening on ${sock}`);

  // Lines from the board on USB that a caller waits for (contract BL3: the Bluetooth buttons).
  const usbWaiters = new Set<{ re: RegExp; done: (l: string | null) => void }>();
  const waitUsbLine = (re: RegExp, ms: number): Promise<string | null> => new Promise((resolve) => {
    const w = { re, done: (l: string | null) => { clearTimeout(t); usbWaiters.delete(w); resolve(l); } };
    const t = setTimeout(() => w.done(null), ms);
    usbWaiters.add(w);
  });

  // A line from the board. Only the link in use speaks for the board.
  const onBoardLine = (src: "usb" | "ble", l: string): void => {
    if (src === "usb") for (const w of [...usbWaiters]) if (w.re.test(l)) w.done(l);
    if (src !== activeLink()) return;
    if (hello.onBoardLine(l)) {
      bridge.setBoardProtocol(hello.state.protocol, Date.now(), hello.state.packVersion, hello.state.sfx, hello.state.use);
      x.onHello();
      changed();
    }
    if (x.onBoardLine(l, Date.now())) changed();
    bridge.onBoardLine(l, Date.now());
    o.onBoardLine?.(l);
  };

  // Either link opened, closed or was released. The second link is wanted while USB is not open
  // and not released (a firmware write holds the board on USB). When the link in use changes,
  // the new board is asked the protocol question first, then gets the current state.
  let lastActive: ActiveLink = null;
  let altMayStart = false;   // after its startMs: USB had its chance to open first
  const linkChanged = (): void => {
    alt?.setWanted(altMayStart && (link === undefined || link.state === "closed"));
    const a = activeLink();
    if (a !== lastActive) {
      lastActive = a;
      const now = Date.now();
      hello.onClosed();
      bridge.setOverBle(a === "ble");
      if (a !== null) writeActive(hello.onOpen(now));
      bridge.setBoardProtocol(null, now);   // the next board may be an older one
      x.onBoardChanged();   // the next board reports its own state after the hello answer
      if (a !== null) bridge.resend(now);
    }
    changed();
  };

  x.start({
    options: o, log, hello, bridge, activeLink, writeActive, usb: () => link, waitUsbLine, changed, linkChanged,
  });
  const altMade = x.altLink({ onBoardLine: (l) => onBoardLine("ble", l), onState: () => linkChanged() });
  alt = altMade?.link;
  if (o.port !== undefined) {
    link = new SerialLink({
      path: o.port,
      log,
      ...(o.factory === undefined ? {} : { factory: o.factory }),
      ...(o.retryMs === undefined ? {} : { retryMs: o.retryMs }),
      onBoardLine: (l) => onBoardLine("usb", l),
      onState: () => linkChanged(),
    });
    link.start();
  }
  let altTimer: NodeJS.Timeout | undefined;
  if (alt !== undefined) {
    alt.start();
    altTimer = setTimeout(() => {
      altMayStart = true;
      linkChanged();
    }, altMade!.startMs);
  }
  const timer = setInterval(() => {
    if (hello.onTick(Date.now())) changed();
    bridge.tick(Date.now());
    if (x.tick(Date.now())) changed();
  }, TICK_MS);

  let stopped: Promise<void> | undefined;
  return {
    ...x.api(),
    socket: sock,
    state,
    subscribe(fn) {
      subscribers.add(fn);
      return () => { subscribers.delete(fn); };
    },
    async releaseBoard() {
      if (link === undefined) return "none";
      if (releasing === undefined) {
        if (bridge.transferring) return "transferring";
        // A transfer asked for from here on fails with "the board is not connected".
        releasing = link.release().finally(() => { releasing = undefined; });
      }
      await releasing;
      return "released";
    },
    attachBoard() {
      link?.attach();
    },
    stop() {
      stopped ??= (async () => {
        log("stopping");
        clearInterval(timer);
        subscribers.clear();
        x.stop();
        o.dryOut?.(encodeHeartbeat(SHUTDOWN_SNAPSHOT));
        if (altTimer !== undefined) clearTimeout(altTimer);
        const overAlt = activeLink() === "ble";
        await link?.stop(encodeHeartbeat(SHUTDOWN_SNAPSHOT));
        await alt?.stop(overAlt ? encodeHeartbeat(SHUTDOWN_SNAPSHOT) : undefined);
        for (const w of [...usbWaiters]) w.done(null);
        await ipc.close();
      })();
      return stopped;
    },
  };
}

async function run(): Promise<void> {
  const { values } = parseArgs({
    options: {
      port: { type: "string" },
      socket: { type: "string" },
      echo: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      list: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  });
  if (values.help) {
    process.stdout.write(HELP + "\n");
    return;
  }
  if (values.list) {
    await listPorts();
    return;
  }
  const dry = values["dry-run"] === true;
  if (!dry && values.port === undefined) {
    process.stderr.write(HELP + "\n");
    process.exitCode = 2;
    return;
  }

  let daemon: Daemon;
  try {
    daemon = await startDaemon({
      ...(dry || values.port === undefined ? {} : { port: values.port }),
      ...(values.socket === undefined ? {} : { socket: values.socket }),
      ...(dry ? { dryOut: (line: string) => { process.stdout.write(line); } } : {}),
      // --echo prints board lines, except the per-chunk acks (up to 2048 for one pet).
      ...(values.echo ? { onBoardLine: (l: string) => { if (!l.startsWith("@pet ack ")) process.stdout.write(`[board] ${l}\n`); } } : {}),
    });
  } catch (e) {
    defaultLog(`cannot start: ${(e as Error).message}`);
    process.exitCode = 1;
    return;
  }

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), 2_000).unref();
    await daemon.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (import.meta.main) {
  run().catch((e) => {
    defaultLog(`fatal: ${(e as Error).message}`);
    process.exit(1);
  });
}
