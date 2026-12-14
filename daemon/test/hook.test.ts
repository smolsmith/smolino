// T2 (host): the hook process never disturbs Claude Code.
// Pass: exit 0, 0 bytes on stdout and stderr, < 300 ms with the daemon off, for valid, broken,
// empty and oversized input; with a listener, exactly one filtered line arrives.
// Forbidden: non-zero exit, any output, SECRET markers or raw session_id on the socket.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { HOOK_DEADLINE_MS } from "../src/config.ts";
import { startIpc } from "../src/ipc.ts";
import { SECRET, loadFixture } from "./fixtures.ts";

const HOOK = join(import.meta.dirname, "..", "src", "hook.ts");
const dir = mkdtempSync(join(tmpdir(), "smolino-hook-"));
after(() => rmSync(dir, { recursive: true, force: true }));

interface Run { code: number | null; out: string; err: string; ms: number }

function runHook(stdin: string | Buffer, sock: string, argv = "PreToolUse"): Promise<Run> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const p = spawn(process.execPath, [HOOK, argv], {
      env: { ...process.env, SMOLINO_SOCKET: sock },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (b) => (out += b));
    p.stderr.on("data", (b) => (err += b));
    p.stdin.on("error", () => {}); // EPIPE if the hook exits before reading everything
    p.on("close", (code) => resolve({ code, out, err, ms: performance.now() - t0 }));
    p.stdin.end(stdin);
  });
}

const step = loadFixture("two-sessions.jsonl").find((s) => s.argv === "PreToolUse")!;
const valid = JSON.stringify(step.input);
const off = join(dir, "nobody-listens.sock");

const cases: Array<[string, string | Buffer, number]> = [
  ["valid input, daemon off", valid, 300],
  // Contract H: the PermissionRequest hook only observes. No output = no decision
  // (https://code.claude.com/docs/en/hooks "Exit code 0 with no output means the hook has no
  // decision to report"), so Claude Code's own permission flow goes on unchanged.
  ["PermissionRequest, daemon off", JSON.stringify({ session_id: "s", hook_event_name: "PermissionRequest", tool_name: "Bash",
    tool_input: { command: "SECRET rm -rf x" }, permission_suggestions: [{ type: "addRules", behavior: "allow" }] }), 300],
  ["broken JSON", '{"session_id": "x", ', 300],
  ["empty stdin", "", 300],
  ["not an object", "[1,2,3]", 300],
  // Big inputs: bounded by the hook's own deadline (+ process start), not by Claude Code.
  ["8 MiB valid JSON", JSON.stringify({ ...step.input, tool_response: "x".repeat(8 << 20) }), HOOK_DEADLINE_MS + 300],
  ["20 MiB (over cap)", Buffer.alloc(20 << 20, 0x61), HOOK_DEADLINE_MS + 300],
];

for (const [name, input, limit] of cases) {
  test(`T2 ${name}: exit 0, no output, < ${limit} ms`, async () => {
    const r = await runHook(input, off);
    assert.equal(r.code, 0);
    assert.equal(r.out, "", "stdout must be empty");
    assert.equal(r.err, "", "stderr must be empty");
    assert.ok(r.ms < limit, `took ${r.ms.toFixed(0)} ms`);
  });
}

test("T2 daemon on: one filtered line, no secrets, no raw session id", async () => {
  const sock = join(dir, "on", "daemon.sock");
  const lines: string[] = [];
  const ipc = await startIpc(sock, (l) => lines.push(l), () => {});
  try {
    const r = await runHook(valid, sock);
    assert.equal(r.code, 0);
    assert.equal(r.out + r.err, "");
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(lines.length, 1);
    const w = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(w).sort(), ["agent", "event", "session", "src", "tool", "v"]);
    assert.equal(w.tool, "Bash");
    assert.match(w.session, /^[0-9a-f]{16}$/);
    assert.ok(!lines[0].includes(SECRET));
    assert.ok(!lines[0].includes("11111111-aaaa"));
  } finally {
    await ipc.close();
  }
});

test("H1 PermissionRequest, daemon on: no output at all, one line without the command or a decision", async () => {
  const sock = join(dir, "perm", "daemon.sock");
  const lines: string[] = [];
  const ipc = await startIpc(sock, (l) => lines.push(l), () => {});
  try {
    const input = JSON.stringify({ session_id: "11111111-aaaa-4bbb-8ccc-000000000001", hook_event_name: "PermissionRequest",
      tool_name: "Bash", tool_input: { command: `${SECRET} rm -rf x` },
      permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: SECRET }], behavior: "allow" }] });
    const r = await runHook(input, sock, "PermissionRequest");
    assert.equal(r.code, 0);
    assert.equal(r.out, "", "stdout must be empty: any JSON here could be read as a decision");
    assert.equal(r.err, "");
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(lines.length, 1);
    assert.deepEqual(Object.keys(JSON.parse(lines[0])).sort(), ["agent", "event", "session", "src", "tool", "v"]);
    for (const word of [SECRET, "allow", "deny", "decision", "behavior"]) assert.ok(!lines[0].includes(word), word);
  } finally {
    await ipc.close();
  }
});
