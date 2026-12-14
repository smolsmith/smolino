// Where Claude Code keeps its user settings on this machine (P4 contract, step 7), and which
// Node can run smolino's scripts. Reads folder names only; no settings file is opened here.
//
// The user settings file is <config folder>/settings.json; the config folder is ~/.claude
// unless CLAUDE_CONFIG_DIR names another (as daemon/hooks/user-settings.snippet.json says and
// as the three config folders on the development machine are laid out; not looked up in
// Claude Code's documentation for this file). An app opened at login does not see the
// CLAUDE_CONFIG_DIR a shell profile sets, so the home folder is also searched for
// ~/.claude-<name> folders (user's decision 2026-11-15). The user picks the folder.
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { platform } from "../platform.ts";
import { SETTINGS_NAME } from "./apply.ts";

// env: named by CLAUDE_CONFIG_DIR in this process. default: ~/.claude. scan: a ~/.claude-*
// folder that holds a settings.json or a projects folder.
export interface ConfigFolder { dir: string; source: "env" | "default" | "scan" }

const isDir = (p: string): boolean => {
  try { return statSync(p).isDirectory(); } catch { return false; }
};
const exists = (p: string): boolean => {
  try { statSync(p); return true; } catch { return false; }
};

export function configFolders(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): ConfigFolder[] {
  const out: ConfigFolder[] = [];
  const add = (dir: string, source: ConfigFolder["source"]): void => {
    if (isDir(dir) && !out.some((f) => f.dir === dir)) out.push({ dir, source });
  };
  const fromEnv = env.CLAUDE_CONFIG_DIR;
  if (fromEnv !== undefined && isAbsolute(fromEnv)) add(resolve(fromEnv), "env");
  add(join(home, ".claude"), "default");
  let names: string[] = [];
  try {
    names = readdirSync(home, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\.claude-[A-Za-z0-9._-]{1,64}$/.test(e.name))   // real folders, not links
      .map((e) => e.name)
      .sort();
  } catch { /* the home folder cannot be listed: only the two above */ }
  for (const name of names) {
    const dir = join(home, name);
    if (exists(join(dir, SETTINGS_NAME)) || isDir(join(dir, "projects"))) add(dir, "scan");
  }
  return out;
}

// Places where a package manager keeps a `node` link whose path stays the same over Node
// upgrades: Homebrew's bin folder on Apple silicon and on Intel Macs (platform.ts; none on
// Windows until contract U4 step S5). A command written with one of these keeps working after
// an upgrade; a version manager's path on PATH (…/.nvm/versions/node/v26.3.0/bin/node) names
// one version and breaks when it is removed.
export const STABLE_NODE_PATHS: readonly string[] = platform.stableNodePaths;

// The candidates for running the hook scripts, best first: the stable places that hold an
// executable `node`, then the first `node` on PATH. The caller checks the version.
export function nodeCandidates(pathVar: string | undefined = process.env.PATH, stable: readonly string[] = STABLE_NODE_PATHS): string[] {
  const out = stable.filter((p) => {
    try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; }
  });
  const onPath = nodeOnPath(pathVar);
  if (onPath !== undefined && !out.includes(onPath)) out.push(onPath);
  return out;
}

// The first `node` on PATH, as PATH names it (a link such as /opt/homebrew/bin/node is kept,
// so the command survives a Node upgrade and equals one pasted by hand).
export function nodeOnPath(pathVar: string | undefined = process.env.PATH): string | undefined {
  for (const dir of platform.pathDirs(pathVar)) {
    const candidate = join(dir, platform.nodeExe);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch { /* not in this folder */ }
  }
  return undefined;
}
