// smolino daemon constants. Values approved in the M4 contract (2026-11-09) unless noted.
// Board constants are named, not given by line number; test/contract.test.ts compares the
// values with the firmware headers.
import { homedir } from "node:os";
import { join } from "node:path";
import { platform } from "./platform.ts";

// Session tracking (M4 decision 3).
export const COMPLETED_HOLD_MS = 10_000;          // "completed" stays true this long after Stop
export const SESSION_EXPIRE_MS = 30 * 60_000;     // drop a session with no event for 30 min
export const TICK_MS = 1_000;                     // re-evaluate expiry / completed hold
// Contract H (2026-11-16): how long the short states stay.
export const ERROR_HOLD_MS = 2_000;               // "error" after an API error (the board's dizzy one-shot is 2 s too)
export const NOTIFY_HOLD_MS = 5_000;              // "notify" after a notice, unless the session moves on first
export const TOOL_FAIL_SHOW_MS = 3_000;           // "tool failed" in msg after a failed tool, state unchanged

// Heartbeat (firmware/REFERENCE.md "keepalive every 10 seconds";
// board kConnectedMs 30 s, firmware/src/smolino_apps/app_config.h).
export const KEEPALIVE_MS = 10_000;
export const MSG_MAX_CHARS = 23;                  // app_config.h kMsgMaxChars
export const HEARTBEAT_MAX_BYTES = 1024;          // app_config.h kLineCap (longer lines dropped whole)
export const COUNT_MAX = 255;                     // heartbeat.h Snapshot: counts are uint8_t

// Serial (M4 decision 4).
export const BAUD_RATE = 115_200;                 // firmware hal_serial.h kBaud
export const RECONNECT_MS = 5_000;

// Hook -> daemon socket (M4 decision 5).
export const SOCKET_LINE_MAX_BYTES = 4_096;       // one event line; longer is dropped
export const SOCKET_IDLE_MS = 1_000;              // a client that sends nothing is closed
export const HOOK_DEADLINE_MS = 300;              // hook process exits by itself after this
export const HOOK_STDIN_MAX_BYTES = 16 * 1024 * 1024; // larger hook input is ignored (event lost)

// Statusline -> daemon (M5 contract, 2026-11-10).
export const STATUSLINE_DEADLINE_MS = 300;        // statusline process exits by itself after this
export const STATUSLINE_STDIN_MAX_BYTES = 1 << 20; // larger statusline input is ignored
export const USAGE_MIN_MAX = 20_160;              // minutes until reset, capped at 14 days
                                                  // (board app_config.h kUsageMinMax, same value)
// Contract Q: usage.json is written again for the same numbers once their arrival time is
// this much newer than the one in the file (main.ts keepUsage).
export const USAGE_AT_SAVE_MS = 60_000;

// Pet transfer daemon -> board (pet change contract P3, 2026-11-12; firmware pet_xfer.h).
export const PET_PROTOCOL = 1;                    // pet_xfer.h kProtocol
export const PET_CHUNK_BYTES = 512;               // app_config.h kPetChunkBytes
export const PET_ACK_TIMEOUT_MS = 3_000;          // begin / data: the board answers at once
// After `pet end` the board checks the pack and writes flash. It sends "@pet busy" at each
// step and every kPetBusyEveryMs; each one restarts this wait. Board check B2 (a pet of
// 381,675 bytes, two runs): stored in 4.8 s and 4.7 s (firmware commit 8af9b5b message).
export const PET_FINISH_TIMEOUT_MS = 30_000;      // no line at all from the board for this long
export const PET_FINISH_MAX_MS = 120_000;         // whatever the board says, give up after this

// Fixed path under $HOME, not $TMPDIR: the hook runs in Claude Code's environment and the
// daemon in the user's terminal, and their TMPDIR may differ. Override with SMOLINO_SOCKET.
// The form of the path is the platform's (platform.ts ipcPath, contract U4).
// The folder of the user's smolino files (usage, settings, and what the optional features
// keep): SMOLINO_HOME, else ~/.smolino. Moved here from pet/store.ts in contract F1.
export function smolinoHome(): string {
  const env = process.env.SMOLINO_HOME;
  return env && env.length > 0 ? env : join(homedir(), ".smolino");
}

export function socketPath(): string {
  const env = process.env.SMOLINO_SOCKET;
  return env && env.length > 0 ? env : platform.ipcPath(join(homedir(), ".smolino"));
}
