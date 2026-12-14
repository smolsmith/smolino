// The daemon without the optional features (contract F1, docs/decisions/0012; see
// extras.ts): USB only, no transfers, no sound settings. "#extras" without conditions.
import { Bridge } from "./bridge.ts";
import type { Extras } from "./extras.ts";

export function createExtras(): Extras {
  return {
    makeBridge: (_o, send, log, options) => new Bridge(send, log, options),
    altLinkWanted: () => false,
    start() {},
    altLink: () => undefined,
    state: () => ({}),
    onBoardLine: () => false,
    onHello() {},
    onBoardChanged() {},
    tick: () => false,
    api: () => ({}),
    stop() {},
  };
}
