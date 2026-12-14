// The page's requests (P4 step 4): shared/api.ts list, main/ipc.ts handlers, preload script.
// Contract F1: the free edition's (index.cjs); the paid edition's are test/pro/ipc.test.ts.
// Pass: exactly the listed channels are registered and exposed; a request from any frame
// other than the settings window is refused before its handler runs; arguments are checked.
// Forbidden: a handler run for an untrusted frame; a channel in the preload script that is
// not in the list (or the other way round); ipcRenderer or a free channel name given to the
// page; a request answered with arguments it does not take.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EVENT_CHANNELS, INVOKE_CHANNELS, NO_STATE } from "../src/shared/api.ts";
import { IpcRefused, createHandlers, registerIpc, type IpcDeps } from "../src/main/ipc.ts";
import { LISTED_BACKUP, fakeDeps } from "./ipc-deps.ts";

const PRELOAD = readFileSync(join(import.meta.dirname, "..", "src", "preload", "index.cjs"), "utf8");


type Registered = Map<string, (event: { senderFrame: unknown }, ...args: unknown[]) => Promise<unknown>>;
function register(deps: IpcDeps, trustedFrame: unknown): Registered {
  const reg: Registered = new Map();
  registerIpc(
    { handle: (ch: string, fn: any) => { assert.ok(!reg.has(ch), `registered twice: ${ch}`); reg.set(ch, fn); } } as any,
    createHandlers(deps),
    (e) => e.senderFrame === trustedFrame,
  );
  return reg;
}

test("I1 exactly the listed channels are registered", () => {
  const reg = register(fakeDeps([]), {});
  assert.deepEqual([...reg.keys()].sort(), [...INVOKE_CHANNELS].sort());
});

test("I2 a request from another frame is refused and its handler does not run", async () => {
  const calls: string[] = [];
  const frame = {};
  const reg = register(fakeDeps(calls), frame);
  for (const [ch, fn] of reg) {
    for (const other of [{}, null, undefined]) {
      await assert.rejects(fn({ senderFrame: other }), IpcRefused, ch);
    }
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await reg.get("state:get")!({ senderFrame: frame }), NO_STATE);
  assert.deepEqual(calls, ["state"]);
});

test("I3 requests without arguments refuse any argument", async () => {
  const calls: string[] = [];
  const frame = {};
  const reg = register(fakeDeps(calls), frame);
  for (const ch of ["state:get", "board:release", "board:attach", "login:get", "claude:scan", "firmware:check"]) {
    for (const extra of ["x", 0, null, undefined, {}, ["/etc/passwd"]]) {
      await assert.rejects(reg.get(ch)!({ senderFrame: frame }, extra), IpcRefused, `${ch} ${String(extra)}`);
    }
  }
  assert.deepEqual(calls, []);
  assert.equal(await reg.get("board:release")!({ senderFrame: frame }), "released");
  await reg.get("board:attach")!({ senderFrame: frame });
  assert.deepEqual(calls, ["release", "attach"]);
});

test("I4 the preload script uses exactly the listed channels and hands out no ipcRenderer", () => {
  const invoked = [...PRELOAD.matchAll(/ipcRenderer\.invoke\(\s*"([^"]+)"/g)].map((m) => m[1]!);
  const listened = [...PRELOAD.matchAll(/listen\(\s*"([^"]+)"/g)].map((m) => m[1]!);
  assert.deepEqual([...new Set(invoked)].sort(), [...INVOKE_CHANNELS].sort());
  assert.deepEqual([...new Set(listened)].sort(), [...EVENT_CHANNELS].sort());
  // Every use of ipcRenderer is one of: invoke("<literal>", on(channel, listener) inside
  // listen(), removeListener(...) inside listen(). No send, sendSync, postMessage, and no
  // channel taken from an argument of an exposed function.
  const uses = [...PRELOAD.matchAll(/ipcRenderer\.(\w+)\(([^,)]*)/g)].map((m) => `${m[1]}(${m[2]!.trim()}`);
  for (const u of uses) {
    assert.ok(/^invoke\("[a-z:]+"$/.test(u) || u === "on(channel" || u === "removeListener(channel", `unexpected: ipcRenderer.${u}`);
  }
  assert.equal([...PRELOAD.matchAll(/exposeInMainWorld\(/g)].length, 1);
  assert.ok(!/exposeInMainWorld\([^)]*ipcRenderer/.test(PRELOAD));
  assert.ok(!/require\((?!"electron"\))/.test(PRELOAD), "preload loads electron only");
});




test("I7 login:set takes exactly one boolean", async () => {
  const calls: string[] = [];
  const frame = {};
  const reg = register(fakeDeps(calls), frame);
  for (const args of [[], ["true"], [1], [null], [{}], [true, false]] as unknown[][]) {
    await assert.rejects(reg.get("login:set")!({ senderFrame: frame }, ...args), IpcRefused, JSON.stringify(args));
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await reg.get("login:set")!({ senderFrame: frame }, true), { available: true, enabled: true });
  assert.deepEqual(calls, ["setLogin true"]);
});

test("I8 claude:plan takes only a listed folder and install / remove; claude:apply only a token", async () => {
  const calls: string[] = [];
  const frame = {};
  const reg = register(fakeDeps(calls), frame);
  const badPlan: unknown[][] = [
    [], ["/home/u/.claude"], ["/home/u/.claude", "install", "x"], ["/home/u/.claude/", "install"], ["/home/u/.claude/../.ssh", "install"],
    ["/home/u/.claude/settings.json", "install"], ["/etc", "install"], ["~/.claude", "install"], [null, "install"], [["/home/u/.claude"], "install"],
    ["/home/u/.claude", "write"], ["/home/u/.claude", ""], ["/home/u/.claude", null], ["/home/u/.claude", { action: "install" }],
  ];
  for (const args of badPlan) await assert.rejects(reg.get("claude:plan")!({ senderFrame: frame }, ...args), IpcRefused, JSON.stringify(args));
  const badApply: unknown[][] = [
    [], [""], ["token"], [null], [1], ["/home/u/.claude"], [{ token: "x" }],
    ["3F2504E0-4F89-41D3-9A0C-0305E82C3301"], ["3f2504e0-4f89-41d3-9a0c-0305e82c3301", "x"], ["3f2504e0-4f89-41d3-9a0c-0305e82c3301\n"],
  ];
  for (const args of badApply) await assert.rejects(reg.get("claude:apply")!({ senderFrame: frame }, ...args), IpcRefused, JSON.stringify(args));
  assert.deepEqual(calls, []);
  await reg.get("claude:plan")!({ senderFrame: frame }, "/home/u/.claude-work", "remove");
  await reg.get("claude:apply")!({ senderFrame: frame }, "3f2504e0-4f89-41d3-9a0c-0305e82c3301");
  assert.deepEqual(calls, ["plan /home/u/.claude-work remove", "apply 3f2504e0-4f89-41d3-9a0c-0305e82c3301"]);
});

test("I9 firmware: check and write only; the write takes nothing from the page", async () => {
  // Contract U2: the page can ask for a write, but names no file, port or address: the main
  // process writes its own image after its own dialog (test/updater.test.ts).
  // Contract U3 (I10): the first install is the same, it takes nothing from the page either.
  assert.deepEqual(INVOKE_CHANNELS.filter((c) => c.startsWith("firmware:")),
    ["firmware:check", "firmware:write", "firmware:install", "firmware:backups", "firmware:restore"]);
  const calls: string[] = [];
  const frame = {};
  const reg = register(fakeDeps(calls), frame);
  for (const ch of ["firmware:write", "firmware:install"]) {
    for (const args of [["/tmp/x.bin"], [0x10000], [{ path: "/dev/cu.x" }], [null], [true]]) {
      await assert.rejects(reg.get(ch)!({ senderFrame: frame }, ...args), IpcRefused, `${ch} ${JSON.stringify(args)}`);
    }
    await assert.rejects(reg.get(ch)!({ senderFrame: {} }), IpcRefused, `${ch}: another frame`);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await reg.get("firmware:write")!({ senderFrame: frame }), { fw: "error", failure: "cancelled", wrote: false });
  assert.deepEqual(await reg.get("firmware:install")!({ senderFrame: frame }), { fw: "error", failure: "cancelled", wrote: false, mode: "install" });
  assert.deepEqual(calls, ["writeFirmware", "installFirmware"]);
  // Without write dependencies (as in U1) the updater never writes or installs.
  const { createUpdater } = await import("../src/main/updater.ts");
  const updater = createUpdater("/nonexistent/smolino-manifest.json", "/nonexistent/firmware.bin");
  assert.deepEqual(await updater.check(null), {
    canWrite: false, block: "check-mode", canInstall: false, installBlock: "check-mode", verdict: { kind: "no-manifest" }, bundled: null, board: null,
  });
  assert.deepEqual(await updater.write(() => {}), { fw: "error", failure: "blocked", wrote: false });
  assert.deepEqual(await updater.install(() => {}), { fw: "error", failure: "blocked", wrote: false, mode: "install" });
  assert.deepEqual(updater.backups(), []);
  assert.deepEqual(await updater.restore("board-backup-20261128-091659.bin", () => {}), { fw: "error", failure: "blocked", wrote: false, mode: "restore" });
});

// Contract R (I11). Pass: firmware:backups takes nothing; firmware:restore takes exactly one
// string that the main process's own listing has. Forbidden: a path, another type, a second
// argument or a name not listed reaching restoreFirmware.
test("I11 restore: one listed backup name, nothing else", async () => {
  const calls: string[] = [];
  const frame = {};
  const reg = register(fakeDeps(calls), frame);
  await assert.rejects(reg.get("firmware:backups")!({ senderFrame: frame }, "x"), IpcRefused);
  assert.deepEqual(await reg.get("firmware:backups")!({ senderFrame: frame }), [LISTED_BACKUP]);
  for (const args of [[], ["../board-backup-20261128-091659.bin"], ["/Volumes/x/board-backup-20261128-091659.bin"],
    ["board-backup-20261128-000000.bin"], [LISTED_BACKUP.name, 1], [{ name: LISTED_BACKUP.name }], [null]]) {
    await assert.rejects(reg.get("firmware:restore")!({ senderFrame: frame }, ...args), IpcRefused, JSON.stringify(args));
  }
  await assert.rejects(reg.get("firmware:restore")!({ senderFrame: {} }, LISTED_BACKUP.name), IpcRefused, "another frame");
  assert.ok(!calls.some((c) => c.startsWith("restore")));
  await reg.get("firmware:restore")!({ senderFrame: frame }, LISTED_BACKUP.name);
  assert.deepEqual(calls.filter((c) => c.startsWith("restore")), [`restore ${LISTED_BACKUP.name}`]);
});




test("I13 (contract I18N C5) lang:set takes exactly one of the five settings", async () => {
  const calls: string[] = [];
  const frame = {};
  const reg = register(fakeDeps(calls), frame);
  for (const bad of [[], ["fr"], ["zh-Hant"], ["KO"], [" ko"], ["auto", "ko"], [null], [1], [{}], [["ko"]], ["../lang"]]) {
    await assert.rejects(reg.get("lang:set")!({ senderFrame: frame }, ...bad), IpcRefused, JSON.stringify(bad));
  }
  assert.deepEqual(calls, []);
  await assert.rejects(reg.get("lang:set")!({ senderFrame: {} }, "ja"), IpcRefused, "another frame");
  assert.deepEqual(calls, []);
  for (const ok of ["auto", "ko", "en", "ja", "zh"]) await reg.get("lang:set")!({ senderFrame: frame }, ok);
  assert.deepEqual(await reg.get("lang:set")!({ senderFrame: frame }, "zh"), { setting: "zh", lang: "zh" });
  assert.deepEqual(calls, ["lang auto", "lang ko", "lang en", "lang ja", "lang zh", "lang zh"]);
});

// Contract F1: registerIpc registers exactly the channels it is given, each with its handler.
// Forbidden: a channel without a handler, or a handler for a channel not listed.
test("I14 registerIpc refuses handlers that are not exactly the listed channels", () => {
  const handlers = createHandlers(fakeDeps([]));
  const ipc = { handle: () => {} } as any;
  const { "lang:set": _gone, ...missing } = handlers;
  assert.throws(() => registerIpc(ipc, missing, () => true));
  assert.throws(() => registerIpc(ipc, { ...handlers, "pets:list": () => null }, () => true));
  assert.throws(() => registerIpc(ipc, handlers, () => true, [...INVOKE_CHANNELS, "pets:list"]));
  registerIpc(ipc, handlers, () => true);
});
