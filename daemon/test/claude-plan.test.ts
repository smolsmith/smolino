// plan.ts (P4 step 7): what an install or a removal changes in a Claude Code settings file.
// Pass: only smolino's entries change; entries pasted by hand are recognised ("installed"
// when equal, "update" otherwise); an install is the same done twice; a removal after an
// install gives back the file as it was.
// Forbidden: another tool's hook or a foreign status line changed, removed, reordered or
// duplicated; a second copy of a smolino entry; a status line that is not ours replaced;
// anything written for a file whose shape is not understood.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  HOOK_EVENTS, commandWords, inspect, isOurHook, isOurStatusLine, nodeInUse, ourScriptPaths, plan, sameForeign, wantedEntries,
  type CommandSource, type PlanResult,
} from "../src/claude/plan.ts";
import { HOOK_EVENTS as ADAPTER_EVENTS, NOTIFY_TYPES } from "../src/adapters/claude-code.ts";
import { HOOK, OLD_EVENTS, OUR_EVENTS, SRC, STATUSLINE, countOurs, notOurs, settings, text } from "./claude-fixtures.ts";
import { setLang } from "../src/i18n/index.ts";

// Contract I18N: these tests check the Korean messages.
setLang("ko");

type Ok = Extract<PlanResult, { ok: true }>;
function ok(r: PlanResult): Ok {
  assert.ok(r.ok, r.ok ? "" : `refused: ${r.problem}`);
  return r as Ok;
}
const parse = (r: Ok): any => JSON.parse(r.newText!);
const kinds = (r: Ok): Record<string, number> => {
  const n: Record<string, number> = {};
  for (const c of r.changes) n[c.kind] = (n[c.kind] ?? 0) + 1;
  return n;
};

test("C1 the entries equal the hand-paste snippets (events, matchers, command form)", () => {
  const dir = join(import.meta.dirname, "..", "hooks");
  const fill = (s: string): any => JSON.parse(s.replaceAll("<NODE>", "/N/node").replaceAll("<SMOLINO>", "/S"));
  const hooks = fill(readFileSync(join(dir, "user-settings.snippet.json"), "utf8")).hooks;
  const sl = fill(readFileSync(join(dir, "statusline.snippet.json"), "utf8")).statusLine;
  const w = wantedEntries({ runtime: { kind: "node", node: "/N/node" }, root: "/S" });
  assert.deepEqual(Object.keys(hooks), HOOK_EVENTS.map((e) => e.event));
  assert.deepEqual(Object.fromEntries(w.hooks.map((h) => [h.event, [{ matcher: h.matcher, hooks: [h.hook] }]])), hooks);
  assert.deepEqual(w.statusLine, sl);
  assert.deepEqual(OUR_EVENTS, HOOK_EVENTS.map((e) => [e.event, e.matcher]));
});

test("C2 install next to another tool's hooks, twice, then remove: back to the first file", () => {
  const before = settings();
  const t0 = text(before);
  const r = ok(plan(t0, SRC, "install"));
  assert.deepEqual([r.before.hooks, r.before.statusLine, r.before.ourHooks, r.before.otherHooks], ["absent", "none", 0, 17]);
  assert.deepEqual(kinds(r), { "add-hook": 15, "set-statusline": 1 });
  assert.equal(r.reformats, false);
  const after = parse(r);
  assert.deepEqual(notOurs(after), notOurs(before));
  assert.equal(countOurs(after), 15);
  for (const [event, matcher] of OUR_EVENTS) {
    assert.deepEqual(after.hooks[event].at(-1), { matcher, hooks: [HOOK(event)] }, `${event}: ours is last, in its own group`);
    assert.deepEqual(after.hooks[event][0], (before.hooks as any)[event][0], `${event}: the other tool's group is first, unchanged`);
  }
  assert.deepEqual(after.statusLine, STATUSLINE());
  assert.deepEqual(Object.keys(after), ["model", "hooks", "enabledPlugins", "theme", "statusLine"]);

  const again = ok(plan(r.newText, SRC, "install"));
  assert.deepEqual([again.changes, again.newText], [[], null]);
  assert.deepEqual([again.before.hooks, again.before.statusLine], ["installed", "installed"]);

  const removed = ok(plan(r.newText, SRC, "remove"));
  assert.deepEqual(kinds(removed), { "remove-hook": 15, "remove-statusline": 1 });
  assert.equal(removed.newText, t0);
});

test("C3 entries pasted by hand, same node and folder: installed, an install changes nothing", () => {
  const pasted = settings({ ours: "pasted" });
  const r = ok(plan(text(pasted), SRC, "install"));
  assert.deepEqual([r.before.hooks, r.before.statusLine, r.before.ourHooks], ["installed", "installed", 15]);
  assert.deepEqual([r.changes, r.newText], [[], null]);

  const removed = ok(plan(text(pasted), SRC, "remove"));
  assert.deepEqual(kinds(removed), { "remove-hook": 15, "remove-statusline": 1 });
  assert.equal(removed.newText, text(settings()), "the pasted entries are gone, the other tool's file is left");
});

test("C4 pasted with another node or folder: update = old out, new in, no second copy", () => {
  for (const o of [{ node: "/usr/local/bin/node" }, { root: "/old/place/smolino" }]) {
    const pasted = settings({ ours: "pasted", ...o });
    const r = ok(plan(text(pasted), SRC, "install"));
    assert.deepEqual([r.before.hooks, r.before.statusLine], ["update", "update"]);
    assert.deepEqual(kinds(r), { "remove-hook": 15, "add-hook": 15, "remove-statusline": 1, "set-statusline": 1 });
    const after = parse(r);
    assert.equal(countOurs(after), 15);
    assert.deepEqual(notOurs(after), notOurs(pasted));
    assert.deepEqual(Object.keys(after), Object.keys(pasted), "statusLine keeps its place");
    assert.deepEqual(after, settings({ ours: "pasted" }));
    assert.deepEqual([r.after.hooks, r.after.statusLine], ["installed", "installed"]);
  }
});

test("C5 a status line that is not ours is never touched", () => {
  for (const ours of ["none", "pasted"] as const) {
    const s = settings({ ours, statusLine: "other" });
    const r = ok(plan(text(s), SRC, "install"));
    assert.equal(r.before.statusLine, "other");
    assert.equal(r.after.statusLine, "other");
    assert.ok(r.changes.every((c) => c.kind === "add-hook"));
    if (r.newText !== null) assert.deepEqual(parse(r).statusLine, s.statusLine);
    const removed = ok(plan(text(settings({ ours: "pasted", statusLine: "other" })), SRC, "remove"));
    assert.deepEqual(parse(removed).statusLine, s.statusLine);
    assert.ok(removed.changes.every((c) => c.kind === "remove-hook"));
  }
});

test("C6 shared groups, second copies and strays: only ours leave, each wanted entry stays once", () => {
  const s: any = settings({ ours: "pasted" });
  s.hooks.Stop[0].hooks.push(HOOK("Stop"));                        // a second copy inside the other tool's group
  s.hooks.PreToolUse.push({ matcher: "Bash", hooks: [HOOK("PreToolUse")] });   // ours under another matcher
  s.hooks.PostToolBatch.push({ matcher: "", hooks: [HOOK("PostToolBatch")] }); // an event we do not use
  s.hooks.SessionEnd.push({ matcher: "", hooks: [HOOK("SessionEnd")] });       // a second copy in its own group
  const r = ok(plan(text(s), SRC, "install"));
  assert.equal(r.before.hooks, "update");
  assert.equal(r.before.ourHooks, 19);
  assert.deepEqual(kinds(r), { "remove-hook": 4 });
  const after = parse(r);
  assert.equal(countOurs(after), 15);
  assert.deepEqual(notOurs(after), notOurs(s));
  // Of two equal copies the first one found stays: here the one inside the other tool's group.
  assert.equal(after.hooks.Stop.length, 1);
  assert.deepEqual(after.hooks.Stop[0].hooks, [(s.hooks.Stop[0].hooks as unknown[])[0], HOOK("Stop")]);
  assert.deepEqual(after.hooks.PreToolUse, settings({ ours: "pasted" }).hooks!["PreToolUse" as never]);
  assert.deepEqual(after.hooks.PostToolBatch, settings().hooks!["PostToolBatch" as never]);
  assert.equal(after.hooks.SessionEnd.length, 2);
  assert.equal(inspect(after, wantedEntries(SRC)).hooks, "installed");

  const removed = ok(plan(text(s), SRC, "remove"));
  assert.equal(kinds(removed)["remove-hook"], 19);
  assert.deepEqual(parse(removed), settings());
});

test("C7 a file whose shape is not understood is refused; odd entries of others are left alone", () => {
  const refused = (t: string, action: "install" | "remove" = "install"): string => {
    const r = plan(t, SRC, action);
    return r.ok ? "ok" : r.problem;
  };
  assert.equal(refused("{ not json"), "not-json");
  assert.equal(refused("﻿{}"), "not-json");
  assert.equal(refused("// comment\n{}"), "not-json");
  assert.equal(refused("[]"), "not-an-object");
  assert.equal(refused("null"), "not-an-object");
  assert.equal(refused('"x"', "remove"), "not-an-object");
  assert.equal(refused(text({ hooks: [] })), "hooks-shape");
  assert.equal(refused(text({ hooks: "x" })), "hooks-shape");
  assert.equal(refused(text({ hooks: { Stop: {} } })), "hooks-shape");
  assert.equal(refused(text({ hooks: { Stop: "x", Elicitation: 5 } })), "hooks-shape");

  // Shapes of others that hold no entry of ours: passed over, kept as they are.
  // (UserPromptExpansion and PostToolBatch: two events smolino registers nothing for.)
  const odd: any = { hooks: { UserPromptExpansion: 5, PostToolBatch: ["text", { matcher: "", hooks: { not: "a list" } }, null], Stop: [] }, statusLine: 7 };
  const r = ok(plan(text(odd), SRC, "install"));
  const after = parse(r);
  assert.deepEqual([after.hooks.UserPromptExpansion, after.hooks.PostToolBatch, after.statusLine], [5, odd.hooks.PostToolBatch, 7]);
  // The same odd shape under an event smolino does register for cannot be added to: refused.
  assert.equal(refused(text({ hooks: { Elicitation: 5 } })), "hooks-shape");
  assert.equal(countOurs(after), 15);
  // Known limit: the Stop list was empty before the install; the removal empties it again
  // and cannot tell that it was there, so it drops it. Nothing of anyone's is lost.
  const { Stop: _emptyBefore, ...otherLists } = odd.hooks;
  assert.deepEqual(parse(ok(plan(r.newText, SRC, "remove"))), { ...odd, hooks: otherLists });
  // Removal does not need to add anything, so it works where an install is refused.
  const bad = { hooks: { Stop: "x", SessionEnd: [{ matcher: "", hooks: [HOOK("SessionEnd")] }] } };
  assert.equal(refused(text(bad)), "hooks-shape");
  assert.deepEqual(parse(ok(plan(text(bad), SRC, "remove"))), { hooks: { Stop: "x" } });
});

test("C8 removal drops only the lists it emptied itself", () => {
  const only: any = { theme: "dark", hooks: Object.fromEntries(OUR_EVENTS.map(([e, m]) => [e, [{ matcher: m, hooks: [HOOK(e)] }]])), statusLine: STATUSLINE() };
  assert.deepEqual(parse(ok(plan(text(only), SRC, "remove"))), { theme: "dark" });
  const withEmpty: any = { hooks: { PreCompact: [], Stop: [{ matcher: "", hooks: [HOOK("Stop")] }], Other: [{ matcher: "", hooks: [] }] } };
  assert.deepEqual(parse(ok(plan(text(withEmpty), SRC, "remove"))), { hooks: { PreCompact: [], Other: [{ matcher: "", hooks: [] }] } });
  const none = ok(plan(text(settings()), SRC, "remove"));
  assert.deepEqual([none.changes, none.newText], [[], null]);
  assert.deepEqual([ok(plan(null, SRC, "remove")).newText, ok(plan("{}", SRC, "remove")).newText], [null, null]);
});

test("C9 the text: indent and final newline kept, spacing changes reported, no file -> a new one", () => {
  const s = settings();
  for (const indent of [2, 4, "\t"] as const) {
    const r = ok(plan(text(s, indent), SRC, "install"));
    assert.equal(r.reformats, false);
    assert.equal(r.newText, text(parse(r), indent));
    assert.equal(ok(plan(r.newText, SRC, "remove")).newText, text(s, indent));
  }
  const noNewline = JSON.stringify(s, null, 2);
  assert.ok(!ok(plan(noNewline, SRC, "install")).newText!.endsWith("\n"));
  const compact = JSON.stringify(s);
  const r = ok(plan(compact, SRC, "install"));
  assert.equal(r.reformats, true);
  assert.deepEqual(notOurs(parse(r)), notOurs(s));

  const fresh = ok(plan(null, SRC, "install"));
  assert.deepEqual(kinds(fresh), { "add-hook": 15, "set-statusline": 1 });
  assert.deepEqual(Object.keys(parse(fresh)), ["hooks", "statusLine"]);
  assert.ok(fresh.newText!.endsWith("\n"));
});

test("C10 commands: node and electron forms, unusable paths refused, recognition by script path", () => {
  const node = wantedEntries(SRC);
  assert.equal(node.hooks[0]!.hook.command, '"/opt/tools/bin/node" "/work/smolino/daemon/src/hook.ts" SessionStart');
  const el: CommandSource = { runtime: { kind: "electron", exe: "/Applications/smolino.app/Contents/MacOS/smolino" }, root: "/Applications/smolino.app/Contents/Resources/" };
  const packed = wantedEntries(el);
  assert.equal(packed.hooks.find((h) => h.event === "Stop")!.hook.command,
    'ELECTRON_RUN_AS_NODE=1 "/Applications/smolino.app/Contents/MacOS/smolino" "/Applications/smolino.app/Contents/Resources/daemon/src/hook.ts" Stop');
  assert.equal(packed.statusLine.command,
    'ELECTRON_RUN_AS_NODE=1 "/Applications/smolino.app/Contents/MacOS/smolino" "/Applications/smolino.app/Contents/Resources/daemon/src/statusline.ts"');
  assert.ok(packed.hooks.every((h) => isOurHook(h.hook)) && isOurStatusLine(packed.statusLine));
  // An app-installed set over a hand-pasted one: update, and back.
  const r = ok(plan(text(settings({ ours: "pasted" })), el, "install"));
  assert.deepEqual([r.before.hooks, countOurs(parse(r))], ["update", 15]);

  for (const bad of ['/a"b/node', "/a$HOME/node", "/a`id`/node", "/a\\b/node", "relative/node", "/a\nb"]) {
    assert.deepEqual(plan("{}", { runtime: { kind: "node", node: bad }, root: "/r" }, "install"), { ok: false, problem: "bad-path" }, bad);
    assert.deepEqual(plan("{}", { runtime: { kind: "node", node: "/n" }, root: bad }, "install"), { ok: false, problem: "bad-path" }, bad);
  }
  assert.ok(ok(plan("{}", { runtime: { kind: "node", node: "/n" }, root: "/with space/and 한글" }, "install")).newText!.includes("/with space/and 한글/daemon/src/hook.ts"));

  assert.deepEqual(commandWords(`"/a b/node"  '/c d/x.ts' Stop ""`), ["/a b/node", "/c d/x.ts", "Stop", ""]);
  const cmd = (command: unknown, type = "command"): unknown => ({ type, command });
  for (const yes of ['node /x/daemon/src/hook.ts Stop', '"/n" "/x y/daemon/src/hook.ts"', "daemon/src/hook.ts", "FOO=1 '/n' /r/daemon/src/hook.ts A"]) {
    assert.equal(isOurHook(cmd(yes)), true, yes);
  }
  // Another tool's script with the same file name, or a name that only ends like ours.
  for (const no of [
    "node /apps/other/hook.ts Stop", '"/n" "/apps/other/src/hook.ts"', "node hook.ts", "node /x/src/hook.ts", "node myhook.ts",
    "node /x/daemon/src/myhook.ts", "node /x/daemon/srcx/hook.ts", "node /x/notdaemon/src/hook.ts", "node xdaemon/src/hook.ts",
    "node /x/daemon/src/hook.ts/other.js", "node /x/daemon/src/sub/hook.ts", "node /x/DAEMON/src/hook.ts",
  ]) {
    assert.equal(isOurHook(cmd(no)), false, no);
  }
  for (const no of ["node /apps/other/statusline.ts", "node mystatusline.ts", "node /x/daemon/src/xstatusline.ts", "node /x/other/src/statusline.ts"]) {
    assert.equal(isOurStatusLine(cmd(no)), false, no);
  }
  // In a file: such entries are counted as another tool's and stay through install and remove.
  const others = { hooks: { Stop: [{ matcher: "", hooks: [cmd("node /apps/other/hook.ts Stop"), cmd("node myhook.ts")] }] }, statusLine: cmd("node /apps/other/statusline.ts") };
  const inst = ok(plan(text(others), SRC, "install"));
  assert.deepEqual([inst.before.ourHooks, inst.before.otherHooks, inst.before.statusLine], [0, 2, "other"]);
  assert.deepEqual(parse(inst).hooks.Stop[0], others.hooks.Stop[0]);
  assert.deepEqual(parse(ok(plan(inst.newText, SRC, "remove"))), others);
  for (const no of ['node /x/daemon/src/hook.ts.bak', 'node /x/my-daemon/src/hook.ts', 'echo "about daemon/src/hook.ts here"', "node /x/daemon/src/statusline.ts", "", 'node /x/daemon/src/hook.tsx']) {
    assert.equal(isOurHook(cmd(no)), false, no);
  }
  assert.equal(isOurHook(cmd("node /x/daemon/src/hook.ts", "http")), false);
  assert.equal(isOurHook(cmd(["node", "/x/daemon/src/hook.ts"])), false);
  assert.equal(isOurHook(null), false);
  assert.equal(isOurStatusLine(cmd("node /x/daemon/src/statusline.ts")), true);
  assert.equal(isOurStatusLine(cmd("node /x/daemon/src/hook.ts")), false);
});

test("C11 many made-up files: install then remove never changes what is not ours", () => {
  let seed = 20261115;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const events = ["SessionStart", "Stop", "PreToolUse", "Notification", "SubagentStop", "PreCompact", "SessionEnd", "Other"];
  for (let i = 0; i < 300; i++) {
    const hooks: Record<string, unknown[]> = {};
    for (const e of events) {
      if (rnd(3) === 0) continue;
      const groups: unknown[] = [];
      for (let g = rnd(4); g > 0; g--) {
        const hs: unknown[] = [];
        for (let h = rnd(4); h > 0; h--) {
          const k = rnd(5);
          hs.push(k === 0 ? HOOK(e) : k === 1 ? HOOK(e, "/other/node") : k === 2 ? { type: "http", url: `http://127.0.0.1:9/${i}` }
            : { type: "command", command: `/tool/${rnd(9)}/run.sh ${e}`, timeout: rnd(60) });
        }
        groups.push({ matcher: ["", "Bash", "permission_prompt"][rnd(3)], hooks: hs });
      }
      hooks[e] = groups;
    }
    const sl = [undefined, STATUSLINE(), STATUSLINE("/other/node"), { type: "command", command: "/tool/sl.sh" }][rnd(4)];
    const s: any = { a: i, ...(rnd(4) === 0 ? {} : { hooks }), ...(sl === undefined ? {} : { statusLine: sl }), z: [1, { y: null }] };
    const t = text(s);

    const inst = ok(plan(t, SRC, "install"));
    const after = inst.newText === null ? s : parse(inst);
    assert.deepEqual(notOurs(after), notOurs(s), `install ${i}`);
    assert.equal(countOurs(after), 15, `install ${i}`);
    assert.equal(sameForeign(s, after), true);
    assert.equal(inspect(after, wantedEntries(SRC)).hooks, "installed");
    const twice = ok(plan(inst.newText ?? t, SRC, "install"));
    assert.equal(twice.newText, null, `install twice ${i}`);

    const rem = ok(plan(inst.newText ?? t, SRC, "remove"));
    const gone = rem.newText === null ? after : parse(rem);
    assert.deepEqual(notOurs(gone), notOurs(s), `remove ${i}`);
    assert.equal(countOurs(gone), 0, `remove ${i}`);
    assert.equal(isOurStatusLine(gone.statusLine), false);
  }
});

test("C12 keys with special names are data like any other", () => {
  const t = '{\n  "__proto__": { "x": 1 },\n  "constructor": "c",\n  "10": 1,\n  "2": 2,\n  "hooks": { "toString": [] }\n}\n';
  const r = ok(plan(t, SRC, "install"));
  const after = parse(r);
  assert.deepEqual(Object.getOwnPropertyDescriptor(after, "__proto__")?.value, { x: 1 });
  assert.equal(after.constructor, "c");
  assert.deepEqual(after.hooks.toString, []);
  assert.equal(countOurs(after), 15);
  assert.deepEqual(notOurs(parse(ok(plan(r.newText, SRC, "remove")))), notOurs(JSON.parse(t)));
});

test("C13 the node the existing entries use: one absolute path shared by all, else none", () => {
  assert.equal(nodeInUse(text(settings({ ours: "pasted", node: "/usr/local/bin/node" }))), "/usr/local/bin/node");
  assert.equal(nodeInUse(text(settings())), undefined);
  assert.equal(nodeInUse(null), undefined);
  assert.equal(nodeInUse("{ nope"), undefined);
  const mixed: any = settings({ ours: "pasted" });
  mixed.statusLine = STATUSLINE("/other/node");
  assert.equal(nodeInUse(text(mixed)), undefined);
  const packed = plan("{}", { runtime: { kind: "electron", exe: "/A/app" }, root: "/R" }, "install");
  assert.ok(packed.ok);
  assert.equal(nodeInUse(packed.newText), undefined, "ELECTRON_RUN_AS_NODE=1 ... is not a node path");
  assert.equal(nodeInUse(text({ statusLine: { type: "command", command: "node /x/daemon/src/statusline.ts" } })), undefined, "relative");
});

// ---------------------------------------------------------------- contract H step 6
test("C12 an install made with the older nine-event list is 'update': old out, fifteen in, others untouched", () => {
  const before: any = settings();                       // the other tool's 17 events
  for (const [event, matcher] of OLD_EVENTS) before.hooks[event].push({ matcher, hooks: [HOOK(event)] });
  before.statusLine = STATUSLINE();
  const r = ok(plan(text(before), SRC, "install"));
  assert.deepEqual([r.before.hooks, r.before.statusLine, r.before.ourHooks, r.before.otherHooks], ["update", "installed", 9, 17]);
  // Eight old entries are exactly what is wanted now and stay; the old Notification entry
  // (matcher permission_prompt) goes; that one and the six new events come in.
  assert.deepEqual(kinds(r), { "remove-hook": 1, "add-hook": 7 });
  assert.deepEqual(r.changes.filter((c) => c.kind === "remove-hook").map((c: any) => [c.event, c.matcher]), [["Notification", "permission_prompt"]]);
  assert.deepEqual(r.changes.filter((c) => c.kind === "add-hook").map((c: any) => c.event).sort(),
    ["Elicitation", "Notification", "PermissionRequest", "PostCompact", "PreCompact", "SubagentStart", "SubagentStop"]);
  const after = parse(r);
  assert.equal(countOurs(after), 15);
  assert.deepEqual(notOurs(after), notOurs(before), "the other tool's hooks, its http PermissionRequest hook included");
  assert.equal(inspect(after, wantedEntries(SRC)).hooks, "installed");
  // The other tool's blocking http hook and ours sit side by side under PermissionRequest.
  assert.deepEqual(after.hooks.PermissionRequest.map((g: any) => g.hooks[0].type), ["http", "command"]);
  assert.equal(after.hooks.PermissionRequest[1].hooks[0].async, true, "ours is async: it cannot decide");
  // A second install changes nothing; a removal gives the other tool's file back.
  assert.deepEqual(kinds(ok(plan(text(after), SRC, "install"))), {});
  assert.deepEqual(parse(ok(plan(text(after), SRC, "remove"))), settings());
});

test("C13 the Notification matcher lists exactly the types the adapter reads", () => {
  const matcher = HOOK_EVENTS.find((e) => e.event === "Notification")!.matcher;
  assert.deepEqual(matcher.split("|").sort(), ["permission_prompt", ...NOTIFY_TYPES].sort());
  // Every registered event is one the adapter maps, and the other way round.
  assert.deepEqual(HOOK_EVENTS.map((e) => e.event).sort(), [...ADAPTER_EVENTS].sort());
  // Every entry is async with a timeout: a status hook can neither block nor decide.
  for (const h of wantedEntries(SRC).hooks) assert.deepEqual([h.hook.async, h.hook.type], [true, "command"], h.event);
});

// ---------------------------------------------------------------- contract U4 S3
test("C14 bundled scripts: the packaged form installs smolino-*.mjs; both forms are ours and either replaces or removes the other", () => {
  const BUNDLE: CommandSource = { runtime: { kind: "electron", exe: "/A/smolino.app/Contents/MacOS/smolino" }, root: "/A/smolino.app/Contents/Resources", scripts: "bundle" };
  const w = wantedEntries(BUNDLE);
  assert.equal(w.hooks.find((h) => h.event === "Stop")!.hook.command,
    'ELECTRON_RUN_AS_NODE=1 "/A/smolino.app/Contents/MacOS/smolino" "/A/smolino.app/Contents/Resources/smolino-hook.mjs" Stop');
  assert.equal(w.statusLine.command,
    'ELECTRON_RUN_AS_NODE=1 "/A/smolino.app/Contents/MacOS/smolino" "/A/smolino.app/Contents/Resources/smolino-statusline.mjs"');
  assert.ok(w.hooks.every((h) => isOurHook(h.hook)) && isOurStatusLine(w.statusLine));
  // "source" is the default: the same commands as before S3.
  assert.deepEqual(wantedEntries({ ...SRC, scripts: "source" }), wantedEntries(SRC));

  // Development install -> packaged install: "update", the old entries out, none left twice.
  const dev = ok(plan(text(settings()), SRC, "install"));
  const packed = ok(plan(dev.newText, BUNDLE, "install"));
  assert.deepEqual([packed.before.hooks, packed.before.statusLine, packed.before.ourHooks], ["update", "update", 15]);
  const again = ok(plan(packed.newText, BUNDLE, "install"));
  assert.deepEqual([again.before.hooks, again.before.statusLine, again.before.ourHooks, again.changes.length], ["installed", "installed", 15, 0]);
  assert.equal(packed.newText!.split("smolino-hook.mjs").length - 1, 15);
  assert.ok(!packed.newText!.includes("daemon/src/hook.ts") && !packed.newText!.includes("daemon/src/statusline.ts"));
  // And back; and a removal from either side takes out both forms, others stay as they were.
  const back = ok(plan(packed.newText, SRC, "install"));
  assert.ok(!back.newText!.includes("smolino-hook.mjs") && !back.newText!.includes("smolino-statusline.mjs"));
  assert.deepEqual(parse(ok(plan(packed.newText, SRC, "remove"))), settings());
  assert.deepEqual(parse(ok(plan(back.newText, BUNDLE, "remove"))), settings());

  const cmd = (command: string): unknown => ({ type: "command", command });
  for (const yes of ["node /x/smolino-hook.mjs Stop", '"/e" "/x y/smolino-hook.mjs"', "smolino-hook.mjs"]) assert.equal(isOurHook(cmd(yes)), true, yes);
  for (const no of ["node /x/notsmolino-hook.mjs", "node /x/smolino-hook.mjs.bak", "node /x/smolino-hook.js", "node /x/smolino-hook.mjs/other.js",
                    "node /x/smolino-statusline.mjs", "node /x/SMOLINO-HOOK.mjs"]) assert.equal(isOurHook(cmd(no)), false, no);
  assert.equal(isOurStatusLine(cmd("node /x/smolino-statusline.mjs")), true);
  for (const no of ["node /x/smolino-hook.mjs", "node /x/my-smolino-statusline.mjs"]) assert.equal(isOurStatusLine(cmd(no)), false, no);
});

// Contract F1 (docs/decisions/0012, 2026-12-06 dist-reviewer note 2): the free app and the paid
// app, both packaged, name their own executables and Resources folders (the free one's path has
// spaces and a hyphen, 2026-12-07 names). Pass: the entries of either are ours; installing from the other is an "update" that
// leaves every entry pointing at the one installed last, none twice; a removal from either takes
// out both. Forbidden: entries of both apps side by side, or one left after a removal.
test("C15 the free and the paid app: the last install owns the entries, a removal from either takes both", () => {
  const app = (name: string): CommandSource => ({
    runtime: { kind: "electron", exe: `/Applications/${name}.app/Contents/MacOS/${name}` },
    root: `/Applications/${name}.app/Contents/Resources`, scripts: "bundle",
  });
  const FREE = app("Smolino - free"), PRO = app("Smolino");
  assert.equal(wantedEntries(PRO).hooks.find((h) => h.event === "Stop")!.hook.command,
    'ELECTRON_RUN_AS_NODE=1 "/Applications/Smolino.app/Contents/MacOS/Smolino" "/Applications/Smolino.app/Contents/Resources/smolino-hook.mjs" Stop');
  assert.equal(wantedEntries(FREE).hooks.find((h) => h.event === "Stop")!.hook.command,
    'ELECTRON_RUN_AS_NODE=1 "/Applications/Smolino - free.app/Contents/MacOS/Smolino - free" "/Applications/Smolino - free.app/Contents/Resources/smolino-hook.mjs" Stop');
  assert.ok(wantedEntries(PRO).hooks.every((h) => isOurHook(h.hook)) && isOurStatusLine(wantedEntries(PRO).statusLine));
  for (const [first, second] of [[FREE, PRO], [PRO, FREE]] as const) {
    const one = ok(plan(text(settings()), first, "install"));
    const two = ok(plan(one.newText, second, "install"));
    assert.deepEqual([two.before.hooks, two.before.statusLine, two.before.ourHooks], ["update", "update", 15]);
    const after = two.newText!;
    const exe = (s: CommandSource): string => (s.runtime.kind === "electron" ? s.runtime.exe : "");
    // The settings file is JSON: a command's quotes are written \" there.
    assert.equal(after.split(`\\"${exe(second)}\\"`).length - 1, 16, "15 hooks and the status line name the last app");
    assert.ok(!after.includes(`\\"${exe(first)}\\"`), "nothing names the first app any more");
    assert.deepEqual([ok(plan(after, second, "install")).changes.length, ok(plan(after, first, "install")).before.hooks], [0, "update"]);
    for (const from of [FREE, PRO]) assert.deepEqual(parse(ok(plan(after, from, "remove"))), settings());
  }
});

// Contract CR (2026-12-09): the script files that smolino's entries run, for the app's start
// check. Pass: both forms, hooks and status line, each path once, sorted; another tool's paths
// and relative paths are not listed. Forbidden: a path of an entry that is not ours.
test("C16 the script paths smolino's entries run: ours only, absolute only", () => {
  assert.deepEqual(ourScriptPaths(text(settings({ ours: "pasted" }))),
    ["/work/smolino/daemon/src/hook.ts", "/work/smolino/daemon/src/statusline.ts"]);
  assert.deepEqual(ourScriptPaths(text(settings())), [], "another tool's hooks only");
  assert.deepEqual(ourScriptPaths(text(settings({ statusLine: "other" }))), [], "a status line that is not ours");
  for (const none of [null, "{ nope", "[]", "{}"]) assert.deepEqual(ourScriptPaths(none), [], String(none));
  // The packaged form of the 2026-12-08 rename: the old lowercase app the settings still name.
  const OLD: CommandSource = {
    runtime: { kind: "electron", exe: "/Applications/smolino.app/Contents/MacOS/smolino" },
    root: "/Applications/smolino.app/Contents/Resources", scripts: "bundle",
  };
  assert.deepEqual(ourScriptPaths(ok(plan(text(settings()), OLD, "install")).newText),
    ["/Applications/smolino.app/Contents/Resources/smolino-hook.mjs", "/Applications/smolino.app/Contents/Resources/smolino-statusline.mjs"]);
  // A hook and a status line from two places: both listed. A relative one is not.
  const mixed = settings({ ours: "pasted" }) as any;
  mixed.statusLine = STATUSLINE("/opt/tools/bin/node", "/elsewhere");
  mixed.hooks.Stop.push({ matcher: "", hooks: [{ type: "command", command: "node daemon/src/hook.ts Stop" }] });
  assert.deepEqual(ourScriptPaths(text(mixed)), ["/elsewhere/daemon/src/statusline.ts", "/work/smolino/daemon/src/hook.ts"]);
});
