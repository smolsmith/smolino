// The protocol question (P4 step 9), PC side.
// Pass: the four outcomes (same, board older, app older, no answer) each come out; the
// board's answer line is the one firmware/test/test_app_logic checks ("@hello 2 u1 pet=1 pack=2 snd=1 sfx=1 use=1 ble=2 elf=a41998d11c44a8e5", " ble=" since contract BL1).
// Forbidden: "ok" without an answer or for another number; a malformed line taken as an
// answer; a state kept after the port closed; heartbeats held back while waiting.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { SerialPortMock } from "serialport";
import { HELLO_TIMEOUT_MS, HelloCheck, LINE_PROTOCOL, parseHello } from "../src/hello.ts";
import { startDaemon } from "../src/main.ts";
import type { PortLike } from "../src/serial.ts";

const FROM_BOARD = "@hello 2 u1 pet=1 pack=2 snd=1 sfx=1 use=1 ble=2 elf=a41998d11c44a8e5";   // the same string as in the firmware's host test

test("H1 the board's line: three values, extra fields allowed, anything else refused", () => {
  assert.deepEqual(parseHello(FROM_BOARD), { protocol: 2, firmware: "u1", petProtocol: 1, packVersion: 2, sound: 1, sfx: 1, use: 1, elf: "a41998d11c44a8e5", ble: 2 });
  assert.equal(parseHello("@hello 2 s3 pet=1 pack=2 snd=1")!.sfx, 0, "firmware f96a754: no sound packs");
  // Contract Q: "use=" (the usage screen). Firmware 3b7288f has none -> 0.
  assert.equal(parseHello("@hello 2 sf1 pet=1 pack=2 snd=1 sfx=1")!.use, 0, "firmware 3b7288f: no usage screen");
  assert.equal(parseHello("@hello 2 q1 pet=1 pack=2 snd=1 sfx=1 use=1")!.use, 1);
  assert.equal(parseHello("@hello 2 q1 pet=1 use=x")!.use, 0);
  assert.equal(parseHello("@hello 2 q1 pet=1 reuse=4")!.use, 0, "another key that ends in use");
  assert.equal(parseHello("@hello 2 sf1 pet=1 sfx=x")!.sfx, 0);
  assert.equal(parseHello("@hello 2 h1 pet=1 pack=2")!.sound, 0, "firmware 3a5c7fe: no sound settings");
  assert.equal(parseHello("@hello 2 s3 pet=1 snd=x")!.sound, 0);
  // Contract H step 5: "pack" is the one extra field that is read; without it, or in
  // another shape, the board opens version 1 packs only.
  assert.equal(parseHello("@hello 1 p4 pet=1")!.packVersion, 1, "firmware f6a77a0");
  assert.equal(parseHello("@hello 2 h1 pet=1 ota=yes pack=3 build=a1")!.packVersion, 3);
  assert.equal(parseHello("@hello 2 h1 pet=1 pack=x")!.packVersion, 1);
  assert.equal(parseHello("@hello 2 h1 pet=1 pack=0")!.packVersion, 1);
  assert.equal(parseHello("@hello 2 h1 pet=1 backpack=9")!.packVersion, 1, "another key that ends in pack");
  assert.deepEqual(parseHello("@hello 12 fw-2.1 pet=3 ota=yes build=a1b2"), { protocol: 12, firmware: "fw-2.1", petProtocol: 3, packVersion: 1, sound: 0, sfx: 0, use: 0, elf: null, ble: 0 });
  for (const bad of [
    "@hello", "@hello 1", "@hello 1 p4", "@hello 1 p4 pet=", "@hello x p4 pet=1", "@hello 1 P4 pet=1", "@hello 1 p4 pet=1 ",
    "@hello  1 p4 pet=1", "@hello 1 p4 pet=1\r", " @hello 1 p4 pet=1", "@hello 1234567 p4 pet=1", "@hello 1 " + "a".repeat(17) + " pet=1",
    "@hello -1 p4 pet=1", "@hello 1 p4 pet=1 BAD", "@hello 1 p4 pet=1 a=b c", "hello 1", "[m3] unknown command (len=7), h for help",
  ]) assert.equal(parseHello(bad), null, JSON.stringify(bad));
});

// Contract BL1: "ble=" is 0, 1 or 2; absent (firmware before BL1) or another value: 0.
test("H1c ble: Bluetooth on the board", () => {
  for (const [v, want] of [["0", 0], ["1", 1], ["2", 2], ["3", 0], ["x", 0], ["22", 0]] as const) {
    assert.equal(parseHello(`@hello 2 u1 pet=1 use=1 ble=${v} elf=0123456789abcdef`)!.ble, want, v);
  }
  assert.equal(parseHello("@hello 2 u1 pet=1 use=1")!.ble, 0, "firmware before BL1");
  assert.equal(parseHello("@hello 2 u1 pet=1 noble=2")!.ble, 0, "another key that ends in ble");
});

// Contract U1: "elf=" is read only as exactly 16 of [0-9a-f]. Forbidden: the answer of
// firmware from before U1 read differently from before; an elf of another shape kept.
test("H1b elf: the build id, null when absent or of another shape", () => {
  assert.deepEqual(parseHello("@hello 2 q1 pet=1 pack=2 snd=1 sfx=1 use=1"),
    { protocol: 2, firmware: "q1", petProtocol: 1, packVersion: 2, sound: 1, sfx: 1, use: 1, elf: null, ble: 0 }, "firmware 3b0f429 (before U1)");
  assert.equal(parseHello("@hello 2 u1 pet=1 elf=0123456789abcdef")!.elf, "0123456789abcdef");
  assert.equal(parseHello("@hello 2 u1 pet=1 elf=0123456789abcdef use=1")!.use, 1, "elf need not be last");
  for (const v of ["0123456789abcde", "0123456789abcdeg", "0123456789abcd.f", "0123456789abcd-f", "x"]) {
    const h = parseHello(`@hello 2 u1 pet=1 use=1 elf=${v}`);
    assert.ok(h !== null, v);
    assert.equal(h.elf, null, v);
    assert.equal(h.use, 1, `${v}: the other fields are still read`);
  }
  assert.equal(parseHello("@hello 2 u1 pet=1 self=0123456789abcdef")!.elf, null, "another key that ends in elf");
  // Upper case is not [a-z0-9] and 17 characters are over the value limit: the whole line is
  // refused, as before U1 (the firmware writes exactly 16 in lower case).
  assert.equal(parseHello("@hello 2 u1 pet=1 elf=0123456789ABCDEF"), null);
  assert.equal(parseHello("@hello 2 u1 pet=1 elf=0123456789abcdef0"), null);
});

test("H2 the four outcomes, and nothing kept after the port closes", () => {
  const h = new HelloCheck();
  assert.equal(h.state.status, "unknown");
  assert.equal(h.onBoardLine(FROM_BOARD), false, "an answer nobody asked for (port not open) is not taken");
  assert.equal(h.onOpen(1_000), `hello ${LINE_PROTOCOL}\n`);
  assert.equal(h.state.status, "asking");
  assert.equal(h.onBoardLine("[m3] unknown command (len=7), h for help"), false);
  assert.equal(h.onBoardLine("@hello 1 P4 pet=1"), false, "malformed: still asking");
  assert.equal(h.onTick(1_000 + HELLO_TIMEOUT_MS - 1), false);
  assert.equal(h.onBoardLine(FROM_BOARD), true);
  assert.deepEqual(h.state, { status: "ok", protocol: 2, firmware: "u1", petProtocol: 1, packVersion: 2, sound: 1, sfx: 1, use: 1, elf: "a41998d11c44a8e5", ble: 2 });
  assert.equal(h.onTick(99_999), false, "an answer is not timed out later");

  assert.equal(h.onClosed(), true);
  assert.deepEqual(h.state, { status: "unknown", protocol: null, firmware: null, petProtocol: null, packVersion: null, sound: null, sfx: null, use: null, elf: null, ble: null });
  assert.equal(h.onClosed(), false);

  h.onOpen(0);
  assert.equal(h.onBoardLine(`@hello ${LINE_PROTOCOL + 1} next pet=1`), true);
  assert.deepEqual([h.state.status, h.state.protocol, h.state.firmware], ["app-older", LINE_PROTOCOL + 1, "next"]);
  h.onOpen(0);
  assert.equal(h.onBoardLine(`@hello ${LINE_PROTOCOL - 1} old pet=1`), true);
  assert.equal(h.state.status, "board-older");

  h.onOpen(5_000);                                   // firmware from before this step
  assert.equal(h.onTick(5_000 + HELLO_TIMEOUT_MS), true);
  assert.deepEqual(h.state, { status: "no-answer", protocol: null, firmware: null, petProtocol: null, packVersion: null, sound: null, sfx: null, use: null, elf: null, ble: null });
  assert.equal(h.onBoardLine(FROM_BOARD), true, "a late answer is still taken");
  assert.equal(h.state.status, "ok");
});

test("H3 in the daemon: asked when the port opens, state follows the answer, heartbeats not held", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smolino-hello-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  SerialPortMock.binding.reset();
  SerialPortMock.binding.createPort("/dev/fake-h3", { echo: false, record: true });
  const ports: SerialPortMock[] = [];
  const factory = (path: string): PortLike => {
    const p = new SerialPortMock({ path, baudRate: 115200, autoOpen: false });
    ports.push(p);
    return p as unknown as PortLike;
  };
  const d = await startDaemon({ socket: join(dir, "h3.sock"), port: "/dev/fake-h3", factory, retryMs: 10, log: () => {}, usageFile: null });
  const seen: string[] = [];
  d.subscribe((s) => seen.push(s.hello.status));
  try {
    await new Promise((r) => setTimeout(r, 60));
    const sent = ((ports[0] as any).port.recording as Buffer).toString("utf8").split(/(?<=\n)/);
    assert.equal(sent[0], "hello 2\n");
    assert.ok(sent[1]!.startsWith("{"), "the heartbeat follows at once, without waiting for the answer");
    assert.equal(d.state().hello.status, "asking");
    (ports[0] as any).port.emitData(Buffer.from(FROM_BOARD + "\r\n"));
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(d.state().hello, { status: "ok", protocol: 2, firmware: "u1", petProtocol: 1, packVersion: 2, sound: 1, sfx: 1, use: 1, elf: "a41998d11c44a8e5", ble: 2 });
    assert.ok(seen.includes("ok"), "subscribers were told");
    // Contract H step 3: nothing of protocol 2 before the board said 2, the state again after.
    const all = ((ports[0] as any).port.recording as Buffer).toString("utf8").split(/(?<=\n)/);
    assert.ok(!sent[1]!.includes('"st"'), "before the answer: the protocol 1 line");
    // (the sound settings line "snd mute=0" goes out with it: contract S3, sound.test.ts)
    const afterAnswer = all.slice(sent.length).filter((l) => l.startsWith("{"));
    assert.equal(afterAnswer.length, 1, "one heartbeat in the new shape right after the answer");
    assert.deepEqual([JSON.parse(afterAnswer[0]!).st, JSON.parse(afterAnswer[0]!).sub], ["sleep", 0]);
    await d.releaseBoard();
    assert.equal(d.state().hello.status, "unknown", "nothing is claimed about a board that is not connected");
  } finally { await d.stop(); }
});

// ---------------------------------------------------------------- contract H step 3
import { Bridge } from "../src/bridge.ts";
import { filterHookInput } from "../src/adapters/claude-code.ts";
import { assertHeartbeatLine } from "./fixtures.ts";

test("H3 bridge: st and sub only for a board on protocol 2 or more", () => {
  const sent: string[] = [];
  const b = new Bridge((l) => { sent.push(l); return true; }, () => {});
  const hook = (name: string, extra: object = {}) =>
    b.onLine(JSON.stringify(filterHookInput({ session_id: "s", hook_event_name: name, ...extra })), 0);
  hook("UserPromptSubmit");
  assertHeartbeatLine(sent.at(-1)!);                 // exactly the five protocol 1 keys

  b.setBoardProtocol(1, 0);
  assert.equal(sent.length, 1, "no change, nothing sent");
  b.setBoardProtocol(2, 0);
  assert.equal(sent.length, 2, "the state again, in the new shape");
  assert.deepEqual(Object.keys(JSON.parse(sent[1]!)), ["total", "running", "waiting", "completed", "msg", "st", "sub"]);
  assert.equal(JSON.parse(sent[1]!).st, "thinking");
  hook("SubagentStart", { agent_id: "a1", agent_type: "Explore" });
  assert.deepEqual([JSON.parse(sent.at(-1)!).st, JSON.parse(sent.at(-1)!).sub], ["subagent", 1]);

  b.setBoardProtocol(3, 0);                          // a later board: still our fields
  assert.ok(sent.at(-1)!.includes('"st"'));
  for (const none of [null, 0, -1, 1.5, Number.NaN]) {
    b.setBoardProtocol(2, 0);
    b.setBoardProtocol(none, 0);                     // port closed / no usable answer
    assertHeartbeatLine(sent.at(-1)!);
  }
});

test("H3 an older board (protocol 1) is board-older and keeps getting protocol 1 lines", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smolino-hello-old-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  SerialPortMock.binding.reset();
  SerialPortMock.binding.createPort("/dev/fake-old", { echo: false, record: true });
  const ports: SerialPortMock[] = [];
  const factory = (path: string): PortLike => {
    const p = new SerialPortMock({ path, baudRate: 115200, autoOpen: false });
    ports.push(p);
    return p as unknown as PortLike;
  };
  const d = await startDaemon({ socket: join(dir, "old.sock"), port: "/dev/fake-old", factory, retryMs: 10, log: () => {}, usageFile: null });
  try {
    await new Promise((r) => setTimeout(r, 60));
    (ports[0] as any).port.emitData(Buffer.from("@hello 1 p4 pet=1\r\n"));   // firmware f6a77a0
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(d.state().hello, { status: "board-older", protocol: 1, firmware: "p4", petProtocol: 1, packVersion: 1, sound: 0, sfx: 0, use: 0, elf: null, ble: 0 });
    const lines = ((ports[0] as any).port.recording as Buffer).toString("utf8").split(/(?<=\n)/).filter((l) => l.startsWith("{"));
    assert.ok(lines.length >= 1);
    lines.forEach(assertHeartbeatLine);
  } finally { await d.stop(); }
});
