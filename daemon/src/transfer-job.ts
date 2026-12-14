// What the core knows about a transfer to the board (contract F1, docs/decisions/0012): the
// events a client gets and one step of a sender. bridge.ts runs one sender at a time and
// keeps the heartbeats in step with it; the senders themselves (the pet and sound packs,
// pro/pet/transfer.ts) belong to the paid part.
export type PetEvent =
  | { pet: "progress"; sent: number; total: number }
  | { pet: "stage"; stage: string }                       // the board's step after `<word> end`
  | { pet: "done"; bytes: number; sendMs: number; finishMs: number }
  | { pet: "error"; reason: string };

export interface Step { send: string[]; events: PetEvent[] }

// One transfer, driven by Bridge: the lines to send come back in each Step.
export interface Sender {
  readonly word: string;              // the first word of its lines and of the board's answers ("@<word> ...")
  readonly finished: boolean;
  detail: string | undefined;         // for the log: the board's refusal word
  start(now: number): Step;
  fail(reason: string): Step;         // ended from outside (port closed, a line not written)
  onTick(now: number): Step;
  onBoardLine(line: string, now: number): Step;
}
