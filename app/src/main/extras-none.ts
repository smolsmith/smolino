// The app without the paid edition's parts (contract F1; see extras.ts): USB only, no pets,
// sounds or Bluetooth, no firmware update (first install and restore only).
import type { AppCore, AppExtras } from "./extras.ts";

export function createAppExtras(_core: AppCore): AppExtras {
  return {
    preload: "index.cjs",
    name: "Smolino - free",
    devFirmwareDir: "firmware",
    updates: false,
    daemonOptions: () => ({}),
    state: () => ({}),
    channels: [],
    handlers: () => ({}),
    tray: () => undefined,
    close: async () => {},
    ready: () => true,
    baseState: () => ({}),
    started: () => {},
  };
}
