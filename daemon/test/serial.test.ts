// T4 (fake serial device, SerialPortMock from serialport 13.0.0):
// Pass: DTR/RTS set low before the first heartbeat; every byte written is a valid M3 heartbeat
// line; missing port retried and logged once; reopen resends state; shutdown sends total=0.
// Forbidden: a write before DTR/RTS are set; any line the M3 parser would reject; SECRET markers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SerialPortMock } from "serialport";
import { filterHookInput } from "../src/adapters/claude-code.ts";
import { Bridge } from "../src/bridge.ts";
import { SerialLink, type PortLike } from "../src/serial.ts";
import { SECRET, assertHeartbeatLine, loadFixture } from "./fixtures.ts";

const MockBinding = SerialPortMock.binding;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Spy { port: SerialPortMock; calls: string[] }

function spyFactory(spies: Spy[]) {
  return (path: string): PortLike => {
    const port = new SerialPortMock({ path, baudRate: 115200, autoOpen: false });
    const spy: Spy = { port, calls: [] };
    const set = port.set.bind(port);
    const write = port.write.bind(port);
    (port as any).set = (o: any, cb: any) => { spy.calls.push(`set dtr=${o.dtr} rts=${o.rts}`); return set(o, cb); };
    (port as any).write = (d: any) => { spy.calls.push("write"); return write(d); };
    spies.push(spy);
    return port as unknown as PortLike;
  };
}

function recorded(s: Spy): string {
  return ((s.port as any).port?.recording as Buffer | undefined)?.toString("utf8") ?? "";
}

test("T4 fixture replay over fake serial: DTR/RTS first, all lines valid, shutdown total=0", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake0", { echo: false, record: true });
  const spies: Spy[] = [];
  let opened = 0;
  const board: string[] = [];
  let bridge!: Bridge;
  const link = new SerialLink({
    path: "/dev/fake0",
    factory: spyFactory(spies),
    log: () => {},
    onOpen: () => { opened++; bridge.resend(0); },
    onBoardLine: (l) => board.push(l),
  });
  bridge = new Bridge((l) => link.write(l), () => {});
  link.start();
  await wait(50);
  assert.equal(opened, 1);
  assert.equal(spies[0].calls[0], "set dtr=false rts=false", "DTR/RTS low before any write");

  for (const step of loadFixture("two-sessions.jsonl")) {
    if (step.tick) bridge.tick(step.t);
    else {
      const w = filterHookInput(step.input, step.argv);
      if (w) bridge.onLine(JSON.stringify(w), step.t);
    }
  }
  (spies[0].port as any).port.emitData(Buffer.from("[m3] heartbeat rejected (len=3)\r\n[state] tot"));
  await wait(20);
  assert.deepEqual(board, ["[m3] heartbeat rejected (len=3)"], "board lines split, partial kept");

  await link.stop('{"total":0,"running":0,"waiting":0,"completed":false,"msg":""}\n');
  const out = recorded(spies[0]);
  assert.ok(!out.includes(SECRET));
  const lines = out.split(/(?<=\n)/);
  assert.ok(lines.length > 10);
  lines.forEach(assertHeartbeatLine);
  assert.deepEqual(JSON.parse(lines[lines.length - 1]), { total: 0, running: 0, waiting: 0, completed: false, msg: "" });
});

test("T4 no board: retried, same error logged once; plugging in opens and resends", async () => {
  MockBinding.reset();
  const spies: Spy[] = [];
  const logs: string[] = [];
  let opened = 0;
  const link = new SerialLink({
    path: "/dev/fake1",
    factory: spyFactory(spies),
    log: (m) => logs.push(m),
    onOpen: () => opened++,
    retryMs: 20,
  });
  link.start();
  await wait(150);
  assert.ok(spies.length >= 3, `retried ${spies.length} times`);
  assert.equal(logs.filter((m) => m.startsWith("serial: ") && m.includes("retry")).length, 1, "logged once");
  assert.equal(link.write("x\n"), false, "write while closed is dropped");

  MockBinding.createPort("/dev/fake1", { echo: false, record: true });
  await wait(80);
  assert.equal(opened, 1);
  assert.ok(link.isOpen);
  await link.stop();
});

test("T4 board output: long lines are cut, an endless line is discarded, bytes are not interpreted", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake2", { echo: false, record: true });
  const spies: Spy[] = [];
  const board: string[] = [];
  const link = new SerialLink({ path: "/dev/fake2", factory: spyFactory(spies), log: () => {}, onBoardLine: (l) => board.push(l) });
  link.start();
  await wait(50);
  const emit = (d: string | Buffer): void => (spies[0]!.port as any).port.emitData(Buffer.from(d));
  emit("a\r\nb\n\nc");                              // CRLF, LF, empty line, partial
  emit("d\n");
  emit("x".repeat(600) + "\n");                       // one chunk, line over the limit: cut to 512
  await wait(10);                                     // the mock joins writes made in one turn
  emit("y".repeat(513));                              // no line end and over the limit: discarded
  await wait(10);
  emit("tail\n");
  emit(Buffer.from([0xff, 0x00, 0x41, 0x0a]));        // latin1, never decoded as UTF-8
  await wait(20);
  assert.deepEqual(board, ["a", "b", "", "cd", "x".repeat(512), "tail", "\u00ff\u0000A"]);
  await link.stop();
});

test("T4 without --echo board output is read and dropped", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake3", { echo: false, record: true });
  const spies: Spy[] = [];
  const link = new SerialLink({ path: "/dev/fake3", factory: spyFactory(spies), log: () => {} });
  link.start();
  await wait(50);
  (spies[0]!.port as any).port.emitData(Buffer.from("z".repeat(100_000)));
  await wait(20);
  assert.equal((link as unknown as { rx: string }).rx, "", "nothing is buffered");
  assert.equal(link.write("x\n"), true);
  await wait(20);                                     // let the write finish: stop() without a final line does not drain
  await link.stop();
  assert.equal(link.write("x\n"), false, "closed after stop");
});

// P4 contract step 1: release() / attach().
// Pass: after release() the port is closed (another opener gets it) and nothing reopens it;
// attach() opens it again and the state is resent.
// Forbidden: an open attempt while released; a port left open by a release() that came
// during open(); "unplugged" logged for a release.
function openElsewhere(path: string): Promise<string> {
  return new Promise((resolve) => {
    const other = new SerialPortMock({ path, baudRate: 115200, autoOpen: false });
    other.open((err) => {
      if (err) return resolve(`refused: ${err.message}`);
      other.close(() => resolve("opened"));
    });
  });
}

test("R1 release closes the port and stops reopening; attach opens it again", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake4", { echo: false, record: true });
  const spies: Spy[] = [];
  const logs: string[] = [];
  const states: string[] = [];
  let opened = 0;
  const link = new SerialLink({
    path: "/dev/fake4", factory: spyFactory(spies), log: (m) => logs.push(m), retryMs: 10,
    onOpen: () => opened++, onState: (s) => states.push(s),
  });
  link.start();
  await wait(50);
  assert.match(await openElsewhere("/dev/fake4"), /^refused/, "held while the link is open");

  await link.release();
  assert.equal(link.state, "released");
  assert.equal(link.write("x\n"), false, "write while released is dropped");
  assert.equal(await openElsewhere("/dev/fake4"), "opened", "free for another program");
  await wait(100);                                   // ten retry periods
  assert.equal(spies.length, 1, "no open attempt while released");
  assert.equal(logs.filter((m) => m.includes("unplugged")).length, 0);
  await link.release();                              // twice is the same as once

  link.attach();
  await wait(50);
  assert.equal(opened, 2, "onOpen again: the caller resends the state");
  assert.equal(spies[1]!.calls[0], "set dtr=false rts=false");
  assert.deepEqual(states, ["open", "released", "closed", "open"]);
  await link.stop();
});

test("R2 release with no board stops the retries; attach resumes them", async () => {
  MockBinding.reset();
  const spies: Spy[] = [];
  const link = new SerialLink({ path: "/dev/fake5", factory: spyFactory(spies), log: () => {}, retryMs: 10 });
  link.start();
  await wait(60);
  await link.release();
  const tries = spies.length;
  assert.ok(tries >= 2);
  await wait(100);
  assert.equal(spies.length, tries, "no attempt while released");
  link.attach();
  await wait(60);
  assert.ok(spies.length > tries, "retrying again");
  await link.stop();
});

test("R3 release during open(): the port just opened is closed, onOpen is not called", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake6", { echo: false, record: true });
  const spies: Spy[] = [];
  let opened = 0;
  let released: Promise<void> | undefined;
  let releaseDone = false;
  let openAfterRelease = false;
  const inner = spyFactory(spies);
  const link: SerialLink = new SerialLink({
    path: "/dev/fake6", log: () => {}, onOpen: () => opened++,
    // The port object exists and open() is about to be called; it has not called back.
    factory: (path) => {
      const p = inner(path);
      released = link.release().then(() => { releaseDone = true; });
      spies[0]!.port.on("open", () => { if (releaseDone) openAfterRelease = true; });
      return p;
    },
  });
  link.start();
  await wait(50);
  await released;
  assert.equal(openAfterRelease, false, "release() resolved only after that open() was over");
  assert.equal(spies.length, 1);
  assert.equal(opened, 0);
  assert.equal(link.isOpen, false);
  assert.equal(spies[0]!.port.isOpen, false);
  assert.equal(await openElsewhere("/dev/fake6"), "opened");
  await link.stop();
});

test("R3b release before the port is looked up: nothing is opened", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake6b", { echo: false, record: true });
  const spies: Spy[] = [];
  const link = new SerialLink({ path: async () => "/dev/fake6b", factory: spyFactory(spies), log: () => {} });
  link.start();
  await link.release();
  await wait(30);
  assert.equal(spies.length, 0);
  await link.stop();
});

test("R4 release between open() and the DTR/RTS step: that port is closed too", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake7", { echo: false, record: true });
  let opened = 0;
  let released: Promise<void> | undefined;
  let port: SerialPortMock | undefined;
  const link: SerialLink = new SerialLink({
    path: "/dev/fake7", log: () => {}, onOpen: () => opened++,
    factory: (path) => {
      const p = new SerialPortMock({ path, baudRate: 115200, autoOpen: false });
      const set = p.set.bind(p);
      // The port is open here and set() has not called back yet.
      (p as any).set = (o: any, cb: any) => { released = link.release(); return set(o, cb); };
      port = p;
      return p as unknown as PortLike;
    },
  });
  link.start();
  await wait(50);
  await released;
  assert.equal(opened, 0);
  assert.equal(port!.isOpen, false);
  assert.equal(await openElsewhere("/dev/fake7"), "opened");
  await link.stop();
});

test("R5 pickBoardPort: only the board's USB ids, as the cu. device", async () => {
  const { pickBoardPort } = await import("../src/serial.ts");
  assert.equal(pickBoardPort([
    { path: "/dev/tty.Bluetooth-Incoming-Port" },
    { path: "/dev/tty.usbserial-1", vendorId: "10c4", productId: "ea60" },
    { path: "/dev/tty.usbmodem21101", vendorId: "303A", productId: "1001" },
  ]), "/dev/cu.usbmodem21101");
  assert.equal(pickBoardPort([{ path: "/dev/tty.usbmodem1", vendorId: "303a", productId: "0002" }]), undefined);
  assert.equal(pickBoardPort([{ path: "/dev/ttyACM0", vendorId: "303a", productId: "1001" }]), "/dev/ttyACM0");
  assert.equal(pickBoardPort([]), undefined);
});
