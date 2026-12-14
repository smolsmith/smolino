// smolino statusline command (Claude Code `statusLine`, registered by the user in the USER
// settings file; snippet: hooks/statusline.snippet.json). M5 contract, 2026-11-10.
//
// Contract:
//   * never disturbs Claude Code (principle 7): prints its own text from stdin first, so the
//     status line works with the daemon off; exits 0 by itself within STATUSLINE_DEADLINE_MS;
//     never writes to stderr. Claude Code shows the output only after exit 0, and cancels an
//     in-flight run when a new update comes (https://code.claude.com/docs/en/statusline).
//   * forwards only rate_limits.{five_hour,seven_day}.{used_percentage,resets_at}
//     (filterStatuslineInput) and, as a second line (contract Q, filterSessionInput), the
//     hashed session id, context_window.used_percentage and model.display_name; the raw
//     session_id, cwd, transcript_path, workspace, cost ... never leave this process
//   * no npm dependencies (node: builtins and our own files only)
//
// Usage: node <SMOLINO>/daemon/src/statusline.ts

import { connect } from "node:net";
import { filterSessionInput, filterStatuslineInput, statuslineText, type WireSession, type WireUsage } from "./adapters/claude-code-statusline.ts";
import { STATUSLINE_DEADLINE_MS, STATUSLINE_STDIN_MAX_BYTES, socketPath } from "./config.ts";

const quit = (): never => process.exit(0);
process.on("uncaughtException", quit);
process.on("unhandledRejection", quit);
setTimeout(quit, STATUSLINE_DEADLINE_MS);

function readStdin(): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let n = 0;
    let over = false;
    process.stdin.on("data", (c: Buffer) => {
      if (over) return; // keep draining so the writer does not block, but drop the data
      n += c.length;
      if (n > STATUSLINE_STDIN_MAX_BYTES) {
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

// stdout to a pipe is asynchronous on macOS (Node "A note on process I/O"): wait for the
// write callback so the text is not lost on exit.
function print(text: string): Promise<void> {
  return new Promise((resolve) => {
    if (text.length === 0) return resolve();
    process.stdout.write(text, () => resolve());
  });
}

// One connection for both lines (ipc.ts reads every line of a connection).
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
  let w: WireUsage | null = null;
  let ses: WireSession | null = null;
  try {
    const raw: unknown = JSON.parse(buf.toString("utf8"));
    w = filterStatuslineInput(raw);
    ses = filterSessionInput(raw);
  } catch {
    return;
  }
  await print(statuslineText(w));
  // The usage line first and unchanged, so a daemon from before contract Q reads it as before.
  const lines = (w === null ? "" : JSON.stringify(w) + "\n") + (ses === null ? "" : JSON.stringify(ses) + "\n");
  if (lines.length > 0) await send(lines);
}

main().then(quit, quit);
