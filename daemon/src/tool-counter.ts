// Tool calls of the day, by tool (contract Q, docs/decisions/0005-usage-screen.md): one count
// per PreToolUse hook, kept in memory only and started over at local midnight. The board
// gets the three largest as short labels (TOOL_LABELS); a tool that is not in that table is
// counted as "Other" and MCP tools (already "mcp" from the hook adapter, so the server name
// never reaches the daemon) as "MCP". A tool name never leaves the daemon any other way.
// Pure: the caller passes `now` (ms); the day comes from `dayOf`, local time by default.

export const TOOL_COUNT_MAX = 65_535;   // board heartbeat.h: counts are uint16_t
export const TOOL_TOP = 3;              // board app_config.h kToolTop
export const TOOL_LABEL_MAX_CHARS = 8;  // board app_config.h kToolLabelMaxChars

// Claude Code tool name -> what the board shows. [A-Za-z]{1,8} (the board's rule).
export const TOOL_LABELS: Readonly<Record<string, string>> = {
  Bash: "Bash",
  Read: "Read",
  Edit: "Edit",
  MultiEdit: "Edit",
  Write: "Write",
  Glob: "Glob",
  Grep: "Grep",
  WebFetch: "Fetch",
  WebSearch: "Web",
  NotebookEdit: "Notebook",
  TodoWrite: "Todo",
  Task: "Agent",
  Agent: "Agent",
  Skill: "Skill",
  mcp: "MCP",
};
export const OTHER_LABEL = "Other";

export function toolLabel(tool: string | undefined): string {
  return tool !== undefined && Object.hasOwn(TOOL_LABELS, tool) ? TOOL_LABELS[tool]! : OTHER_LABEL;
}

export function localDay(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export class ToolCounter {
  private day = "";
  private readonly counts = new Map<string, number>();
  private readonly dayOf: (now: number) => string;

  constructor(dayOf: (now: number) => string = localDay) {
    this.dayOf = dayOf;
  }

  private roll(now: number): void {
    const d = this.dayOf(now);
    if (d === this.day) return;
    this.day = d;
    this.counts.clear();
  }

  count(tool: string | undefined, now: number): void {
    this.roll(now);
    const label = toolLabel(tool);
    this.counts.set(label, Math.min(TOOL_COUNT_MAX, (this.counts.get(label) ?? 0) + 1));
  }

  // The `n` largest of today, larger first, equal counts by label. [] when nothing ran today.
  top(now: number, n: number = TOOL_TOP): Array<[string, number]> {
    this.roll(now);
    return [...this.counts.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .slice(0, n);
  }
}
