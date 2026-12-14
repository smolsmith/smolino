// Web Serial's SerialPort over node serialport, for esptool-js (contract U2, 2026-11-27).
//
// esptool-js 0.7.1 talks to a browser SerialPort (lib/webserial.js `Transport`). It uses only:
// open({ baudRate }), close(), readable, writable, setSignals({ dataTerminalReady,
// requestToSend, break }) and getInfo() (lib/webserial.js:48-66, 139-147, 165-205, 418-446,
// 453-460, 494-511). This class gives it exactly that over the same serialport package the
// daemon uses, so the app's main process can write firmware without a browser port.
//
// Signals: Web Serial changes only the signals named in a setSignals() call. serialport's
// set() fills every flag that is not given with its default, dtr: true and rts: true
// (@serialport/stream 13.0.0 dist/index.js:18-22, 265). esptool-js changes RTS and DTR in
// separate calls (lib/webserial.js:418-434, the USB-Serial/JTAG reset in lib/reset.js:53-69),
// so this class keeps the last value of each and always sends all three.
//
// Opening sets DTR and RTS low, as the daemon's link does (serial.ts), so opening alone is not
// meant to reset the board; esptool-js then runs its own reset sequence.
//
// No `electron` import.
import { SerialPort } from "serialport";

type Done = (err: Error | null | undefined) => void;

// The subset of serialport's SerialPort used here; SerialPortMock satisfies it too (tests).
export interface SignalPort {
  readonly isOpen: boolean;
  open(cb: Done): void;
  close(cb: Done): void;
  set(o: { dtr: boolean; rts: boolean; brk: boolean }, cb: Done): unknown;
  write(data: Buffer, cb: (err: Error | null | undefined) => void): boolean;
  drain(cb: Done): void;
  on(ev: string, fn: (...a: any[]) => void): unknown;
  removeAllListeners(): unknown;
}

export type SignalPortFactory = (path: string, baudRate: number) => SignalPort;

export const realSignalPort: SignalPortFactory = (path, baudRate) =>
  new SerialPort({ path, baudRate, autoOpen: false, hupcl: false }) as unknown as SignalPort;

export interface WebSerialSignals { dataTerminalReady?: boolean; requestToSend?: boolean; break?: boolean }
export interface WebSerialInfo { usbVendorId: number; usbProductId: number }

export class NodeWebSerialPort {
  // null while closed, as in Web Serial.
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private port: SignalPort | undefined;
  private dtr = false;
  private rts = false;
  private brk = false;
  private readonly path: string;
  private readonly info: WebSerialInfo;
  private readonly factory: SignalPortFactory;

  constructor(path: string, info: WebSerialInfo, factory: SignalPortFactory = realSignalPort) {
    this.path = path;
    this.info = { ...info };
    this.factory = factory;
  }

  getInfo(): WebSerialInfo {
    return { ...this.info };
  }

  async open(o: { baudRate: number }): Promise<void> {
    if (this.port !== undefined) throw new Error("the port is already open");
    const p = this.factory(this.path, o.baudRate);
    await new Promise<void>((resolve, reject) => p.open((e) => (e ? reject(e) : resolve())));
    this.port = p;
    let ctl: ReadableStreamDefaultController<Uint8Array> | undefined;
    const closeReadable = (): void => { try { ctl?.close(); } catch { /* already closed or cancelled */ } };
    this.readable = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => new Promise<void>((resolve, reject) => {
        p.write(Buffer.from(chunk), (e) => {
          if (e) reject(e);
          else p.drain((e2) => (e2 ? reject(e2) : resolve()));
        });
      }),
    });
    p.on("data", (b: Buffer) => { try { ctl?.enqueue(new Uint8Array(b)); } catch { /* cancelled */ } });
    p.on("error", () => { /* followed by close */ });
    // Unplugged, or the board re-enumerated after a reset: the reader sees the end.
    p.on("close", () => {
      closeReadable();
      if (this.port === p) this.forget();
    });
    this.dtr = false;
    this.rts = false;
    this.brk = false;
    await this.sendSignals(p);
  }

  async setSignals(s: WebSerialSignals): Promise<void> {
    const p = this.port;
    if (p === undefined || !p.isOpen) throw new Error("the port is not open");
    if (s.dataTerminalReady !== undefined) this.dtr = s.dataTerminalReady;
    if (s.requestToSend !== undefined) this.rts = s.requestToSend;
    if (s.break !== undefined) this.brk = s.break;
    await this.sendSignals(p);
  }

  // Resolves also when the port is already gone (unplugged): nothing is held afterwards.
  async close(): Promise<void> {
    const p = this.port;
    if (p === undefined) return;
    this.forget();
    if (p.isOpen) await new Promise<void>((resolve) => p.close(() => resolve()));
    p.removeAllListeners();
  }

  private forget(): void {
    this.port = undefined;
    this.readable = null;
    this.writable = null;
  }

  private sendSignals(p: SignalPort): Promise<void> {
    const o = { dtr: this.dtr, rts: this.rts, brk: this.brk };
    return new Promise<void>((resolve, reject) => { p.set(o, (e) => (e ? reject(e) : resolve())); });
  }
}
