// The one seam between the daemon's core and the optional features (contract F1,
// docs/decisions/0012). main.ts imports "#extras" (daemon/package.json "imports"): without
// the "smolino-pro" condition that is extras-none.ts, the daemon without them. This file
// holds only the shapes both sides use; it has no code of its own.
//
// The three interfaces below are empty here and filled in by a build that has extras
// (TypeScript declaration merging), so DaemonOptions, DaemonState and Daemon name what that
// build adds. Nothing type-checks this repository (Node strips the types); they document.
import type { Bridge, BridgeOptions, Log } from "./bridge.ts";
import type { HelloCheck } from "./hello.ts";
import type { ActiveLink, DaemonOptions } from "./main.ts";
import type { SerialLink } from "./serial.ts";

// Empty in the free edition; the paid entry (pro/entry.ts) fills them in.
export interface DaemonExtraOptions {}
export interface DaemonExtraState {}
export interface DaemonExtraApi {}

// A second line link next to USB, used while USB is not open (USB first).
export interface AltLink {
  readonly isOpen: boolean;
  write(line: string): boolean;
  setWanted(on: boolean): void;
  start(): void;
  // Closes the link; `last` is written first when it is open.
  stop(last?: string): Promise<void>;
}

// What the core hands the extras once it is set up (startDaemon).
export interface ExtrasCore {
  readonly options: DaemonOptions;
  readonly log: Log;
  readonly hello: HelloCheck;
  readonly bridge: Bridge;
  activeLink(): ActiveLink;
  writeActive(line: string): boolean;
  usb(): SerialLink | undefined;
  // The next USB board line that matches `re`, or null after `ms`.
  waitUsbLine(re: RegExp, ms: number): Promise<string | null>;
  changed(): void;        // the state changed: tell the subscribers
  linkChanged(): void;    // a link opened, closed or was released
}

export interface Extras {
  // The Bridge the daemon uses: the core's, or one that also starts transfers.
  makeBridge(o: DaemonOptions, send: (line: string) => boolean, log: Log, options: BridgeOptions): Bridge;
  // Whether startDaemon makes a second link for these options (then `send` is the link in use).
  altLinkWanted(o: DaemonOptions): boolean;
  // Once, after the socket is open and before the links start.
  start(core: ExtrasCore): void;
  // The second link, made once after start(); undefined: none. Its board lines go to
  // `onBoardLine`, its state changes to `onState`. startMs: it waits that long for USB first.
  altLink(handlers: { onBoardLine: (line: string) => void; onState: () => void }): { link: AltLink; startMs: number } | undefined;
  state(now: number): DaemonExtraState;
  // A line from the board over the link in use; true when something shown changed.
  onBoardLine(line: string, now: number): boolean;
  // The board answered hello (after Bridge.setBoardProtocol); the caller then calls changed().
  onHello(): void;
  // The link in use changed: the next board reports its own state.
  onBoardChanged(): void;
  // Every TICK_MS, after Bridge.tick; true when something shown changed.
  tick(now: number): boolean;
  // Methods the Daemon object gets in addition to the core's.
  api(): DaemonExtraApi;
  // Before the links close (stop()).
  stop(): void;
}
