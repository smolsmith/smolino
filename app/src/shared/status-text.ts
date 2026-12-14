// The app's wording for the daemon's state, used by the menu-bar menu and the settings page.
// Contract I18N: the words come from the app's catalog (shared/i18n), in the language set there.
import type { AppState, UsageId, UsageWindow } from "./api.ts";
import { t, type AppKey } from "./i18n/index.ts";

export function boardText(s: AppState): string {
  if (s.gate?.locked === true) return t("status.locked");   // contract F2: no board link while locked
  if (s.daemon === "other-daemon") return t("status.otherDaemon");
  if (s.daemon === "failed") return t("status.daemonFailed");
  if (s.board === "open") {
    // Contract BL4: which link, when it is Bluetooth (USB is the usual one and stays unnamed).
    const on = t(s.link === "ble" ? "status.onBle" : "status.on");
    const note = (k: AppKey): string => t("status.withNote", { on, note: t(k) });
    if (s.transferring) return note("status.noteTransferring");
    if (s.hello.status === "board-older") return note("status.noteBoardOlder");
    if (s.hello.status === "app-older") return note("status.noteAppOlder");
    if (s.hello.status === "no-answer") return note("status.noteNoAnswer");
    return on;
  }
  if (s.board === "released") return t("status.released");
  if (s.board === "closed") return t("status.closed");
  return t("status.none");
}

export function sessionsText(s: AppState): string {
  const n = s.sessions;
  if (n.total === 0) return t("sessions.none");
  return t("sessions.summary", { total: n.total, running: n.running, waiting: n.waiting }) + (n.completed ? t("sessions.completed") : "");
}

// 75 -> "1시간 15분" / "1 hr 15 min", 2880 -> "2일" / "2 days", 0 -> "1분 미만" / "under 1 min"
export function minutesText(min: number): string {
  if (min < 1) return t("time.underMinute");
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = Math.floor(min % 60);
  if (d > 0) return h > 0 ? t("time.dh", { d, h }) : t("time.d", { d });
  if (h > 0) return m > 0 ? t("time.hm", { h, m }) : t("time.h", { h });
  return t("time.m", { m });
}

const USAGE_NAME: Record<UsageId, AppKey> = { "5h": "usage.name5h", "7d": "usage.name7d" };

export function usageText(id: UsageId, w: UsageWindow | undefined): string {
  const name = t(USAGE_NAME[id]);
  if (w === undefined) return t("usage.none", { name });
  return t("usage.line", { name, pct: w.pct, left: minutesText(w.min) });
}

// Contract Q: the line under the two usage lines, how old the numbers are. null: no line
// (no usage window known). The daemon re-sends its state at least once a minute while a
// window is known (the countdown changes), so the menu and the page follow the minutes.
export function usageAgeText(s: AppState, now: number): string | null {
  if (s.usage["5h"] === undefined && s.usage["7d"] === undefined) return null;
  if (s.usageReadAt === null) return t("usage.ageUnknown");
  const min = Math.floor((now - s.usageReadAt) / 60_000);   // a clock step back gives < 1
  return min < 1 ? t("usage.ageNow") : t("usage.age", { ago: minutesText(min) });
}

// Contract Q: the firmware page's line about the board's usage screen; null while the
// board's answer to hello is not known (not open, or not asked yet).
export function usageScreenText(s: AppState): string | null {
  if (s.daemon !== "running" || s.board !== "open") return null;
  if (s.hello.status === "unknown" || s.hello.status === "asking") return null;
  return t(s.usageScreen ? "usage.screenYes" : "usage.screenNo");
}

// The board button: what pressing it does now, or null when there is nothing to do.
export function boardAction(s: AppState): { action: "release" | "attach"; label: string; enabled: boolean } | null {
  if (s.daemon !== "running" || s.board === "none") return null;
  // Contract U2: while firmware is written the port is the writer's.
  if (s.flashing) return { action: "attach", label: t("action.flashing"), enabled: false };
  if (s.board === "released") return { action: "attach", label: t("action.attach"), enabled: true };
  return { action: "release", label: t("action.release"), enabled: !s.transferring };
}

// The menu's rows for a state: label, and for rows that do something, what. `extra`: read-only
// lines under the board's (contract F1: the paid edition's battery line, shared/pro/battery-text.ts).
export interface TrayRow { label: string; enabled: boolean; act?: "settings" | "quit" | "release" | "attach"; separator?: true }
export function trayRows(s: AppState, now: number = Date.now(), extra: readonly string[] = []): TrayRow[] {
  const info = (label: string): TrayRow => ({ label, enabled: false });
  const rows: TrayRow[] = [info(boardText(s))];
  for (const line of extra) rows.push(info(line));
  rows.push(info(sessionsText(s)), info(usageText("5h", s.usage["5h"])), info(usageText("7d", s.usage["7d"])));
  const age = usageAgeText(s, now);
  if (age !== null) rows.push(info(age));
  rows.push({ label: "", enabled: false, separator: true });
  const b = boardAction(s);
  if (b !== null) rows.push({ label: b.label, enabled: b.enabled, act: b.action });
  rows.push({ label: t("tray.settings"), enabled: true, act: "settings" });
  rows.push({ label: "", enabled: false, separator: true });
  rows.push({ label: t("tray.quit"), enabled: !s.flashing, act: "quit" });
  return rows;
}

// The firmware page's lines about the protocol question: a headline and what to do.
// Plain words only: the protocol numbers and the build id are in the app's log
// (main/index.ts logHello), not on the page.
export function helloText(s: AppState): { tone: "ok" | "warn" | "muted"; head: string; detail: string } {
  const h = s.hello;
  if (s.daemon !== "running" || s.board !== "open" || h.status === "unknown") {
    return { tone: "muted", head: t("hello.waiting"), detail: "" };
  }
  if (h.status === "asking") return { tone: "muted", head: t("hello.asking"), detail: "" };
  if (h.status === "ok") return { tone: "ok", head: t("hello.ok", { fw: h.firmware ?? "?" }), detail: "" };
  if (h.status === "board-older") {
    return { tone: "warn", head: t("hello.boardOlder", { fw: h.firmware ?? "?" }), detail: t("hello.boardOlderDetail") };
  }
  if (h.status === "app-older") {
    return { tone: "warn", head: t("hello.appOlder", { fw: h.firmware ?? "?" }), detail: t("hello.appOlderDetail") };
  }
  return {
    tone: "warn", head: t("hello.unknown"),
    detail: t("hello.unknownDetail"),
  };
}
