// startDaemon() (P4 contract step 1): the daemon inside another program's process.
// Everything stays inside a temporary folder (socket, SMOLINO_HOME) and a fake serial port.
// Pass: state() and subscribers follow hook lines and the board link; the board can be
// released and attached; stop() sends the shutdown heartbeat. The pet transfer's D4 and D5
// are the paid part's (test/pro/daemon.test.ts, contract F1).
// Forbidden: a second daemon on the same socket;
// a subscriber called after stop(); process signal handlers installed by startDaemon().
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SerialPortMock } from "serialport";
import { filterHookInput } from "../src/adapters/claude-code.ts";
import { filterStatuslineInput } from "../src/adapters/claude-code-statusline.ts";
import { startDaemon, type DaemonState } from "../src/main.ts";
import type { PortLike } from "../src/serial.ts";
import { assertHeartbeatLine, loadFixture } from "./fixtures.ts";
import { setLang } from "../src/i18n/index.ts";

// Contract I18N: these tests check the Korean messages.
setLang("ko");

const dir = mkdtempSync(join(tmpdir(), "smolino-daemon-"));
const saved = process.env.SMOLINO_HOME;
before(() => { process.env.SMOLINO_HOME = join(dir, "home"); });
after(() => {
  if (saved === undefined) delete process.env.SMOLINO_HOME; else process.env.SMOLINO_HOME = saved;
  rmSync(dir, { recursive: true, force: true });
});

const MockBinding = SerialPortMock.binding;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ports: SerialPortMock[] = [];
const factory = (path: string): PortLike => {
  const p = new SerialPortMock({ path, baudRate: 115200, autoOpen: false });
  ports.push(p);
  return p as unknown as PortLike;
};
const written = (p: SerialPortMock): string => ((p as any).port?.recording as Buffer | undefined)?.toString("utf8") ?? "";

// Sends one line and gives back what the daemon answered until it closed the connection
// or `ms` passed.
function ask(sock: string, obj: unknown, ms = 300): Promise<string> {
  return new Promise((resolve) => {
    let got = "";
    const c = connect(sock);
    const t = setTimeout(() => c.destroy(), ms);
    c.on("data", (b: Buffer) => { got += b.toString("utf8"); });
    c.on("error", () => {});
    c.on("close", () => { clearTimeout(t); resolve(got); });
    c.on("connect", () => c.write(JSON.stringify(obj) + "\n"));
  });
}
function firstHookLine(): unknown {
  for (const step of loadFixture("two-sessions.jsonl")) {
    if (step.tick) continue;
    const w = filterHookInput(step.input, step.argv);
    if (w) return w;
  }
  throw new Error("fixture has no hook line");
}

test("D1 no board: state and subscribers follow hook lines; no signal handlers", async () => {
  const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
  // usageFile null: the usage sent below must not reach the later tests through the stored file.
  const d = await startDaemon({ socket: join(dir, "d1.sock"), log: () => {}, usageFile: null });
  const seen: DaemonState[] = [];
  const off = d.subscribe((s) => seen.push(s));
  try {
    assert.deepEqual([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")], before);
    assert.equal(d.state().board, "none");
    assert.equal(d.state().snapshot.total, 0);
    assert.equal(await d.releaseBoard(), "none");
    await ask(d.socket, firstHookLine(), 100);
    assert.equal(d.state().snapshot.total, 1);
    assert.ok(seen.length >= 1);
    assert.deepEqual(seen.at(-1), d.state());
    const n = seen.length;
    off();
    await ask(d.socket, filterStatuslineInput({ rate_limits: { five_hour: { used_percentage: 12, resets_at: Math.floor(Date.now() / 1000) + 3600 } } }), 100);
    assert.equal(d.state().usage?.["5h"]?.pct, 12, "the line changed the state");
    assert.equal(seen.length, n, "not called after unsubscribing");
  } finally { await d.stop(); }
});

test("D2 a second daemon on the same socket is refused and the first keeps working", async () => {
  const sock = join(dir, "d2.sock");
  const d = await startDaemon({ socket: sock, log: () => {} });
  try {
    await assert.rejects(startDaemon({ socket: sock, log: () => {} }));
    await ask(sock, firstHookLine(), 100);
    assert.equal(d.state().snapshot.total, 1);
  } finally { await d.stop(); }
});

test("D3 board: open, release, attach, and the shutdown heartbeat", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake-d3", { echo: false, record: true });
  ports.length = 0;
  const boards: string[] = [];
  const d = await startDaemon({ socket: join(dir, "d3.sock"), port: "/dev/fake-d3", factory, retryMs: 10, log: () => {} });
  d.subscribe((s) => boards.push(s.board));
  await wait(50);
  assert.equal(d.state().board, "open");
  assert.equal(await d.releaseBoard(), "released");
  assert.equal(d.state().board, "released");
  const sentBefore = written(ports[0]!);
  await ask(d.socket, firstHookLine(), 100);
  assert.equal(d.state().snapshot.total, 1, "state is still tracked while released");
  assert.equal(ports.length, 1, "no reopen while released");

  d.attachBoard();
  await wait(50);
  assert.equal(d.state().board, "open");
  const afterAttach = written(ports[1]!).split(/(?<=\n)/);
  assert.equal(afterAttach[0], "hello 2\n", "the protocol question first (P4 step 9)");
  assert.equal(JSON.parse(afterAttach[1]!).total, 1, "then the current state, right after attaching");
  // open (the subscriber was added before the port opened), released, closed, open; the
  // hook line while released adds one "released".
  assert.deepEqual(boards.filter((b, i) => b !== boards[i - 1]), ["open", "released", "closed", "open"]);

  const n = boards.length;
  await d.stop();
  const all = (sentBefore + written(ports[1]!)).split(/(?<=\n)/).filter((l) => l !== "hello 2\n");
  assert.equal(sentBefore.split(/(?<=\n)/)[0], "hello 2\n");
  all.forEach(assertHeartbeatLine);
  assert.equal(JSON.parse(all.at(-1)!).total, 0, "shutdown heartbeat");
  assert.equal(boards.length, n, "no subscriber call after stop()");
});

test("D6 a port finder: no board found is retried, then the found path is opened", async () => {
  MockBinding.reset();
  ports.length = 0;
  let found: string | undefined;
  const logs: string[] = [];
  const d = await startDaemon({
    socket: join(dir, "d6.sock"), port: async () => found, factory, retryMs: 10, log: (m) => logs.push(m),
  });
  try {
    await wait(60);
    assert.equal(d.state().board, "closed");
    assert.equal(ports.length, 0, "nothing opened while no board is found");
    assert.equal(logs.filter((m) => m.includes("no board found")).length, 1, "logged once");
    MockBinding.createPort("/dev/fake-d6", { echo: false, record: true });
    found = "/dev/fake-d6";
    await wait(60);
    assert.equal(d.state().board, "open");
  } finally { await d.stop(); }
});
