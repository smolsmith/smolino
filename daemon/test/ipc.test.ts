// T3 (host): socket permissions and input limits.
// Pass: dir 0700, socket 0600; unsafe dirs and non-socket files refused; a second daemon refused;
// stale socket replaced; oversize line dropped.
// Forbidden: socket readable/writable by group or others; an oversize line delivered.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { SOCKET_IDLE_MS, SOCKET_LINE_MAX_BYTES } from "../src/config.ts";
import { prepareSocketDir, startIpc } from "../src/ipc.ts";
import { posix, type Platform } from "../src/platform.ts";

const root = mkdtempSync(join(tmpdir(), "smolino-ipc-"));
after(() => rmSync(root, { recursive: true, force: true }));

function sendRaw(path: string, data: string | Buffer): Promise<void> {
  return new Promise((resolve) => {
    const c = connect(path);
    c.on("error", () => resolve());
    c.on("close", () => resolve());
    c.on("connect", () => c.end(data));
  });
}

const settle = () => new Promise((r) => setTimeout(r, 50));

test("T3 dir 0700 and socket 0600", async () => {
  const sock = join(root, "a", "daemon.sock");
  const ipc = await startIpc(sock, () => {}, () => {});
  try {
    assert.equal(statSync(join(root, "a")).mode & 0o777, 0o700);
    assert.equal(statSync(sock).mode & 0o777, 0o600);
  } finally {
    await ipc.close();
  }
});

test("T3 refuses group/other-accessible dir and symlinked dir", () => {
  const loose = join(root, "loose");
  mkdirSync(loose, { mode: 0o755 });
  chmodSync(loose, 0o755);
  assert.throws(() => prepareSocketDir(loose), /mode 0700/);
  const real = join(root, "real");
  mkdirSync(real, { mode: 0o700 });
  const link = join(root, "link");
  symlinkSync(real, link);
  assert.throws(() => prepareSocketDir(link), /not a plain directory/);
});

test("T3 too-long socket path gives a clear error", async () => {
  await assert.rejects(startIpc(join(root, "x".repeat(120), "daemon.sock"), () => {}, () => {}), /longer than 103 bytes/);
});

test("T3 refuses to replace a non-socket file", async () => {
  mkdirSync(join(root, "f"), { mode: 0o700 });
  const p = join(root, "f", "daemon.sock");
  writeFileSync(p, "x");
  await assert.rejects(startIpc(p, () => {}, () => {}), /non-socket/);
});

test("T3 reply: a kept client outlives the idle time and gets lines; other clients are still closed", async () => {
  const sock = join(root, "r", "daemon.sock");
  const ipc = await startIpc(sock, (line, reply) => {
    if (line !== "keep me") return;
    reply.keep();
    setTimeout(() => { reply.send("late answer\n"); reply.end(); }, SOCKET_IDLE_MS + 300);
  }, () => {});
  try {
    const talk = (first: string) => new Promise<{ got: string; ms: number }>((resolve) => {
      const t0 = performance.now();
      let got = "";
      const c = connect(sock);
      c.on("error", () => {});
      c.on("connect", () => c.write(first + "\n"));
      c.on("data", (b: Buffer) => { got += b.toString("utf8"); });
      c.on("close", () => resolve({ got, ms: performance.now() - t0 }));
    });
    const [kept, plain] = await Promise.all([talk("keep me"), talk("a hook line")]);
    assert.equal(kept.got, "late answer\n");
    assert.ok(kept.ms >= SOCKET_IDLE_MS + 250, `kept client closed after ${kept.ms.toFixed(0)} ms`);
    assert.equal(plain.got, "", "a client that was not kept gets nothing");
    assert.ok(plain.ms < SOCKET_IDLE_MS + 250, `plain client closed after ${plain.ms.toFixed(0)} ms`);
  } finally {
    await ipc.close();
  }
});

test("T3 second daemon refused, stale socket replaced", async () => {
  const sock = join(root, "b", "daemon.sock");
  const first = await startIpc(sock, () => {}, () => {});
  await assert.rejects(startIpc(sock, () => {}, () => {}), /another daemon/);
  await first.close();

  // stale: a socket file nobody listens on (bind then exit without unlink)
  mkdirSync(join(root, "c"), { mode: 0o700 });
  const stale = join(root, "c", "daemon.sock");
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(stale, () => r()));
  // close() unlinks; emulate a crash by closing the handle without unlinking
  (srv as unknown as { _handle: { close(): void } | null })._handle?.close();
  const ipc = await startIpc(stale, () => {}, () => {});
  await ipc.close();
});

test("T3 lines: several per connection delivered, oversize dropped", async () => {
  const sock = join(root, "d", "daemon.sock");
  const lines: string[] = [];
  const logs: string[] = [];
  const ipc = await startIpc(sock, (l) => lines.push(l), (m) => logs.push(m));
  try {
    await sendRaw(sock, "one\ntwo\nthree");
    await settle();
    assert.deepEqual(lines, ["one", "two", "three"]);

    lines.length = 0;
    await sendRaw(sock, "y".repeat(SOCKET_LINE_MAX_BYTES + 1) + "\n");
    await sendRaw(sock, Buffer.alloc(64 * 1024, 0x7a)); // no newline at all
    await settle();
    assert.deepEqual(lines, [], "oversize lines must not be delivered");
    assert.ok(logs.includes("ipc: dropped oversize line"));
    assert.ok(logs.every((m) => !m.includes("yyyy") && !m.includes("zzzz")), "contents not logged");

    await sendRaw(sock, "z".repeat(SOCKET_LINE_MAX_BYTES) + "\n");
    await settle();
    assert.equal(lines.length, 1, "exactly the limit is accepted");
  } finally {
    await ipc.close();
  }
});

test("T3 a client that sends nothing is closed after the idle time; a slow line is not delivered", async () => {
  const sock = join(root, "e", "daemon.sock");
  const lines: string[] = [];
  const ipc = await startIpc(sock, (l) => lines.push(l), () => {});
  try {
    const t0 = performance.now();
    const ms = await new Promise<number>((resolve) => {
      const c = connect(sock);
      c.on("error", () => {});
      c.on("connect", () => c.write("half a line, never finished"));
      c.on("close", () => resolve(performance.now() - t0));
    });
    assert.ok(ms >= SOCKET_IDLE_MS - 50 && ms < SOCKET_IDLE_MS + 1_000, `closed after ${ms.toFixed(0)} ms`);
    assert.deepEqual(lines, [], "a line cut off by the idle close is not delivered");
  } finally {
    await ipc.close();
  }
});

// Contract U4 step S2 W8: with the Windows rules the IPC path is a named pipe, so there is no
// folder to check, no stale file to remove and nothing to chmod or unlink. Run here on a Unix
// socket path with a pipe platform stand-in (a real pipe needs Windows, step S5).
// Forbidden: a second daemon removing the first one's endpoint.
test("S2 W8 pipe rules: no folder or permission steps; a second daemon refused, the first keeps working", async () => {
  const pipe: Platform = { ...posix, kind: "win32", ipcIsPipe: true };
  const loose = join(root, "w8");
  mkdirSync(loose, { mode: 0o755 });
  chmodSync(loose, 0o755);                       // the POSIX rules would refuse this folder
  const sock = join(loose, "p");
  const got: string[] = [];
  const ipc = await startIpc(sock, (l) => { got.push(l); }, () => {}, pipe);
  try {
    assert.equal(statSync(loose).mode & 0o777, 0o755);      // folder left as it was
    await assert.rejects(startIpc(sock, () => {}, () => {}, pipe), /another daemon/);
    await sendRaw(sock, "still here\n");
    await settle();
    assert.deepEqual(got, ["still here"]);
  } finally {
    await ipc.close();
  }
});
