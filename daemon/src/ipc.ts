// Local Unix socket for hook -> daemon lines (M4 decision 5).
// The directory must be a real directory owned by us with mode 0700; the socket is chmod 0600.
// On Windows (platform.ts ipcIsPipe, contract U4 S2) it is a named pipe: no folder, nothing to
// chmod or remove.
//   * A second daemon on the same name fails with EADDRINUSE: libuv makes the pipe with
//     FILE_FLAG_FIRST_PIPE_INSTANCE [중: decision 0007 U4 S0, libuv src/win/pipe.c searched, summaries included].
//     The test (W8) runs on a Unix socket only; on Windows it is checked in step S5.
//   * Which security the pipe gets is not known: whether libuv/Node pass NULL security
//     attributes is [미확인, step S5]. If they do: LocalSystem, administrators and the creator
//     get full access, Everyone and anonymous read access [강: decision 0007 U4 S0,
//     learn.microsoft.com named-pipe-security-and-access-rights]. So an administrator account
//     could send lines; other standard accounts could only read.
//   * smolino sets no ACL of its own; whether Node's net API can set one is not checked
//     [미확인]. A name squatted by another account first: decision 0007 "U4 S2" risks, step S5.
// Lines longer than SOCKET_LINE_MAX_BYTES are dropped and the client is disconnected.
// Line contents are never logged.
//
// A client gets nothing back unless the line handler uses its `reply` (pet transfer, P3):
// reply.keep() exempts that one connection from the idle timeout so progress can be sent.

import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { SOCKET_IDLE_MS, SOCKET_LINE_MAX_BYTES } from "./config.ts";
import { platform, type Platform } from "./platform.ts";

// macOS sockaddr_un.sun_path is 104 bytes including the NUL (<sys/un.h>); longer paths fail
// with a bare EINVAL from listen().
const SOCKET_PATH_MAX_BYTES = 103;

// The way back to the client that sent a line. A hook or statusline client gets nothing
// back and never waits.
export interface Reply {
  keep(): void;               // do not close this client for being silent
  send(line: string): void;
  end(): void;
}
export type LineHandler = (line: string, reply: Reply) => void;

export interface IpcServer {
  path: string;
  close(): Promise<void>;
}

export function prepareSocketDir(dir: string, p: Platform = platform): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`socket dir is not a plain directory: ${dir}`);
  if (!p.ownsFile(dir, st)) {
    throw new Error(`socket dir is owned by another user: ${dir}`);
  }
  if ((st.mode & 0o077) !== 0) {
    throw new Error(`socket dir must be mode 0700, is ${(st.mode & 0o777).toString(8)}: ${dir}`);
  }
}

function probe(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const c = connect(path);
    c.once("connect", () => { c.destroy(); resolve(true); });
    c.once("error", () => resolve(false));
  });
}

// Remove a stale socket left by a crashed daemon; refuse if a daemon is still listening or if
// the path is something other than a socket.
async function clearStale(path: string): Promise<void> {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return;
  }
  if (!st.isSocket()) throw new Error(`refusing to replace non-socket file: ${path}`);
  if (await probe(path)) throw new Error(`another daemon is listening on ${path}`);
  unlinkSync(path);
}

function handle(sock: Socket, onLine: LineHandler, log: (m: string) => void): void {
  let buf = Buffer.alloc(0);
  sock.setTimeout(SOCKET_IDLE_MS, () => sock.destroy());
  const reply: Reply = {
    keep: () => { sock.setTimeout(0); },
    send: (line) => { if (!sock.destroyed && sock.writable) sock.write(line); },
    end: () => { if (!sock.destroyed) sock.end(); },
  };
  sock.on("error", () => sock.destroy());
  let dead = false;
  const drop = () => {
    log("ipc: dropped oversize line");
    dead = true;
    buf = Buffer.alloc(0);
    sock.destroy();
  };
  const emit = (b: Buffer) => {
    if (b.length > SOCKET_LINE_MAX_BYTES) return drop();
    if (b.length > 0) onLine(b.toString("utf8"), reply);
  };
  sock.on("data", (chunk: Buffer) => {
    if (dead) return;
    buf = Buffer.concat([buf, chunk]);
    let nl: number;
    while (!dead && (nl = buf.indexOf(0x0a)) >= 0) {
      const line = buf.subarray(0, nl);
      buf = buf.subarray(nl + 1);
      emit(line);
    }
    if (!dead && buf.length > SOCKET_LINE_MAX_BYTES) drop();
  });
  sock.on("end", () => {
    if (!dead && buf.length > 0) emit(buf);
    buf = Buffer.alloc(0);
    sock.end();
  });
}

export async function startIpc(
  path: string,
  onLine: LineHandler,
  log: (m: string) => void,
  p: Platform = platform,
): Promise<IpcServer> {
  if (Buffer.byteLength(path) > SOCKET_PATH_MAX_BYTES) {
    throw new Error(`socket path longer than ${SOCKET_PATH_MAX_BYTES} bytes: ${path}`);
  }
  if (!p.ipcIsPipe) {
    prepareSocketDir(dirname(path), p);
    await clearStale(path);
  }
  const server: Server = createServer((sock) => handle(sock, onLine, log));
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (e) {
    // A pipe name already in use: another daemon has it (there is no stale pipe to clear).
    if (p.ipcIsPipe && (e as NodeJS.ErrnoException).code === "EADDRINUSE") throw new Error(`another daemon is listening on ${path}`);
    throw e;
  }
  if (!p.ipcIsPipe) chmodSync(path, 0o600);
  server.on("error", (e) => log(`ipc: server error ${(e as NodeJS.ErrnoException).code ?? "?"}`));
  return {
    path,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        if (!p.ipcIsPipe) {
          try { unlinkSync(path); } catch { /* already gone */ }
        }
      }),
  };
}
