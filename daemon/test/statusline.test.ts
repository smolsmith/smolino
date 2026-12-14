// M5 U5 (host): the statusline process never disturbs Claude Code.
// Pass: exit 0, empty stderr, < 300 ms (+ process start for big input) with the daemon off, for
// valid, broken, empty and oversized input; stdout is the D3 text for valid input; with a
// listener exactly the filtered usage line arrives, then (contract Q) the session line.
// Forbidden: non-zero exit, anything on stderr, a hang, SECRET markers on stdout or the socket.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { STATUSLINE_DEADLINE_MS } from "../src/config.ts";
import { startIpc } from "../src/ipc.ts";
import { SECRET } from "./fixtures.ts";

const SCRIPT = join(import.meta.dirname, "..", "src", "statusline.ts");
const dir = mkdtempSync(join(tmpdir(), "smolino-sl-"));
after(() => rmSync(dir, { recursive: true, force: true }));

interface Run { code: number | null; out: string; err: string; ms: number }

function run(stdin: string | Buffer, sock: string): Promise<Run> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const p = spawn(process.execPath, [SCRIPT], {
      env: { ...process.env, SMOLINO_SOCKET: sock },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (b) => (out += b));
    p.stderr.on("data", (b) => (err += b));
    p.stdin.on("error", () => {});
    p.on("close", (code) => resolve({ code, out, err, ms: performance.now() - t0 }));
    p.stdin.end(stdin);
  });
}

// Reset times relative to the real clock so the daemon does not drop them as expired.
// Same shape as usage.test.ts statuslineInput() (not imported: that would run its tests here).
const nowS = Math.floor(Date.now() / 1000);
const input: Record<string, unknown> = {
  session_id: `${SECRET}-session-id`,
  transcript_path: `/Users/${SECRET}/t.jsonl`,
  cwd: `/Users/${SECRET}/cwd`,
  // display_name is sent (contract Q decision 7), so it carries no marker; model.id is not sent.
  model: { id: `${SECRET}-model`, display_name: "Opus 5.5" },
  workspace: { current_dir: `/Users/${SECRET}/cwd`, project_dir: `/Users/${SECRET}/p`, repo: { owner: SECRET, name: SECRET } },
  cost: { total_cost_usd: 98.7654, total_lines_added: 4242, total_lines_removed: 4343 },
  context_window: { used_percentage: 61.4, total_input_tokens: 123456 },
  rate_limits: {
    five_hour: { used_percentage: 23.5, resets_at: nowS + 3600 },
    seven_day: { used_percentage: 41.2, resets_at: nowS + 86400 },
  },
};
const valid = JSON.stringify(input);
const off = join(dir, "nobody-listens.sock");
const TEXT = "5h 24% · 7d 41%";

const cases: Array<[string, string | Buffer, string, number]> = [
  ["valid input, daemon off", valid, TEXT, 300],
  ["no rate_limits", JSON.stringify({ ...input, rate_limits: undefined }), "", 300],
  ["broken JSON", '{"rate_limits": {', "", 300],
  ["empty stdin", "", "", 300],
  ["not an object", "[1,2,3]", "", 300],
  ["2 MiB (over cap)", Buffer.alloc(2 << 20, 0x61), "", STATUSLINE_DEADLINE_MS + 300],
];

for (const [name, stdin, expectOut, limit] of cases) {
  test(`U5 ${name}: exit 0, stdout ${JSON.stringify(expectOut)}, no stderr, < ${limit} ms`, async () => {
    const r = await run(stdin, off);
    assert.equal(r.code, 0);
    assert.equal(r.out, expectOut);
    assert.equal(r.err, "", "stderr must be empty");
    assert.ok(r.ms < limit, `took ${r.ms.toFixed(0)} ms`);
  });
}

test("U5 daemon on: same text, the usage line then the session line, no secrets", async () => {
  const sock = join(dir, "on", "daemon.sock");
  const lines: string[] = [];
  const ipc = await startIpc(sock, (l) => lines.push(l), () => {});
  try {
    const r = await run(valid, sock);
    assert.equal(r.code, 0);
    assert.equal(r.out, TEXT);
    assert.equal(r.err, "");
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(lines.length, 2);
    const w = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(w).sort(), ["agent", "five_hour", "seven_day", "src", "v"]);
    const ses = JSON.parse(lines[1]);
    assert.deepEqual(Object.keys(ses).sort(), ["agent", "ctx", "mdl", "ses", "src", "v"]);
    assert.deepEqual([ses.src, ses.ctx, ses.mdl], ["session", 61, "Opus 5.5"]);
    assert.match(ses.ses, /^[0-9a-f]{16}$/);
    for (const l of lines) {
      assert.ok(!l.includes(SECRET));
      for (const n of ["4242", "4343", "98.7", "123456"]) assert.ok(!l.includes(n), `${n} must not be sent`);
    }
    assert.ok(!r.out.includes(SECRET));
  } finally {
    await ipc.close();
  }
});
