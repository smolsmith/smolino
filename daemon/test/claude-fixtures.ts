// Settings files for the Claude Code connection tests: another tool's hooks (made up here:
// names and commands are ours, nothing copied from a real tool) with or without smolino's.
import type { CommandSource } from "../src/claude/plan.ts";

export const SRC: CommandSource = { runtime: { kind: "node", node: "/opt/tools/bin/node" }, root: "/work/smolino" };
export const HOOK = (event: string, node = "/opt/tools/bin/node", root = "/work/smolino"): Record<string, unknown> =>
  ({ type: "command", command: `"${node}" "${root}/daemon/src/hook.ts" ${event}`, async: true, timeout: 5 });
export const STATUSLINE = (node = "/opt/tools/bin/node", root = "/work/smolino"): Record<string, unknown> =>
  ({ type: "command", command: `"${node}" "${root}/daemon/src/statusline.ts"` });

export const OUR_EVENTS: [event: string, matcher: string][] = [
  ["SessionStart", ""], ["UserPromptSubmit", ""], ["PreToolUse", ""], ["PostToolUse", ""], ["PostToolUseFailure", ""],
  ["PermissionRequest", ""], ["Notification", "permission_prompt|idle_prompt|elicitation_dialog|agent_needs_input"],
  ["Elicitation", ""], ["SubagentStart", ".+"], ["SubagentStop", ".+"], ["PreCompact", ""], ["PostCompact", ""],
  ["Stop", ""], ["StopFailure", ""], ["SessionEnd", ""],
];
// The list before contract H step 6 (root commits up to 1e252b6): what an existing install holds.
export const OLD_EVENTS: [event: string, matcher: string][] = [
  ["SessionStart", ""], ["UserPromptSubmit", ""], ["PreToolUse", ""], ["PostToolUse", ""], ["PostToolUseFailure", ""],
  ["Notification", "permission_prompt"], ["Stop", ""], ["StopFailure", ""], ["SessionEnd", ""],
];

// 17 events of a desk-pet tool: a command hook each, one of them an http hook.
const OTHER_EVENTS = [
  "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop",
  "SubagentStart", "SubagentStop", "Notification", "Elicitation", "PreCompact", "PostCompact", "StopFailure",
  "PermissionRequest", "UserPromptExpansion", "PostToolBatch",
];
const otherGroup = (event: string): Record<string, unknown> => event === "PermissionRequest"
  ? { matcher: "", hooks: [{ type: "http", url: "http://127.0.0.1:9/permission", timeout: 600 }] }
  : { matcher: "", hooks: [{ type: "command", command: `"/opt/tools/bin/node" "/apps/deskpet/hooks/pet-hook.js" ${event}` }] };

export interface FixtureOptions {
  ours?: "none" | "pasted";          // pasted: our hooks and the status line, as the snippets say
  node?: string; root?: string;      // of the pasted entries
  statusLine?: "ours" | "other" | "none";
}

export function settings(o: FixtureOptions = {}): Record<string, unknown> {
  const hooks: Record<string, unknown[]> = {};
  for (const e of OTHER_EVENTS) hooks[e] = [otherGroup(e)];
  if (o.ours === "pasted") {
    for (const [event, matcher] of OUR_EVENTS) hooks[event]!.push({ matcher, hooks: [HOOK(event, o.node, o.root)] });
  }
  const statusLine = o.statusLine ?? (o.ours === "pasted" ? "ours" : "none");
  return {
    model: "some-model",
    hooks,
    ...(statusLine === "ours" ? { statusLine: STATUSLINE(o.node, o.root) }
      : statusLine === "other" ? { statusLine: { type: "command", command: "~/bin/my-statusline.sh", padding: 0 } } : {}),
    enabledPlugins: { "a@b": true },
    theme: "dark",
  };
}

export const text = (v: unknown, indent: string | number = 2): string => JSON.stringify(v, null, indent) + "\n";

// Independent of plan.ts: everything that does not mention smolino's two scripts, as a
// comparable value. Hook entries are found by walking every array named "hooks".
export function notOurs(s: any): unknown {
  const mentions = (h: any): boolean => typeof h?.command === "string" && /daemon\/src\/(hook|statusline)\.ts/.test(h.command);
  const copy = JSON.parse(JSON.stringify(s));
  if (mentions(copy.statusLine)) delete copy.statusLine;
  const lists: Record<string, unknown[]> = {};
  if (copy.hooks && typeof copy.hooks === "object" && !Array.isArray(copy.hooks)) {
    for (const [event, groups] of Object.entries<any>(copy.hooks)) {
      if (!Array.isArray(groups)) { lists[event] = groups; continue; }
      const kept = [];
      for (const g of groups) {
        if (g && Array.isArray(g.hooks)) {
          const left = g.hooks.filter((h: any) => !mentions(h));
          if (left.length > 0) kept.push({ ...g, hooks: left });
        } else kept.push(g);
      }
      if (kept.length > 0) lists[event] = kept;
    }
    copy.hooks = lists;
    if (Object.keys(lists).length === 0) delete copy.hooks;
  }
  const { hooks, statusLine, ...rest } = copy;
  return { rest: Object.entries(rest), hooks: hooks ?? null, statusLine: statusLine ?? null };
}
export const countOurs = (s: any): number =>
  Object.values<any>(s.hooks ?? {}).flat().flatMap((g: any) => g?.hooks ?? [])
    .filter((h: any) => typeof h?.command === "string" && h.command.includes("daemon/src/hook.ts")).length;
