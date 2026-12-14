// USB serial link to the board (M4 decision 4).
//
// Port ownership: the daemon holds the port exclusively while it runs (serialport locks it with
// flock LOCK_EX, bindings-cpp src/serialport_unix.cpp:273-275). Stop the daemon before
// `pio run -t upload` or `pio device monitor`. --echo prints board output instead of a monitor.
//
// Reset avoidance: open with hupcl:false and immediately set DTR/RTS low. Whether this avoids
// a reset on the ESP32-S3 USB-Serial/JTAG port is NOT established (macOS may raise DTR on
// open(); hupcl:false only skips setting HUPCL, serialport_unix.cpp:179,255). Checked on the
// board by test T5 (boot banner must not reappear).
//
// No board: retry every RECONNECT_MS; the same error is logged once.
//
// Release (P4 contract, 2026-11-14): release() closes the port and stops the retries, so
// `pio run -t upload` or `pio device monitor` can open it while the daemon keeps running;
// attach() starts opening again. While released every write() returns false.

import { SerialPort } from "serialport";
import { BAUD_RATE, RECONNECT_MS } from "./config.ts";

type Done = (err: Error | null | undefined) => void;

// The subset of SerialPort used here; SerialPortMock satisfies it too (tests).
export interface PortLike {
  readonly isOpen: boolean;
  open(cb: Done): void;
  set(o: { dtr: boolean; rts: boolean }, cb: Done): unknown;
  write(data: string): boolean;
  drain(cb: Done): void;
  close(cb: Done): void;
  on(ev: string, fn: (...a: any[]) => void): unknown;
  removeAllListeners(): unknown;
}

export type PortFactory = (path: string) => PortLike;

export const realPort: PortFactory = (path) =>
  new SerialPort({ path, baudRate: BAUD_RATE, autoOpen: false, hupcl: false }) as unknown as PortLike;

const BOARD_LINE_MAX = 512;

// The board's USB-Serial/JTAG port: VID 303A, PID 1001 (read from the board, docs/m1-results.md
// "USB VID:PID=303A:1001"; the same ids are in PlatformIO's board file, docs/analysis.md).
export const BOARD_USB_VID = "303a";
export const BOARD_USB_PID = "1001";

export interface ListedPort { path: string; vendorId?: string | undefined; productId?: string | undefined }

// The first listed port with the board's ids, as its call-out device: serialport lists
// /dev/tty.usbmodemN on macOS, and the daemon, pio and esptool all use /dev/cu.usbmodemN.
// Any other ESP32-S3 on USB-Serial/JTAG has the same ids and is not told apart.
export function pickBoardPort(ports: readonly ListedPort[]): string | undefined {
  const p = ports.find((x) => x.vendorId?.toLowerCase() === BOARD_USB_VID && x.productId?.toLowerCase() === BOARD_USB_PID);
  return p?.path.replace(/^\/dev\/tty\./, "/dev/cu.");
}

// Looks for the board each time the link wants to open (a front end with no --port).
export type PortFinder = () => Promise<string | undefined>;
export const findBoardPort: PortFinder = async () => pickBoardPort(await SerialPort.list());

export interface SerialLinkOptions {
  path: string | PortFinder;
  factory?: PortFactory;
  log: (m: string) => void;
  onOpen?: () => void;                 // called after DTR/RTS are set; send current state here
  onBoardLine?: (line: string) => void; // pet transfer answers, --echo
  retryMs?: number;                     // default RECONNECT_MS (tests use a short value)
  onState?: (s: LinkState) => void;     // called when state changes
}

// "closed": not open, retrying. "released": not open and not trying, until attach().
export type LinkState = "closed" | "open" | "released";

export class SerialLink {
  private port: PortLike | undefined;
  private timer: NodeJS.Timeout | undefined;
  private lastErr: string | undefined;
  private stopped = true;
  private released = false;
  private opening: Promise<void> | undefined;   // an open() whose callbacks have not all run
  private toldState: LinkState | undefined;
  private rx = "";
  private readonly opts: SerialLinkOptions;

  constructor(opts: SerialLinkOptions) {
    this.opts = opts;
  }

  get isOpen(): boolean {
    return this.port !== undefined && this.port.isOpen;
  }

  get state(): LinkState {
    return this.released ? "released" : this.isOpen ? "open" : "closed";
  }

  // Not opening and not allowed to: stopped for good, or released until attach().
  private get idle(): boolean {
    return this.stopped || this.released;
  }

  private tellState(): void {
    const s = this.state;
    if (s === this.toldState) return;
    this.toldState = s;
    this.opts.onState?.(s);
  }

  start(): void {
    this.stopped = false;
    this.tryOpen();
  }

  // Resolves when the port is closed (another program can open it). Also waits for an
  // open() that was already under way and closes what it opened.
  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.opening !== undefined) await this.opening;
    const p = this.port;
    this.port = undefined;
    if (p !== undefined && p.isOpen) await new Promise<void>((r) => p.close(() => r()));
    if (!this.stopped) this.opts.log("serial: released (not reconnecting until attached)");
    this.tellState();
  }

  attach(): void {
    if (!this.released) return;
    this.released = false;
    this.lastErr = undefined;
    this.tellState();
    if (!this.stopped) {
      this.opts.log("serial: attached");
      this.tryOpen();
    }
  }

  private report(msg: string): void {
    if (msg !== this.lastErr) {
      this.opts.log(`serial: ${msg} (retry every ${(this.opts.retryMs ?? RECONNECT_MS) / 1000}s)`);
      this.lastErr = msg;
    }
  }

  private schedule(): void {
    if (this.idle || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.tryOpen();
    }, this.opts.retryMs ?? RECONNECT_MS);
  }

  private tryOpen(): void {
    if (this.idle || this.port !== undefined || this.opening !== undefined) return;
    this.opening = new Promise<void>((settled) => {
      const done = (): void => { this.opening = undefined; settled(); };
      void this.resolvePath().then((path) => {
        if (this.idle) return done();
        if (path === undefined) {
          this.report("no board found");
          this.schedule();
          return done();
        }
        this.openPort(path, done);
      });
    });
  }

  private resolvePath(): Promise<string | undefined> {
    const p = this.opts.path;
    return typeof p === "string" ? Promise.resolve(p) : p().catch(() => undefined);
  }

  // `done` is called when every callback of this open() has run and the port is either
  // kept in this.port or closed.
  private openPort(path: string, done: () => void): void {
    const p = (this.opts.factory ?? realPort)(path);
    p.open((err) => {
      if (err) {
        p.removeAllListeners();
        this.report(err.message);
        this.schedule();
        done();
        return;
      }
      if (this.idle) {
        p.close(() => done());
        return;
      }
      p.set({ dtr: false, rts: false }, (e) => {
        if (e) this.opts.log("serial: could not set DTR/RTS low");
        if (this.idle) {
          // Stopped or released while opening: the port must not stay held.
          if (p.isOpen) p.close(() => done()); else done();
          return;
        }
        this.port = p;
        this.lastErr = undefined;
        this.opts.log(`serial: open ${path}`);
        done();
        this.tellState();
        this.opts.onOpen?.();
      });
      p.on("data", (b: Buffer) => this.onData(b));
      p.on("error", () => { /* followed by close */ });
      p.on("close", () => {
        if (this.port === p) this.port = undefined;
        p.removeAllListeners();
        if (!this.idle) {
          this.opts.log("serial: closed (unplugged?)");
          this.lastErr = undefined;
          this.schedule();
        }
        this.tellState();
      });
    });
  }

  private onData(b: Buffer): void {
    if (this.opts.onBoardLine === undefined) return; // read and discard
    this.rx += b.toString("latin1");
    let nl: number;
    while ((nl = this.rx.indexOf("\n")) >= 0) {
      const line = this.rx.slice(0, nl).replace(/\r$/, "");
      this.rx = this.rx.slice(nl + 1);
      this.opts.onBoardLine(line.slice(0, BOARD_LINE_MAX));
    }
    if (this.rx.length > BOARD_LINE_MAX) this.rx = "";
  }

  // Returns false when the port is not open (the line is dropped; the next keepalive or the
  // onOpen resend brings the board up to date).
  write(line: string): boolean {
    if (!this.isOpen || this.port === undefined) return false;
    this.port.write(line);
    return true;
  }

  async stop(finalLine?: string): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const p = this.port;
    this.port = undefined;
    if (p === undefined || !p.isOpen) return;
    if (finalLine !== undefined) {
      p.write(finalLine);
      await new Promise<void>((r) => p.drain(() => r()));
    }
    await new Promise<void>((r) => p.close(() => r()));
  }
}
