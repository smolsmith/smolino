// Shared test helpers: fixture loading and the M3 heartbeat line check.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Snapshot } from "../src/sessions.ts";

export interface Step {
  t: number;
  tick?: boolean;
  argv?: string;
  input?: Record<string, unknown>;
  expect: Snapshot;
}

export const FIXTURES = join(import.meta.dirname, "fixtures");

export function loadFixture(name: string): Step[] {
  return readFileSync(join(FIXTURES, name), "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as Step);
}

// Marker put into every field that must never leave the hook process.
export const SECRET = "SECRET";

// The conditions the board parser applies to a heartbeat without "usage"
// (firmware/src/smolino_apps/heartbeat.h parseHeartbeat, app_config.h kLineCap 1024 and
// kMsgMaxChars 23). Lines with "usage" are checked in usage.test.ts and contract.test.ts.
export function assertHeartbeatLine(line: string): void {
  assert.ok(line.endsWith("\n"), "line ends with \\n");
  assert.ok(Buffer.byteLength(line) <= 1024, "line <= 1024 bytes");
  const o = JSON.parse(line) as Record<string, unknown>;
  assert.deepEqual(Object.keys(o).sort(), ["completed", "msg", "running", "total", "waiting"]);
  for (const k of ["total", "running", "waiting"]) {
    const v = o[k];
    assert.ok(Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 255, `${k} in 0..255`);
  }
  assert.equal(typeof o.completed, "boolean");
  assert.equal(typeof o.msg, "string");
  assert.match(o.msg as string, /^[\x20-\x7e]{0,23}$/);
}
