// Contract U4 S3 (host): the main-process build (vite.main.config.ts).
// The three runs are built into a fresh folder under app/dist (so the npm packages resolve
// from app/node_modules, as they do for dist/main) and removed afterwards.
// Pass:
//   B1 exactly index.mjs, smolino-hook.mjs, smolino-statusline.mjs; no source map, no home path,
//      no node_modules code, no import.meta.main; only node built-ins, electron and the two
//      pinned packages of the free edition imported, and by the two Claude Code scripts node
//      built-ins only; those two are single files; contract F1: no paid code in it
//   B2 the bundled hook, run by Node and by this Electron as Node, with no daemon: no output,
//      exit 0; with a listener: the same line as the source hook
//   B3 the bundled status line: the same text as the source one, exit 0, nothing on stderr;
//      with a listener the same lines
//   (B5, the pet worker, and the paid edition's B1: test/pro/main-build.test.ts)
// Forbidden: any output from the hook, a non-zero exit, a .map file, a home path, a bundled
// npm package, a daemon of its own started by index.mjs (import.meta.main left in).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SECRET, loadFixture } from "../../daemon/test/fixtures.ts";
import { APP, buildMain, checkBundle, files } from "./main-build-helper.ts";

const DAEMON = join(APP, "..", "daemon");
const dir = mkdtempSync(join(tmpdir(), "smolino-mb-"));
const ELECTRON = createRequire(import.meta.url)("electron") as unknown as string;
const savedHome = process.env.SMOLINO_HOME;

let out = "";
before(async () => { out = await buildMain("main"); });
after(() => {
  if (savedHome === undefined) delete process.env.SMOLINO_HOME; else process.env.SMOLINO_HOME = savedHome;
  rmSync(out, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

test("B1 build: three entries, nothing bundled that should not be, no paid code", () => {
  // Contract F1: the free edition's index.mjs imports no paid package and holds no paid code.
  checkBundle(out, ["index.mjs", "smolino-hook.mjs", "smolino-statusline.mjs"], /^(node:[a-z_/]+|electron|serialport|esptool-js)$/);
  const code = files(out).map((f) => readFileSync(join(out, f), "utf8")).join("\n");
  for (const name of ["PetJobs", "ProBridge", "createProHandlers", "BleLink", "pet-worker", "noble", "sfx_pack"]) {
    assert.ok(!code.includes(name), `paid code in the free build: ${name}`);
  }
  // 2026-12-07: the free app is named "Smolino - free" (the paid one "Smolino").
  assert.ok(readFileSync(join(out, "index.mjs"), "utf8").includes("Smolino - free"), "the free edition's name");
});

interface Run { code: number | null; out: string; err: string; ms: number }
function run(runtime: "node" | "electron", script: string, args: string[], stdin: string, sock: string): Promise<Run> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const env: NodeJS.ProcessEnv = { ...process.env, SMOLINO_SOCKET: sock };
    if (runtime === "electron") env.ELECTRON_RUN_AS_NODE = "1";
    const p = spawn(runtime === "node" ? process.execPath : ELECTRON, [script, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let o = "", e = "";
    p.stdout.on("data", (b) => (o += b));
    p.stderr.on("data", (b) => (e += b));
    p.stdin.on("error", () => {});
    p.on("close", (code) => resolve({ code, out: o, err: e, ms: performance.now() - t0 }));
    p.stdin.end(stdin);
  });
}
// A listener that keeps what each connection sent.
async function listen(path: string): Promise<{ server: Server; got: string[] }> {
  const got: string[] = [];
  const server = createServer((c) => { let s = ""; c.on("data", (b) => (s += b)); c.on("end", () => got.push(s)); });
  await new Promise<void>((r) => server.listen(path, r));
  return { server, got };
}
const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const step = loadFixture("two-sessions.jsonl").find((s) => s.argv === "PreToolUse")!;
const hookInput = JSON.stringify(step.input);
const off = join(dir, "nobody-listens.sock");

test("B2 bundled hook: no daemon -> no output, exit 0 (Node and Electron as Node); listener -> same line as the source", async (t) => {
  const hook = join(out, "smolino-hook.mjs");
  for (const runtime of ["node", "electron"] as const) {
    const r = await run(runtime, hook, ["PreToolUse"], hookInput, off);
    t.diagnostic(`hook, ${runtime}, daemon off: ${r.ms.toFixed(0)} ms`);
    assert.deepEqual([r.code, r.out, r.err], [0, "", ""], runtime);
  }
  const lines: string[][] = [];
  for (const script of [join(DAEMON, "src", "hook.ts"), hook]) {
    const sock = join(dir, `h${lines.length}.sock`);
    const l = await listen(sock);
    const r = await run("node", script, ["PreToolUse"], hookInput, sock);
    await settle(50);
    l.server.close();
    assert.deepEqual([r.code, r.out, r.err], [0, "", ""]);
    lines.push(l.got);
  }
  assert.equal(lines[0]!.length, 1);
  assert.deepEqual(lines[1], lines[0]);
  assert.ok(!lines[1]!.join("").includes(SECRET));
});

const nowS = Math.floor(Date.now() / 1000);
const slInput = JSON.stringify({
  session_id: `${SECRET}-session-id`, cwd: `${SECRET}-cwd`,
  model: { id: `${SECRET}-model`, display_name: "Opus 5.5" },
  context_window: { used_percentage: 61.4 },
  rate_limits: { five_hour: { used_percentage: 23.5, resets_at: nowS + 3600 }, seven_day: { used_percentage: 41.2, resets_at: nowS + 86400 } },
});

test("B3 bundled status line: same text and lines as the source, exit 0, nothing on stderr", async (t) => {
  const sl = join(out, "smolino-statusline.mjs");
  const src = await run("node", join(DAEMON, "src", "statusline.ts"), [], slInput, off);
  assert.ok(src.out.length > 0);
  for (const runtime of ["node", "electron"] as const) {
    const r = await run(runtime, sl, [], slInput, off);
    t.diagnostic(`status line, ${runtime}, daemon off: ${r.ms.toFixed(0)} ms`);
    assert.deepEqual([r.code, r.out, r.err], [0, src.out, ""], runtime);
  }
  const got: string[][] = [];
  for (const script of [join(DAEMON, "src", "statusline.ts"), sl]) {
    const sock = join(dir, `s${got.length}.sock`);
    const l = await listen(sock);
    const r = await run("node", script, [], slInput, sock);
    await settle(50);
    l.server.close();
    assert.equal(r.code, 0);
    got.push(l.got);
  }
  assert.equal(got[0]!.length, 1);
  assert.deepEqual(got[1], got[0]);
});
