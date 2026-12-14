// Daemon <-> board contract. The rules below exist on both sides (heartbeat fields and limits,
// usage shape); nothing else stops one side from changing alone.
//
//   * constants: the firmware sources are read as text and compared with the daemon's values
//   * heartbeat: firmware/test/vectors/heartbeat.jsonl holds lines with the board's verdict;
//     the firmware host test parses them, this test checks the daemon writes exactly them
// The pet pack, pet transfer and sound rules are the paid part's (test/pro/contract.test.ts,
// contract F1).
//
// Forbidden result: a value differs between the two sides and this test passes.
// firmware/ is a separate repository: without it the tests are skipped, not passed.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  BAUD_RATE, COUNT_MAX, HEARTBEAT_MAX_BYTES, KEEPALIVE_MS, MSG_MAX_CHARS, USAGE_MIN_MAX,
} from "../src/config.ts";
import { MODEL_MAX_CHARS } from "../src/adapters/claude-code-statusline.ts";
import { encodeHeartbeat, sanitizeMsg, type QuickView } from "../src/heartbeat.ts";
import { TOOL_COUNT_MAX, TOOL_LABEL_MAX_CHARS, TOOL_TOP } from "../src/tool-counter.ts";
import { LINE_PROTOCOL } from "../src/hello.ts";
import { STATES as SESSION_STATES, SessionTracker, type Snapshot } from "../src/sessions.ts";
import { USAGE_AGE_MAX_S, WINDOW_IDS, type UsageView } from "../src/usage.ts";
import { APPS, FIRMWARE, VECTORS, constExpr, constInt, findOnce, read, skip, sources, stringList } from "./firmware-source.ts";

test("contract: heartbeat limits equal the board's", { skip }, () => {
  // The board keeps kLineCap - 1 bytes of a line; the daemon counts the newline too.
  assert.equal(HEARTBEAT_MAX_BYTES, constInt("kLineCap"));
  assert.equal(MSG_MAX_CHARS, constInt("kMsgMaxChars"));
  assert.equal(USAGE_MIN_MAX, constInt("kUsageMinMax"));
  assert.equal(WINDOW_IDS.length, constInt("kUsageWindows"));
  // Contract Q: the "q" limits.
  assert.equal(USAGE_AGE_MAX_S, constInt("kUsageAgeMaxS"));
  assert.equal(MODEL_MAX_CHARS, constInt("kModelMaxChars"));
  assert.equal(TOOL_TOP, constInt("kToolTop"));
  assert.equal(TOOL_LABEL_MAX_CHARS, constInt("kToolLabelMaxChars"));
  assert.equal(TOOL_COUNT_MAX, 65_535, "the board keeps counts as uint16_t (heartbeat.h Quick)");
  // Three keepalives fit in the board's "connected" window, so one lost line does not show
  // "not connected".
  assert.ok(KEEPALIVE_MS * 3 <= constInt("kConnectedMs"));
  assert.equal(BAUD_RATE, constInt("kBaud"));

  assert.deepEqual([...WINDOW_IDS], stringList("kKeys"));

  // The msg of a failed turn starts with the prefix the board shows dizzy for.
  const prefix = /^"(.*)"$/.exec(constExpr("kErrPrefix"))?.[1];
  assert.ok(prefix && prefix.length > 0);
  const t = new SessionTracker();
  t.apply({ agent: "a", session: "s", kind: "fail", error: "rate_limit" }, 0);
  assert.ok(t.snapshot(0).msg.startsWith(prefix));
});

test("contract: the daemon writes the heartbeat lines the board accepts", { skip }, () => {
  const vectors = read(VECTORS, "heartbeat.jsonl").split("\n").filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as Vector);
  assert.ok(vectors.length >= 18, "heartbeat.jsonl is shorter than expected");
  let encoded = 0;
  for (const v of vectors) {
    if (v.encode) {
      assert.equal(v.accept, true, `${v.name}: a line the daemon writes must be accepted`);
      assert.equal(encodeHeartbeat(v.encode.snapshot, v.encode.usage, v.encode.protocol ?? 1, v.encode.q), v.line + "\n", v.name);
      assert.equal(v.expect?.msg, sanitizeMsg(v.encode.snapshot.msg), v.name);
      encoded++;
    }
    if (v.padTo !== undefined) {
      // Longest accepted line: the daemon's limit minus the newline. One more byte is dropped.
      assert.equal(v.padTo, v.accept ? HEARTBEAT_MAX_BYTES - 1 : HEARTBEAT_MAX_BYTES, v.name);
    }
    if (v.usageLimits) {
      for (const id of WINDOW_IDS) assert.deepEqual(v.expect?.usage?.[id], { pct: 100, min: USAGE_MIN_MAX }, v.name);
    }
    if (v.expect) {
      for (const k of ["total", "running", "waiting"] as const) assert.ok(v.expect[k] <= COUNT_MAX, v.name);
      assert.ok(v.expect.msg.length <= MSG_MAX_CHARS, v.name);
    }
  }
  assert.ok(encoded >= 10, "too few vectors are checked against encodeHeartbeat");
  assert.equal(vectors.filter((v) => v.padTo !== undefined).length, 2);
  assert.ok(vectors.some((v) => v.err && v.encode), "no error-message vector");
  // Line protocol 2: every state the tracker can name has a line the board reads back as
  // that state, and a protocol 1 line never carries the new keys.
  // One protocol 2 vector per scene (the q vectors of contract Q are not part of that set).
  const states = vectors.filter((v) => v.encode?.protocol === 2 && v.encode.q === undefined).map((v) => v.expect?.state);
  assert.deepEqual([...states].sort(), [...SESSION_STATES].sort());
  // Contract Q: lines with "q" that the daemon writes, and ones only the board sees (dropped q).
  assert.ok(vectors.filter((v) => v.encode?.q !== undefined).length >= 3, "too few q vectors are checked against encodeHeartbeat");
  assert.ok(vectors.filter((v) => v.name.startsWith("bad q dropped")).length >= 7, "too few dropped-q vectors");
  for (const v of vectors) {
    if (v.encode && (v.encode.protocol ?? 1) < 2) assert.ok(!/"st"|"sub"/.test(v.line), v.name);
  }
});

// Pack version 2 (contract H step 5): a second pair of files, with the extra states.
