// smolino status hook (Claude Code command hook, registered with "async": true in the USER
// settings file, never in the project .claude/settings.json; snippet: hooks/user-settings.snippet.json).
//
// Contract (M4 decision 2, CLAUDE.md principle 7):
//   * never blocks Claude Code: async hook, plus its own HOOK_DEADLINE_MS exit timer
//     (Claude Code does not enforce `timeout` on async hooks,
//     https://code.claude.com/docs/en/hooks#run-hooks-in-the-background)
//   * prints nothing on stdout or stderr and always exits 0, also when the daemon is not running
//   * forwards only the filtered fields of filterHookInput(); prompt, tool_input,
//     tool_response, transcript_path, cwd never leave this process
//   * no npm dependencies (node: builtins and our own files only)
//
// Usage: node <SMOLINO>/daemon/src/hook.ts <HookEventName>   (event name is a fallback; the
// stdin field hook_event_name wins)

import { connect } from "node:net";
import { filterHookInput } from "./adapters/claude-code.ts";
import { HOOK_DEADLINE_MS, HOOK_STDIN_MAX_BYTES, socketPath } from "./config.ts";

const quit = (): never => process.exit(0);
process.on("uncaughtException", quit);
process.on("unhandledRejection", quit);
setTimeout(quit, HOOK_DEADLINE_MS);

function readStdin(): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let n = 0;
    let over = false;
    process.stdin.on("data", (c: Buffer) => {
      if (over) return; // keep draining so the writer does not block, but drop the data
      n += c.length;
      if (n > HOOK_STDIN_MAX_BYTES) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    process.stdin.on("end", () => resolve(over ? null : Buffer.concat(chunks)));
    process.stdin.on("error", () => resolve(null));
  });
}

function send(line: string): Promise<void> {
  return new Promise((resolve) => {
    const c = connect(socketPath());
    c.on("error", () => resolve()); // ENOENT / ECONNREFUSED: daemon not running
    c.on("close", () => resolve());
    c.on("connect", () => c.end(line));
  });
}

async function main(): Promise<void> {
  const buf = await readStdin();
  if (buf === null) return;
  let raw: unknown;
  try {
    raw = JSON.parse(buf.toString("utf8"));
  } catch {
    return;
  }
  const ev = filterHookInput(raw, process.argv[2]);
  if (ev === null) return;
  await send(JSON.stringify(ev) + "\n");
}

main().then(quit, quit);
