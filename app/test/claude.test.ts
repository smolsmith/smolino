// The app's Claude Code connection (P4 step 7): scan, plan, confirm, write.
// Every file is under one temporary "home"; the real home folder is never looked at
// (configFolders gets the temporary home and an empty environment).
// Pass: scan and plan change nothing on disk; a write happens only for the plan last shown,
// only once, only after the confirm answer is yes, and only if the file is still the same.
// Forbidden: a write without a confirm call or after a "no"; a write for an old or made-up
// token or a folder that was not listed; a second write with the same token; any file
// outside the temporary home.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { SRC, countOurs, notOurs, settings, text } from "../../daemon/test/claude-fixtures.ts";
import { ClaudeConnect } from "../src/main/claude.ts";

const root = mkdtempSync(join(tmpdir(), "smolino-app-claude-"));
after(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
function home(folders: Record<string, string | null>): string {
  const h = join(root, `home${n++}`);
  mkdirSync(h);
  for (const [name, content] of Object.entries(folders)) {
    mkdirSync(join(h, name));
    if (content !== null) writeFileSync(join(h, name, "settings.json"), content);
  }
  return h;
}
// Every file under `dir` with its bytes and modification time.
function snapshot(dir: string): string {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(`${p} ${statSync(p).mtimeMs} ${e.isFile() ? readFileSync(p, "hex") : "link"}`);
    }
  };
  walk(dir);
  return out.join("\n");
}
function connect(h: string, answer: boolean | (() => boolean) = true) {
  const asked: { file: string; action: string; adds: number; removes: number }[] = [];
  const c = new ClaudeConnect({
    source: () => SRC, env: {}, home: h,
    confirm: async (q) => { asked.push(q); return typeof answer === "function" ? answer() : answer; },
  });
  return { c, asked };
}

test("K1 scan: each folder's state, nothing changed on disk", () => {
  const h = home({
    ".claude": text(settings({ ours: "pasted" })),
    ".claude-other": text(settings({ statusLine: "other" })),
    ".claude-old": text(settings({ ours: "pasted", root: "/old/smolino" })),
    ".claude-broken": "{ not json",
    ".claude-none": null,
  });
  mkdirSync(join(h, ".claude-none", "projects"));
  mkdirSync(join(h, ".claude-link"));
  symlinkSync(join(h, ".claude", "settings.json"), join(h, ".claude-link", "settings.json"));
  const before = snapshot(h);
  const { c, asked } = connect(h);
  const s = c.scan();
  const by = Object.fromEntries(s.folders.map((f) => [f.dir.slice(h.length + 1), f]));
  assert.deepEqual(Object.keys(by), [".claude", ".claude-broken", ".claude-link", ".claude-none", ".claude-old", ".claude-other"]);
  const brief = (name: string): unknown => { const { dir, file, source, runtime, ...rest } = by[name]! as any; return rest; };
  assert.deepEqual((by[".claude"] as any).runtime, { kind: "node", path: "/opt/tools/bin/node" });
  assert.deepEqual(brief(".claude"), { state: "ok", hooks: "installed", statusLine: "installed", ourHooks: 15, otherHooks: 17 });
  assert.deepEqual(brief(".claude-other"), { state: "ok", hooks: "absent", statusLine: "other", ourHooks: 0, otherHooks: 17 });
  assert.deepEqual(brief(".claude-old"), { state: "ok", hooks: "update", statusLine: "update", ourHooks: 15, otherHooks: 17 });
  assert.deepEqual(brief(".claude-broken"), { state: "problem", problem: "not-json" });
  assert.deepEqual(brief(".claude-link"), { state: "problem", problem: "link" });
  assert.deepEqual(brief(".claude-none"), { state: "no-file", hooks: "absent", statusLine: "none", ourHooks: 0, otherHooks: 0 });
  assert.equal(by[".claude"]!.file, join(h, ".claude", "settings.json"));
  assert.deepEqual([by[".claude"]!.source, by[".claude-old"]!.source], ["default", "scan"]);
  assert.equal(snapshot(h), before);
  assert.deepEqual(asked, []);
});

test("K2 plan: only for a listed folder, read only, a token only when there is something to write", () => {
  const h = home({ ".claude": text(settings({ ours: "pasted" })), ".claude-b": text(settings()) });
  const { c } = connect(h);
  assert.deepEqual(c.plan(join(h, ".claude-b"), "install"), { ok: false, problem: "not-listed" }, "before any scan");
  c.scan();
  const before = snapshot(h);
  for (const bad of [h, join(h, ".claude-b", ""), join(h, ".claude-b", ".."), join(h, ".claude-b") + "/", "/etc", ""]) {
    if (bad === join(h, ".claude-b")) continue;
    assert.deepEqual(c.plan(bad, "install"), { ok: false, problem: "not-listed" }, bad);
  }
  const nothing = c.plan(join(h, ".claude"), "install");
  assert.ok(nothing.ok && nothing.token === null && nothing.changes.length === 0);
  const p = c.plan(join(h, ".claude-b"), "install");
  assert.ok(p.ok && p.token !== null);
  assert.equal(p.file, join(h, ".claude-b", "settings.json"));
  assert.deepEqual([p.changes.length, p.otherHooks, p.foreignStatusLine, p.hadFile, p.reformats], [16, 17, false, true, false]);
  assert.equal(snapshot(h), before);
});

test("K3 write: only the plan last shown, once, after a yes, and only if the file is unchanged", async () => {
  const original = text(settings());
  const h = home({ ".claude": original });
  const file = join(h, ".claude", "settings.json");
  const dir = join(h, ".claude");
  let say = false;
  const { c, asked } = connect(h, () => say);
  c.scan();
  const untouched = (): void => { assert.equal(readFileSync(file, "utf8"), original); assert.deepEqual(readdirSync(dir), ["settings.json"]); };

  assert.deepEqual(await c.apply("3f2504e0-4f89-41d3-9a0c-0305e82c3301"), { ok: false, problem: "no-plan", backup: null });
  const first = c.plan(dir, "install");
  assert.ok(first.ok && first.token !== null);
  assert.deepEqual(await c.apply("3f2504e0-4f89-41d3-9a0c-0305e82c3301"), { ok: false, problem: "no-plan", backup: null }, "a made-up token");
  assert.deepEqual(await c.apply(first.token), { ok: false, problem: "no-plan", backup: null }, "the wrong token used the plan up");
  assert.deepEqual(asked, [], "no question for a token that is not the plan's");
  untouched();

  const second = c.plan(dir, "install");
  assert.ok(second.ok && second.token !== null);
  assert.deepEqual(await c.apply(second.token), { ok: false, problem: "declined", backup: null });
  assert.deepEqual(asked, [{ file, action: "install", adds: 16, removes: 0 }]);
  untouched();
  say = true;
  assert.deepEqual(await c.apply(second.token), { ok: false, problem: "no-plan", backup: null }, "a declined plan is gone");
  untouched();

  const older = c.plan(dir, "install");
  const newer = c.plan(dir, "install");
  assert.ok(older.ok && newer.ok && older.token !== null && newer.token !== null && older.token !== newer.token);
  assert.deepEqual(await c.apply(older.token), { ok: false, problem: "no-plan", backup: null }, "a newer plan replaces the older");
  untouched();

  // Asking for another plan gives up the one shown before, even when the new one is refused.
  const shownBefore = c.plan(dir, "install");
  assert.ok(shownBefore.ok && shownBefore.token !== null);
  assert.deepEqual(c.plan("/not/listed", "install"), { ok: false, problem: "not-listed" });
  assert.deepEqual(await c.apply(shownBefore.token), { ok: false, problem: "no-plan", backup: null });
  untouched();

  const stale = c.plan(dir, "install");
  assert.ok(stale.ok && stale.token !== null);
  writeFileSync(file, original + "\n");                       // someone edits the file after the preview
  assert.deepEqual(await c.apply(stale.token), { ok: false, problem: "changed", backup: null });
  assert.equal(readFileSync(file, "utf8"), original + "\n");
  assert.deepEqual(readdirSync(dir), ["settings.json"]);
  writeFileSync(file, original);

  const good = c.plan(dir, "install");
  assert.ok(good.ok && good.token !== null);
  const done = await c.apply(good.token);
  assert.ok(done.ok && done.backup !== null && done.file === file);
  assert.equal(readFileSync(done.backup, "utf8"), original);
  const written = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(countOurs(written), 15);
  assert.deepEqual(notOurs(written), notOurs(JSON.parse(original)));
  assert.deepEqual(await c.apply(good.token), { ok: false, problem: "no-plan", backup: null }, "a token writes once");
  assert.equal(asked.length, 3);
});

test("K4 hand-pasted entries of an old folder: update, then remove, the other tool's file is left", async () => {
  const h = home({ ".claude-my": text(settings({ ours: "pasted", root: "/old/smolino" })) });
  const dir = join(h, ".claude-my"), file = join(dir, "settings.json");
  const { c, asked } = connect(h);
  assert.equal((c.scan().folders[0] as { hooks: string }).hooks, "update");
  const up = c.plan(dir, "install");
  assert.ok(up.ok && up.token !== null);
  assert.equal((await c.apply(up.token)).ok, true);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), settings({ ours: "pasted" }), "no second copies, new commands");
  assert.equal((c.scan().folders[0] as { hooks: string }).hooks, "installed");

  const rm = c.plan(dir, "remove");
  assert.ok(rm.ok && rm.token !== null);
  assert.equal((await c.apply(rm.token)).ok, true);
  assert.equal(readFileSync(file, "utf8"), text(settings()));
  assert.deepEqual(asked.map((q) => [q.action, q.adds, q.removes]), [["install", 16, 16], ["remove", 0, 16]]);
  assert.equal(readdirSync(dir).filter((f) => f.includes(".smolino-backup-")).length, 2);
});

test("K5 a folder whose entries name another node: that node is offered to the source and kept", async () => {
  const h = home({ ".claude": text(settings({ ours: "pasted", node: "/brew/bin/node" })), ".claude-new": text(settings()) });
  const offered: (string | undefined)[] = [];
  const c = new ClaudeConnect({
    env: {}, home: h, confirm: async () => true,
    // Like index.ts: keep the node in use when there is one, else the default.
    source: (inUse) => { offered.push(inUse); return inUse === undefined ? SRC : { runtime: { kind: "node", node: inUse }, root: SRC.root }; },
  });
  const [kept, fresh] = c.scan().folders as any[];
  assert.deepEqual([kept.hooks, kept.statusLine, kept.runtime.path], ["installed", "installed", "/brew/bin/node"]);
  assert.deepEqual([fresh.hooks, fresh.runtime.path], ["absent", "/opt/tools/bin/node"]);
  assert.deepEqual(offered, ["/brew/bin/node", undefined]);
  const p = c.plan(join(h, ".claude"), "install");
  assert.ok(p.ok && p.token === null, "nothing to change: the pasted entries are the installed ones");
  // A source that does not keep it (a packaged app): update.
  const strict = new ClaudeConnect({ env: {}, home: h, confirm: async () => true, source: () => SRC });
  assert.equal((strict.scan().folders[0] as any).hooks, "update");
});

// Contract U4 S4 T9: a packaged app outside /Applications (index.ts installRefused) cannot
// install; removing still works; without the rule (development) nothing changes.
test("K6 install refused where the app may not stay; remove still allowed", async () => {
  const h = home({ ".claude": text(settings({ ours: "pasted", root: "/old/smolino" })) });
  const before = readFileSync(join(h, ".claude", "settings.json"), "utf8");
  let where: string | null = "not-in-applications";
  const c = new ClaudeConnect({ source: () => SRC, env: {}, home: h, confirm: async () => true, installRefused: () => where });
  c.scan();
  const dir = join(h, ".claude");
  assert.deepEqual(c.plan(dir, "install"), { ok: false, problem: "not-in-applications" });
  assert.deepEqual(await c.apply("anything"), { ok: false, problem: "no-plan", backup: null });
  assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), before);
  const rm = c.plan(dir, "remove");
  assert.ok(rm.ok && rm.token !== null);
  assert.ok((await c.apply(rm.token!)).ok);
  assert.equal(countOurs(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))), 0);
  where = null;
  const again = c.plan(dir, "install");
  assert.ok(again.ok && again.token !== null);
});

// Contract CR (2026-12-09): the start check. Paths under /work/smolino "exist" (SRC's folder);
// anything else is gone. Pass: only a folder whose smolino entries run a missing file is
// offered; one question for all of them; a "no" writes nothing; a "yes" writes each with a
// backup and leaves others' entries; a file edited while the question is open is not written.
// Forbidden: a write without the question or after a "no"; a folder without smolino entries,
// or with live ones, offered or written; a repair from where install is refused.
function repairer(h: string, answer: (folders: { dir: string; missing: string[] }[]) => boolean, refused: string | null = null) {
  const asked: { dir: string; missing: string[] }[][] = [];
  const c = new ClaudeConnect({
    source: () => SRC, env: {}, home: h, confirm: async () => true, installRefused: () => refused,
    exists: (p) => p.startsWith("/work/smolino/"),
    confirmRepair: async ({ folders }) => { asked.push(folders); return answer(folders); },
  });
  return { c, asked };
}

test("K7 start check: only folders whose smolino entries run missing files; read only", async () => {
  const h = home({
    ".claude": text(settings({ ours: "pasted" })),                           // live: left alone
    ".claude-my": text(settings({ ours: "pasted", root: "/Applications/old" })),
    ".claude-other": text(settings({ statusLine: "other" })),                // no entries of ours
    ".claude-broken": "{ not json",
    ".claude-none": null,
  });
  const before = snapshot(h);
  const { c, asked } = repairer(h, () => false);
  assert.deepEqual(c.brokenFolders(), [{
    dir: join(h, ".claude-my"), file: join(h, ".claude-my", "settings.json"),
    missing: ["/Applications/old/daemon/src/hook.ts", "/Applications/old/daemon/src/statusline.ts"],
  }]);
  assert.deepEqual(await c.repair(), { kind: "declined", folders: [join(h, ".claude-my")] });
  assert.equal(asked.length, 1);
  assert.equal(snapshot(h), before, "a no writes nothing, makes no backup");
  // No repair question without the dependency or where install is refused.
  assert.deepEqual(await connect(h).c.repair(), { kind: "none" });
  const refused = repairer(h, () => true, "not-in-applications");
  assert.deepEqual(await refused.c.repair(), { kind: "none" });
  assert.deepEqual(refused.asked, []);
  assert.equal(snapshot(h), before);
});

test("K8 start repair: one yes writes every broken folder with a backup, others' entries kept", async () => {
  const oldText = text(settings({ ours: "pasted", root: "/Applications/old" }));
  const h = home({ ".claude": oldText, ".claude-my": oldText, ".claude-other": text(settings()) });
  const otherBefore = readFileSync(join(h, ".claude-other", "settings.json"), "utf8");
  const { c, asked } = repairer(h, () => true);
  const r = await c.repair();
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0]!.map((f) => f.dir), [join(h, ".claude"), join(h, ".claude-my")]);
  assert.ok(r.kind === "done" && r.results.length === 2 && r.results.every((x) => x.ok && x.backup !== null));
  for (const name of [".claude", ".claude-my"]) {
    const dir = join(h, name);
    const written = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    assert.deepEqual(written, settings({ ours: "pasted" }), `${name}: new paths, no second copies`);
    assert.deepEqual(notOurs(written), notOurs(JSON.parse(oldText)));
    const backups = readdirSync(dir).filter((f) => f.includes(".smolino-backup-"));
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(join(dir, backups[0]!), "utf8"), oldText);
  }
  assert.equal(readFileSync(join(h, ".claude-other", "settings.json"), "utf8"), otherBefore);
  assert.deepEqual(readdirSync(join(h, ".claude-other")), ["settings.json"]);
  // Repaired: the next start finds nothing and asks nothing.
  assert.deepEqual(c.brokenFolders(), []);
  assert.deepEqual(await c.repair(), { kind: "none" });
  assert.equal(asked.length, 1);
});

test("K9 start repair: a file edited while the question is open is not written", async () => {
  const oldText = text(settings({ ours: "pasted", root: "/Applications/old" }));
  const h = home({ ".claude": oldText });
  const file = join(h, ".claude", "settings.json");
  const { c } = repairer(h, () => { writeFileSync(file, oldText + "\n"); return true; });
  const r = await c.repair();
  assert.ok(r.kind === "done" && r.results.length === 1);
  assert.deepEqual(r.results[0], { file, ok: false, backup: null, problem: "changed" });
  assert.equal(readFileSync(file, "utf8"), oldText + "\n");
  assert.deepEqual(readdirSync(join(h, ".claude")), ["settings.json"]);
});
