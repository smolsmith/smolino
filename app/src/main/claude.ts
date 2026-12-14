// "Claude Code 연결" for the settings page (P4 step 7): which config folders there are, what
// an install or a removal would change in one, and - after the user has seen that and said
// yes in a dialog of the main process - the write. The deciding is daemon/src/claude/plan.ts,
// the writing daemon/src/claude/apply.ts; this file strings them together and keeps the one
// plan that may be written.
//
// The page names a folder only by a string this file listed itself (scan), and a write only
// by the token of the plan it was shown. It cannot pass a path, a text or a command.
//
// Repair at start (contract CR, 2026-12-09): a folder that already holds smolino entries whose
// script files are gone (the app was renamed, moved or deleted) is offered, in one dialog of
// the main process, an install from where the app runs now. A folder without smolino entries
// is never offered (the first install stays the page's "Install..."), and one whose entries
// run a file that is there (the other edition's app, say) is left alone. A "no" is not
// remembered: the next start asks again. The page cannot start this.
//
// No `electron` import: the dialog and the runtime are passed in (index.ts).
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS_NAME, readSettings, writeSettings, type WriteProblem } from "../../../daemon/src/claude/apply.ts";
import { configFolders } from "../../../daemon/src/claude/folders.ts";
import { nodeInUse, ourScriptPaths, plan, type Action, type CommandSource } from "../../../daemon/src/claude/plan.ts";
import type { ClaudeApplied, ClaudeFolder, ClaudePlan, ClaudeScan } from "../shared/api.ts";

// A config folder whose smolino entries run script files that are not there.
export interface BrokenFolder { dir: string; file: string; missing: string[] }

export type RepairResult =
  | { kind: "none" }                                    // nothing to repair (or not from here)
  | { kind: "declined"; folders: string[] }
  | { kind: "done"; results: { file: string; ok: boolean; backup: string | null; problem?: WriteProblem }[] };

export interface ClaudeDeps {
  // What will run the hooks (the one place: index.ts). `inUse`: the Node the folder's
  // existing smolino entries name, which the source may keep.
  source(inUse?: string): CommandSource;
  confirm(q: { file: string; action: Action; adds: number; removes: number }): Promise<boolean>;
  // The one question before a repair writes (contract CR): every folder it would write.
  confirmRepair?(q: { folders: BrokenFolder[] }): Promise<boolean>;
  // A reason not to install from where the app runs now (contract U4 S4: a packaged app
  // outside /Applications), or null. Removal is never refused for this.
  installRefused?(): string | null;
  exists?(path: string): boolean;                       // tests; default existsSync
  env?: NodeJS.ProcessEnv;                              // tests
  home?: string;                                        // tests, SMOLINO_APP_CLAUDE_HOME
}

interface Pending { token: string; file: string; action: Action; expected: string | null; newText: string; adds: number; removes: number }

export class ClaudeConnect {
  private readonly deps: ClaudeDeps;
  private listed: string[] = [];          // folders of the last scan: the only ones plan() takes
  private pending: Pending | undefined;   // the plan last shown; written at most once

  constructor(deps: ClaudeDeps) {
    this.deps = deps;
  }

  get folders(): readonly string[] {
    return this.listed;
  }

  // Read only.
  scan(): ClaudeScan {
    const folders: ClaudeFolder[] = configFolders(this.deps.env, this.deps.home).map(({ dir, source }) => {
      const file = join(dir, SETTINGS_NAME);
      const base = { dir, file, source };
      const read = readSettings(file);
      if (read.kind === "refused") return { ...base, state: "problem", problem: read.problem };
      const text = read.kind === "file" ? read.text : null;
      const src = this.deps.source(nodeInUse(text));
      const p = plan(text, src, "install");
      if (!p.ok) return { ...base, state: "problem", problem: p.problem };
      return {
        ...base, state: read.kind === "file" ? "ok" : "no-file",
        hooks: p.before.hooks, statusLine: p.before.statusLine, ourHooks: p.before.ourHooks, otherHooks: p.before.otherHooks,
        runtime: src.runtime.kind === "node" ? { kind: "node", path: src.runtime.node } : { kind: "electron", path: src.runtime.exe },
      };
    });
    this.listed = folders.map((f) => f.dir);
    return { folders };
  }

  // What `action` would change in `dir`'s settings file. Read only; remembers the plan so
  // apply() can write exactly this.
  plan(dir: string, action: Action): ClaudePlan {
    this.pending = undefined;
    if (!this.listed.includes(dir)) return { ok: false, problem: "not-listed" };
    const refused = action === "install" ? this.deps.installRefused?.() ?? null : null;
    if (refused !== null) return { ok: false, problem: refused };
    const file = join(dir, SETTINGS_NAME);
    const read = readSettings(file);
    if (read.kind === "refused") return { ok: false, problem: read.problem };
    const expected = read.kind === "file" ? read.text : null;
    const p = plan(expected, this.deps.source(nodeInUse(expected)), action);
    if (!p.ok) return { ok: false, problem: p.problem };
    const shown = {
      ok: true as const, file, action, changes: p.changes, reformats: p.reformats, hadFile: expected !== null,
      otherHooks: p.before.otherHooks, foreignStatusLine: p.before.statusLine === "other",
    };
    if (p.newText === null) return { ...shown, token: null };
    const adds = p.changes.filter((c) => c.kind === "add-hook" || c.kind === "set-statusline").length;
    this.pending = { token: randomUUID(), file, action, expected, newText: p.newText, adds, removes: p.changes.length - adds };
    return { ...shown, token: this.pending.token };
  }

  // Writes the plan with this token, once, after the user confirms in a dialog owned by the
  // main process. writeSettings() stops if the file is no longer the one the plan was made from.
  async apply(token: string): Promise<ClaudeApplied> {
    const p = this.pending;
    this.pending = undefined;
    if (p === undefined || p.token !== token) return { ok: false, problem: "no-plan", backup: null };
    if (!(await this.deps.confirm({ file: p.file, action: p.action, adds: p.adds, removes: p.removes }))) {
      return { ok: false, problem: "declined", backup: null };
    }
    const r = writeSettings({ file: p.file, expected: p.expected, newText: p.newText });
    return r.ok ? { ok: true, file: p.file, backup: r.backup } : { ok: false, problem: r.problem, backup: r.backup };
  }

  // Read only: the folders whose smolino entries run a script file that is not there.
  // A folder that cannot be read is passed over (the page's scan shows its problem).
  brokenFolders(): BrokenFolder[] {
    const exists = this.deps.exists ?? existsSync;
    const out: BrokenFolder[] = [];
    for (const { dir } of configFolders(this.deps.env, this.deps.home)) {
      const file = join(dir, SETTINGS_NAME);
      const read = readSettings(file);
      if (read.kind !== "file") continue;
      const missing = ourScriptPaths(read.text).filter((p) => !exists(p));
      if (missing.length > 0) out.push({ dir, file, missing });
    }
    return out;
  }

  // Contract CR: an install in every broken folder, after one "yes". Each file is written
  // only if it is still the text the plan was made from (writeSettings), with a backup.
  // Does not touch the page's pending plan.
  async repair(): Promise<RepairResult> {
    if (this.deps.confirmRepair === undefined || this.deps.installRefused?.() != null) return { kind: "none" };
    const plans: { folder: BrokenFolder; expected: string; newText: string }[] = [];
    for (const folder of this.brokenFolders()) {
      const read = readSettings(folder.file);
      if (read.kind !== "file") continue;
      const p = plan(read.text, this.deps.source(nodeInUse(read.text)), "install");
      if (p.ok && p.newText !== null) plans.push({ folder, expected: read.text, newText: p.newText });
    }
    if (plans.length === 0) return { kind: "none" };
    if (!(await this.deps.confirmRepair({ folders: plans.map((p) => p.folder) }))) {
      return { kind: "declined", folders: plans.map((p) => p.folder.dir) };
    }
    return {
      kind: "done",
      results: plans.map(({ folder, expected, newText }) => {
        const r = writeSettings({ file: folder.file, expected, newText });
        return r.ok ? { file: folder.file, ok: true, backup: r.backup } : { file: folder.file, ok: false, backup: r.backup, problem: r.problem };
      }),
    };
  }
}
