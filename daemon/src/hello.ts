// The protocol question (P4 step 9): after the serial port opens the daemon sends
// `hello <LINE_PROTOCOL>` and the board answers
//   @hello <protocol> <firmware tag> pet=<pet transfer protocol> [pack=<pet pack version>] [snd=<n>] [sfx=<n>] [use=<n>] [ble=<0|1|2>] [elf=<16 hex>]
// (firmware/src/smolino_apps/heartbeat.h formatHello, app_config.h kLineProtocol). Firmware
// from before this step prints "[m3] unknown command ..." and no "@hello" line; that is
// "no-answer" here and nothing else changes: heartbeats are sent as before and a pet
// transfer still makes its own check (`pet begin 1`, pet/transfer.ts).
//
// No I/O: the caller passes the board's lines and the time in and sends the returned line.

// What this daemon speaks. Must equal the board's kLineProtocol to be "ok".
//   2 (contract H): heartbeat "st" and "sub", sent only to a board that answers 2 or more.
// A board on 1 is "board-older" and keeps getting the protocol 1 lines.
export const LINE_PROTOCOL = 2;
export const HELLO_TIMEOUT_MS = 2_000;

// unknown: the port is not open. asking: asked, no answer yet. ok: same protocol.
// board-older / app-older: the board's number is lower / higher than LINE_PROTOCOL.
// no-answer: nothing usable came within HELLO_TIMEOUT_MS (older firmware, or not ours).
export type HelloStatus = "unknown" | "asking" | "ok" | "board-older" | "app-older" | "no-answer";
export interface BoardHello {
  status: HelloStatus;
  protocol: number | null;      // the board's line protocol, when it answered
  firmware: string | null;      // the board's own name for its build
  petProtocol: number | null;
  // The newest pet pack version the board opens (contract H step 5). An answer without
  // "pack=" comes from firmware that knows version 1 only.
  packVersion: number | null;
  // 1 or more: the board takes the `snd` settings line (contract S3, sound.ts). An answer
  // without "snd=" comes from firmware that has no sound settings (0).
  sound: number | null;
  // 1 or more: the board takes the user's sound pack (contract SF). Absent: 0.
  sfx: number | null;
  // 1 or more: the board has the usage screen and reads the heartbeat "q" (contract Q). Absent: 0.
  use: number | null;
  // Contract U1: the first 16 hex digits of the running build's ELF sha256 (heartbeat.h
  // formatHello "elf="). Absent or of another shape (firmware from before U1): null.
  elf: string | null;
  // Contract BL1: Bluetooth on the board, 0 none, 1 off (or on after the next restart), 2 on.
  // Absent (firmware from before BL1): 0.
  ble: number | null;
}

const NOTHING: BoardHello = { status: "unknown", protocol: null, firmware: null, petProtocol: null, packVersion: null, sound: null, sfx: null, use: null, elf: null, ble: null };

export interface HelloValues { protocol: number; firmware: string; petProtocol: number; packVersion: number; sound: number; sfx: number; use: number; elf: string | null; ble: number }

// One "@hello ..." line -> its values, or null when it is not exactly that shape.
// Further " key=value" fields a later firmware may add are allowed; of those only "pack",
// "snd", "sfx" and "use" (1..6 digits), "ble" (one of 0, 1, 2) and "elf" (exactly 16 of
// [0-9a-f]) are read; one of another shape counts as not given (pack 1, elf null, the others 0).
export function parseHello(line: string): HelloValues | null {
  const m = /^@hello (\d{1,6}) ([a-z0-9.-]{1,16}) pet=(\d{1,6})((?: [a-z]{1,12}=[a-z0-9.-]{1,16}){0,8})$/.exec(line);
  if (m === null) return null;
  const pack = /(?:^| )pack=(\d{1,6})(?= |$)/.exec(m[4]!.trim());
  const packVersion = pack === null ? 1 : Math.max(1, Number(pack[1]));
  const snd = /(?:^| )snd=(\d{1,6})(?= |$)/.exec(m[4]!.trim());
  const sfx = /(?:^| )sfx=(\d{1,6})(?= |$)/.exec(m[4]!.trim());
  const use = /(?:^| )use=(\d{1,6})(?= |$)/.exec(m[4]!.trim());
  const elf = /(?:^| )elf=([0-9a-f]{16})(?= |$)/.exec(m[4]!.trim());
  const ble = /(?:^| )ble=([012])(?= |$)/.exec(m[4]!.trim());
  return { protocol: Number(m[1]), firmware: m[2]!, petProtocol: Number(m[3]), packVersion, sound: snd === null ? 0 : Number(snd[1]),
           sfx: sfx === null ? 0 : Number(sfx[1]), use: use === null ? 0 : Number(use[1]), elf: elf === null ? null : elf[1]!,
           ble: ble === null ? 0 : Number(ble[1]) };
}

export class HelloCheck {
  private current: BoardHello = NOTHING;
  private deadline = 0;

  get state(): BoardHello {
    return this.current;
  }

  // The port just opened. Returns the line to send first.
  onOpen(now: number): string {
    this.current = { ...NOTHING, status: "asking" };
    this.deadline = now + HELLO_TIMEOUT_MS;
    return `hello ${LINE_PROTOCOL}\n`;
  }

  // The port closed or was released. Each method returns true when `state` changed.
  onClosed(): boolean {
    if (this.current.status === "unknown") return false;
    this.current = NOTHING;
    return true;
  }

  onBoardLine(line: string): boolean {
    if (this.current.status === "unknown" || !line.startsWith("@hello ")) return false;
    const h = parseHello(line);
    if (h === null) return false;      // not usable: the timeout decides
    const status = h.protocol === LINE_PROTOCOL ? "ok" : h.protocol < LINE_PROTOCOL ? "board-older" : "app-older";
    this.current = { status, protocol: h.protocol, firmware: h.firmware, petProtocol: h.petProtocol, packVersion: h.packVersion, sound: h.sound, sfx: h.sfx, use: h.use, elf: h.elf, ble: h.ble };
    return true;
  }

  onTick(now: number): boolean {
    if (this.current.status !== "asking" || now < this.deadline) return false;
    this.current = { ...NOTHING, status: "no-answer" };
    return true;
  }
}
