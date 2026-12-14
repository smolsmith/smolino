// Connecting Claude Code to smolino: what to change in a Claude Code user settings file
// (settings.json) to install or remove smolino's status hooks and status line (P4 contract,
// step 7). This file only computes: text in, text and a list of changes out. It reads and
// writes no file (apply.ts does) and knows no folder (folders.ts does).
//
// Rules (user's decisions, 2026-11-15):
//   * Only smolino's own entries are added, replaced or removed. Every other key, every
//     other tool's hook and a status line that is not smolino's stay exactly as they are;
//     plan() checks this itself before it answers (sameForeign) and refuses if it is not so.
//   * An entry is smolino's when it is a command that runs daemon/src/hook.ts (hook) or
//     daemon/src/statusline.ts (status line), or their bundled forms smolino-hook.mjs and
//     smolino-statusline.mjs (contract U4 S3), whatever node or folder it names. So the
//     entries pasted by hand from daemon/hooks/*.snippet.json are recognised: equal to what
//     would be installed now -> "installed", otherwise -> "update" (old ones out, new in).
//   * Remove takes out every smolino entry, hand-pasted ones included.
//   * A status line that is not smolino's is never replaced (there can be only one).
//
// Not handled: comments or duplicate keys in the file (JSON.parse rejects the first and
// keeps the last of the second, as any JSON reader does); Windows paths (contract U4 step S2).
// Known limit: an event list that was empty before an install ("Stop": []) is dropped by a
// later removal, which cannot tell that the list was there before. No entry is lost.

import { platform, type Platform } from "../platform.ts";

// The hooks smolino registers: same events and matchers as daemon/hooks/
// user-settings.snippet.json (test/claude-plan.test.ts compares the two).
// Contract H step 6 (2026-11-16): 15 events (9 before). Matchers:
//   Notification   the four types the adapter reads (adapters/claude-code.ts NOTIFY_TYPES and
//                  permission_prompt); any other type starts no process.
//   SubagentStart / SubagentStop   ".+": an agent type must be there. Claude Code's internal
//                  agents stop with an empty agent_type, and "a regular expression that
//                  matches an empty string" would run for them too
//                  (https://code.claude.com/docs/en/hooks, "SubagentStop input"); the adapter
//                  drops them as well.
//   PermissionRequest   observed only: hook.ts prints nothing, and every entry is async,
//                  where a decision has no effect (same page, "Run hooks in the background").
// An install made with the older list is "update": the old entries go out, these come in.
export const HOOK_EVENTS: readonly { event: string; matcher: string }[] = [
  { event: "SessionStart", matcher: "" },
  { event: "UserPromptSubmit", matcher: "" },
  { event: "PreToolUse", matcher: "" },
  { event: "PostToolUse", matcher: "" },
  { event: "PostToolUseFailure", matcher: "" },
  { event: "PermissionRequest", matcher: "" },
  { event: "Notification", matcher: "permission_prompt|idle_prompt|elicitation_dialog|agent_needs_input" },
  { event: "Elicitation", matcher: "" },
  { event: "SubagentStart", matcher: ".+" },
  { event: "SubagentStop", matcher: ".+" },
  { event: "PreCompact", matcher: "" },
  { event: "PostCompact", matcher: "" },
  { event: "Stop", matcher: "" },
  { event: "StopFailure", matcher: "" },
  { event: "SessionEnd", matcher: "" },
];
const HOOK_SCRIPT = "daemon/src/hook.ts";
const STATUSLINE_SCRIPT = "daemon/src/statusline.ts";
// The same two scripts bundled (contract U4 S3, app/vite.main.config.ts): what a packaged app
// installs. An entry is ours when it runs either form, so an install made in development is
// replaced or removed by the packaged app and the other way round.
const HOOK_BUNDLE = "smolino-hook.mjs";
const STATUSLINE_BUNDLE = "smolino-statusline.mjs";

// ---- The commands (the one place that builds them) ------------------------------------------

// What runs the scripts. "node": a Node on this machine (development; the scripts need
// Node >= 26). "electron": the app's own executable used as Node (a packaged app, where no
// Node may be installed).
export type Runtime = { kind: "node"; node: string } | { kind: "electron"; exe: string };
// root: the folder that holds daemon/src ("source", the default), or the folder that holds
// smolino-hook.mjs and smolino-statusline.mjs ("bundle", a packaged app; where that folder is
// in the package is contract U4 step S4).
export interface CommandSource { runtime: Runtime; root: string; scripts?: "source" | "bundle" }

// A path inside double quotes in a shell command (platform.ts quoteArg: refused, not escaped).
const quoted = (path: string): string => platform.quoteArg(path);

function scriptCommand(src: CommandSource, script: string, arg?: string): string {
  const run = src.runtime.kind === "node" ? quoted(src.runtime.node) : `ELECTRON_RUN_AS_NODE=1 ${quoted(src.runtime.exe)}`;
  return `${run} ${quoted(`${src.root.replace(/\/+$/, "")}/${script}`)}` + (arg === undefined ? "" : ` ${arg}`);
}

export interface WantedHook { event: string; matcher: string; hook: Record<string, unknown> }
export interface Wanted { hooks: WantedHook[]; statusLine: Record<string, unknown> }

// Exactly what an install writes. Throws when a path cannot be put in a command.
export function wantedEntries(src: CommandSource): Wanted {
  const bundle = src.scripts === "bundle";
  return {
    // async + own exit timer: a status hook never holds Claude Code back (daemon/src/hook.ts).
    hooks: HOOK_EVENTS.map(({ event, matcher }) => ({
      event, matcher,
      hook: { type: "command", command: scriptCommand(src, bundle ? HOOK_BUNDLE : HOOK_SCRIPT, event), async: true, timeout: 5 },
    })),
    statusLine: { type: "command", command: scriptCommand(src, bundle ? STATUSLINE_BUNDLE : STATUSLINE_SCRIPT) },
  };
}

// ---- Recognising smolino's entries ----------------------------------------------------------

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// The words of a shell command: split at spaces, quotes removed. No escapes, no expansion:
// enough to find a script path, and a command it reads wrongly is simply "not ours".
export function commandWords(command: string): string[] {
  const words: string[] = [];
  let word = "", quote = "", open = false;
  for (const ch of command) {
    if (quote !== "") {
      if (ch === quote) quote = ""; else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      open = true;
    } else if (ch === " " || ch === "\t" || ch === "\n") {
      if (open || word !== "") words.push(word);
      word = "";
      open = false;
    } else {
      word += ch;
    }
  }
  if (open || word !== "") words.push(word);
  return words;
}

function runsScript(entry: unknown, scripts: readonly string[]): boolean {
  if (!isObject(entry) || entry.type !== "command" || typeof entry.command !== "string") return false;
  return commandWords(entry.command).some((w) => scripts.some((s) => w === s || w.endsWith(`/${s}`)));
}
export const isOurHook = (hook: unknown): boolean => runsScript(hook, [HOOK_SCRIPT, HOOK_BUNDLE]);
export const isOurStatusLine = (statusLine: unknown): boolean => runsScript(statusLine, [STATUSLINE_SCRIPT, STATUSLINE_BUNDLE]);

// Every hook object in settings.hooks with where it is. Shapes that are not
// { Event: [ { matcher, hooks: [ hook ] } ] } are passed over (they hold no entry of ours).
interface Found { event: string; matcher: unknown; hook: unknown }
function allHooks(settings: Json): Found[] {
  const out: Found[] = [];
  if (!isObject(settings.hooks)) return out;
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (!isObject(g) || !Array.isArray(g.hooks)) continue;
      for (const hook of g.hooks) out.push({ event, matcher: g.matcher, hook });
    }
  }
  return out;
}

export interface Inspection {
  // installed: exactly the wanted entries, each once. update: some smolino entry is there
  // but not exactly that (other node or folder, one missing, one twice). absent: none.
  hooks: "installed" | "update" | "absent";
  // other: a status line that is not smolino's is set; it is left alone.
  statusLine: "installed" | "update" | "other" | "none";
  ourHooks: number;      // smolino hook entries found, in any form
  otherHooks: number;    // everyone else's hook entries
}

export function inspect(settings: Json, wanted: Wanted): Inspection {
  const found = allHooks(settings);
  const ours = found.filter((f) => isOurHook(f.hook));
  const exact = (w: WantedHook): number =>
    ours.filter((f) => f.event === w.event && f.matcher === w.matcher && same(f.hook, w.hook)).length;
  const hooks = ours.length === 0 ? "absent"
    : ours.length === wanted.hooks.length && wanted.hooks.every((w) => exact(w) === 1) ? "installed" : "update";
  const sl = settings.statusLine;
  const statusLine = sl === undefined ? "none" : !isOurStatusLine(sl) ? "other" : same(sl, wanted.statusLine) ? "installed" : "update";
  return { hooks, statusLine, ourHooks: ours.length, otherHooks: found.length - ours.length };
}

// The Node that the smolino entries already in a settings file run with: the first word of
// their commands, when every one of them (hooks and status line) names the same absolute
// path. undefined: no entries, they disagree, or they are not of the `"<node>" "<script>"`
// form. A caller may keep using that Node, so entries pasted by hand count as installed
// even when another `node` comes first on PATH.
export function nodeInUse(text: string | null): string | undefined {
  let settings: unknown;
  try { settings = text === null ? {} : JSON.parse(text); } catch { return undefined; }
  if (!isObject(settings)) return undefined;
  const entries = allHooks(settings).map((f) => f.hook).filter(isOurHook);
  if (isOurStatusLine(settings.statusLine)) entries.push(settings.statusLine);
  const firsts = new Set(entries.map((e) => commandWords(commandOf(e))[0] ?? ""));
  if (firsts.size !== 1) return undefined;
  const node = [...firsts][0]!;
  return platform.isAbsolutePath(node) && !node.includes("=") ? node : undefined;
}

// The script files that the smolino entries of a settings text run (hooks and status line):
// the word of each command that names one of the two scripts, in either form, kept only when
// it is an absolute path. Sorted, each once. Read only: whether a file is there is the
// caller's question (contract CR, 2026-12-09: an app moved or renamed leaves entries that run
// nothing). Empty for no entries, a text that is not JSON, or no file.
export function ourScriptPaths(text: string | null): string[] {
  let settings: unknown;
  try { settings = text === null ? {} : JSON.parse(text); } catch { return []; }
  if (!isObject(settings)) return [];
  const paths = new Set<string>();
  const take = (entry: unknown, scripts: readonly string[]): void => {
    for (const w of commandWords(commandOf(entry))) {
      if (scripts.some((s) => w === s || w.endsWith(`/${s}`)) && platform.isAbsolutePath(w)) paths.add(w);
    }
  };
  for (const f of allHooks(settings)) if (isOurHook(f.hook)) take(f.hook, [HOOK_SCRIPT, HOOK_BUNDLE]);
  if (isOurStatusLine(settings.statusLine)) take(settings.statusLine, [STATUSLINE_SCRIPT, STATUSLINE_BUNDLE]);
  return [...paths].sort();
}

// ---- The plan -------------------------------------------------------------------------------

export type Action = "install" | "remove";
export type Change =
  | { kind: "add-hook" | "remove-hook"; event: string; matcher: string; command: string }
  | { kind: "set-statusline" | "remove-statusline"; command: string };

// not-json: the text is not JSON (or starts with a byte-order mark). not-an-object: JSON,
// but not an object. hooks-shape: "hooks", or the list of an event smolino uses, is not what
// Claude Code documents, so nothing can be added safely. bad-path: a path cannot be put in a
// command. check-failed: the result would have changed something that is not smolino's
// (a fault in this file; nothing is written). unsupported-os: smolino writes no hook commands
// on this system yet (Windows until contract U4 step S5, platform.ts hookCommands).
export type PlanProblem = "not-json" | "not-an-object" | "hooks-shape" | "bad-path" | "check-failed" | "unsupported-os";

export type PlanResult =
  | { ok: false; problem: PlanProblem }
  | {
      ok: true;
      before: Inspection;
      after: Inspection;
      changes: Change[];            // empty: nothing to do, newText is null
      newText: string | null;       // the whole file after the change
      reformats: boolean;           // the file's spacing differs from what will be written
    };

const commandOf = (entry: unknown): string => (isObject(entry) && typeof entry.command === "string" ? entry.command : "");

// Takes smolino hook entries out of `settings.hooks`, except those `keep` says to keep.
// A group, an event list or the hooks object is dropped only when this call emptied it.
function removeOurHooks(settings: Json, changes: Change[], keep: (event: string, matcher: unknown, hook: unknown) => boolean): void {
  const hooks = settings.hooks;
  if (!isObject(hooks)) return;
  let emptiedEvents = 0;
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    let emptiedGroups = 0;
    const leftGroups = groups.filter((g: unknown) => {
      if (!isObject(g) || !Array.isArray(g.hooks)) return true;
      const left = g.hooks.filter((h: unknown) => {
        if (!isOurHook(h) || keep(event, g.matcher, h)) return true;
        changes.push({ kind: "remove-hook", event, matcher: typeof g.matcher === "string" ? g.matcher : "", command: commandOf(h) });
        return false;
      });
      if (left.length === g.hooks.length) return true;
      g.hooks = left;
      if (left.length > 0) return true;
      emptiedGroups++;
      return false;
    });
    if (emptiedGroups === 0) continue;
    if (leftGroups.length > 0) hooks[event] = leftGroups;
    else { delete hooks[event]; emptiedEvents++; }
  }
  if (emptiedEvents > 0 && Object.keys(hooks).length === 0) delete settings.hooks;
}

function install(settings: Json, wanted: Wanted, changes: Change[]): PlanProblem | null {
  if (settings.hooks !== undefined && !isObject(settings.hooks)) return "hooks-shape";
  if (isObject(settings.hooks)) {
    for (const w of wanted.hooks) {
      const list = settings.hooks[w.event];
      if (list !== undefined && !Array.isArray(list)) return "hooks-shape";
    }
  }
  // Keep each wanted entry that is already there exactly (the first one found); every other
  // smolino entry goes: another node or folder, a second copy, an event no longer used.
  const kept = new Set<number>();
  removeOurHooks(settings, changes, (event, matcher, hook) => {
    const i = wanted.hooks.findIndex((w, n) => !kept.has(n) && w.event === event && w.matcher === matcher && same(w.hook, hook));
    if (i < 0) return false;
    kept.add(i);
    return true;
  });
  // The missing ones are added at the end of their event's list, each in a group of its own.
  wanted.hooks.forEach((w, n) => {
    if (kept.has(n)) return;
    if (!isObject(settings.hooks)) settings.hooks = {};
    const hooks = settings.hooks as Json;
    if (!Array.isArray(hooks[w.event])) hooks[w.event] = [];
    (hooks[w.event] as unknown[]).push({ matcher: w.matcher, hooks: [structuredClone(w.hook)] });
    changes.push({ kind: "add-hook", event: w.event, matcher: w.matcher, command: commandOf(w.hook) });
  });

  const sl = settings.statusLine;
  if (sl === undefined || (isOurStatusLine(sl) && !same(sl, wanted.statusLine))) {
    if (sl !== undefined) changes.push({ kind: "remove-statusline", command: commandOf(sl) });
    settings.statusLine = structuredClone(wanted.statusLine);     // an existing key keeps its place
    changes.push({ kind: "set-statusline", command: commandOf(wanted.statusLine) });
  }
  return null;
}

function remove(settings: Json, changes: Change[]): void {
  removeOurHooks(settings, changes, () => false);
  if (isOurStatusLine(settings.statusLine)) {
    changes.push({ kind: "remove-statusline", command: commandOf(settings.statusLine) });
    delete settings.statusLine;
  }
}

// Everything in the settings that is not smolino's, in a form two settings can be compared
// by: the other top-level keys in order, a status line that is not ours, and the hook lists
// without our entries (and without the groups and lists that then hold nothing).
function foreign(settings: Json): unknown {
  const rest = Object.entries(settings).filter(([k]) => k !== "hooks" && k !== "statusLine");
  const statusLine = isOurStatusLine(settings.statusLine) ? undefined : settings.statusLine;
  let hooks: unknown = settings.hooks;
  if (isObject(settings.hooks)) {
    const events: [string, unknown][] = [];
    for (const [event, groups] of Object.entries(settings.hooks)) {
      if (!Array.isArray(groups)) { events.push([event, groups]); continue; }
      const left = groups
        .map((g: unknown) => (isObject(g) && Array.isArray(g.hooks) ? { ...g, hooks: g.hooks.filter((h: unknown) => !isOurHook(h)) } : g))
        .filter((g: unknown) => !(isObject(g) && Array.isArray(g.hooks) && g.hooks.length === 0));
      if (left.length > 0) events.push([event, left]);
    }
    hooks = events.length > 0 ? events : undefined;
  }
  return [rest, statusLine === undefined ? null : [statusLine], hooks === undefined ? null : [hooks]];
}
export const sameForeign = (a: Json, b: Json): boolean => same(foreign(a), foreign(b));

// The file's indent: a tab, or the number of spaces before its first indented line (2 when
// there is none).
function indentOf(text: string): string | number {
  const m = /\n([ \t]+)\S/.exec(text);
  if (m === null) return 2;
  return m[1]!.startsWith("\t") ? "\t" : Math.min(m[1]!.length, 8);
}
function render(settings: Json, original: string | null): string {
  return JSON.stringify(settings, null, original === null ? 2 : indentOf(original)) + (original === null || original.endsWith("\n") ? "\n" : "");
}

// `text`: the settings file as read, or null when there is no file (install then makes one).
export function plan(text: string | null, src: CommandSource, action: Action, p: Platform = platform): PlanResult {
  if (!p.hookCommands) return { ok: false, problem: "unsupported-os" };
  let settings: unknown = {};
  if (text !== null) {
    try {
      settings = JSON.parse(text);
    } catch {
      return { ok: false, problem: "not-json" };
    }
  }
  if (!isObject(settings)) return { ok: false, problem: "not-an-object" };
  let wanted: Wanted;
  try {
    wanted = wantedEntries(src);
  } catch {
    return { ok: false, problem: "bad-path" };
  }

  const next = structuredClone(settings);
  const changes: Change[] = [];
  if (action === "install") {
    const problem = install(next, wanted, changes);
    if (problem !== null) return { ok: false, problem };
  } else {
    remove(next, changes);
  }

  // Nothing but smolino's entries may differ, and the outcome must be what was asked for.
  const before = inspect(settings, wanted);
  const after = inspect(next, wanted);
  const reached = action === "install"
    ? after.hooks === "installed" && (after.statusLine === "installed" || after.statusLine === "other")
    : after.ourHooks === 0 && !isOurStatusLine(next.statusLine);
  if (!sameForeign(settings, next) || after.otherHooks !== before.otherHooks || !reached) return { ok: false, problem: "check-failed" };

  if (changes.length === 0) return { ok: true, before, after, changes, newText: null, reformats: false };
  const newText = render(next, text);
  // What is written must read back as the planned settings.
  if (!same(JSON.parse(newText), next)) return { ok: false, problem: "check-failed" };
  return { ok: true, before, after, changes, newText, reformats: text !== null && render(settings, text) !== text };
}
