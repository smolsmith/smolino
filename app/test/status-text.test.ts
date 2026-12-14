// The wording of the menu and the page (P4 step 3).
// Pass: every board / daemon state has its own line; counts and usage are the daemon's numbers.
// Forbidden: "연결됨" for a board that is not open; an enabled release row during a pet
// transfer; a board action offered when the app's daemon is not the one running.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LINE_PROTOCOL } from "../../daemon/src/hello.ts";
import { APP_LINE_PROTOCOL, NO_STATE, type AppState, type HelloStatus } from "../src/shared/api.ts";
import { boardAction, boardText, helloText, minutesText, sessionsText, trayRows, usageText } from "../src/shared/status-text.ts";
import { setLang } from "../src/shared/i18n/index.ts";

// Contract I18N: these tests check the Korean wording.
setLang("ko");

const st = (o: Partial<AppState>): AppState => ({ ...NO_STATE, daemon: "running", ...o });

test("S1 board line: one wording per state, 연결됨 only when open", () => {
  const lines = [
    boardText(st({ board: "open" })), boardText(st({ board: "open", transferring: true })),
    boardText(st({ board: "closed" })), boardText(st({ board: "released" })), boardText(st({ board: "none" })),
    boardText(st({ daemon: "other-daemon", board: "open" })), boardText(st({ daemon: "failed", board: "open" })),
  ];
  assert.equal(new Set(lines).size, lines.length);
  assert.deepEqual(lines.map((l) => l.includes("연결됨")), [true, true, false, false, false, false, false]);
});

test("S2 sessions and usage lines carry the numbers", () => {
  assert.equal(sessionsText(st({})), "세션 없음");
  assert.equal(sessionsText(st({ sessions: { total: 3, running: 2, waiting: 1, completed: false } })), "세션 3개 · 작업 중 2 · 승인 대기 1");
  assert.equal(sessionsText(st({ sessions: { total: 1, running: 0, waiting: 0, completed: true } })), "세션 1개 · 작업 중 0 · 승인 대기 0 · 완료");
  assert.equal(usageText("5h", { pct: 24, min: 75 }), "5시간 사용량 24% · 1시간 15분 뒤 초기화");
  assert.equal(usageText("7d", undefined), "7일 사용량: 정보 없음");
  assert.deepEqual([0, 1, 59, 60, 61, 1440, 1500, 20160].map(minutesText),
    ["1분 미만", "1분", "59분", "1시간", "1시간 1분", "1일", "1일 1시간", "14일"]);
});

test("S3 board action: release / attach, disabled while sending, absent without our daemon", () => {
  assert.deepEqual(boardAction(st({ board: "open" })), { action: "release", label: "보드 해제", enabled: true });
  assert.equal(boardAction(st({ board: "open", transferring: true }))?.enabled, false);
  assert.equal(boardAction(st({ board: "closed" }))?.action, "release");
  assert.equal(boardAction(st({ board: "released" }))?.action, "attach");
  assert.equal(boardAction(st({ board: "none" })), null);
  assert.equal(boardAction(st({ daemon: "other-daemon", board: "open" })), null);
  assert.equal(boardAction(st({ daemon: "failed" })), null);
});

test("S4 tray rows: four read-only lines, then the actions; settings and quit always there", () => {
  const rows = trayRows(st({ board: "open", usage: { "5h": { pct: 10, min: 5 } } }));
  assert.deepEqual(rows.slice(0, 4).map((r) => [r.enabled, r.act]), [[false, undefined], [false, undefined], [false, undefined], [false, undefined]]);
  assert.deepEqual(rows.filter((r) => r.act !== undefined).map((r) => r.act), ["release", "settings", "quit"]);
  const bare = trayRows({ ...NO_STATE, daemon: "other-daemon" });
  assert.deepEqual(bare.filter((r) => r.act !== undefined).map((r) => [r.act, r.enabled]), [["settings", true], ["quit", true]]);
});

test("S5 protocol check: each outcome has its own wording; nothing is claimed without an answer", () => {
  assert.equal(APP_LINE_PROTOCOL, LINE_PROTOCOL, "the page's number is the daemon's");
  const hello = (status: HelloStatus, protocol: number | null = null, firmware: string | null = null): AppState =>
    st({ board: "open", hello: { status, protocol, firmware } });
  const all: AppState[] = [hello("ok", 1, "p4"), hello("board-older", 0, "old"), hello("app-older", 2, "new"), hello("no-answer"), hello("asking"), hello("unknown")];
  const heads = all.map((s) => helloText(s).head);
  assert.equal(new Set(heads).size, heads.length);
  assert.deepEqual(all.map((s) => helloText(s).tone), ["ok", "warn", "warn", "warn", "muted", "muted"]);
  assert.ok(heads[0]!.includes("p4") && heads[1]!.includes("old") && heads[2]!.includes("new"));
  // The menu's board line says so only for the three outcomes that need attention.
  assert.deepEqual(all.map((s) => boardText(s) === "보드: 연결됨"), [true, false, false, false, true, true]);
  assert.equal(new Set(all.map(boardText)).size, 4);
  // A board that is not open: no version talk, whatever was last known.
  for (const board of ["closed", "released", "none"] as const) {
    assert.equal(helloText(st({ board, hello: { status: "ok", protocol: 1, firmware: "p4" } })).tone, "muted");
  }
  assert.equal(helloText({ ...hello("ok", 1, "p4"), daemon: "other-daemon" }).tone, "muted");
});

// Contract Q, step Q4: the "last updated" line and the firmware page's usage screen line.
// Forbidden: an age line when no usage window is known; an age claimed when the arrival
// time is not known; "지원" for a board that did not answer use=1, or before it answered.
test("Q4 usage age line and the board's usage screen", async () => {
  const { usageAgeText, usageScreenText } = await import("../src/shared/status-text.ts");
  const now = 1_800_000_000_000;
  const used = (readAt: number | null): AppState => st({ usage: { "5h": { pct: 10, min: 5 } }, usageReadAt: readAt });
  assert.equal(usageAgeText(st({ usageReadAt: now }), now), null, "no window, no line");
  assert.equal(usageAgeText(used(null), now), "마지막 갱신 시각 모름");
  assert.equal(usageAgeText(used(now), now), "마지막 갱신 방금");
  assert.equal(usageAgeText(used(now - 59_999), now), "마지막 갱신 방금");
  assert.equal(usageAgeText(used(now - 60_000), now), "마지막 갱신 1분 전");
  assert.equal(usageAgeText(used(now - 75 * 60_000), now), "마지막 갱신 1시간 15분 전");
  assert.equal(usageAgeText(used(now + 5_000), now), "마지막 갱신 방금", "a clock step back is not a negative age");
  assert.equal(usageAgeText(st({ usage: { "7d": { pct: 3, min: 900 } }, usageReadAt: now - 120_000 }), now), "마지막 갱신 2분 전");

  // The menu: the age line right under the two usage lines, read-only; none without usage.
  const rows = trayRows(used(now - 180_000), now);
  assert.deepEqual([rows[4]!.label, rows[4]!.enabled, rows[4]!.act], ["마지막 갱신 3분 전", false, undefined]);
  assert.equal(trayRows(st({}), now).filter((r) => r.label.startsWith("마지막 갱신")).length, 0);

  const open = (status: HelloStatus, usageScreen: boolean): AppState =>
    st({ board: "open", hello: { status, protocol: 2, firmware: "q1" }, usageScreen });
  assert.match(usageScreenText(open("ok", true))!, /^사용량 화면 지원/);
  assert.match(usageScreenText(open("ok", false))!, /^사용량 화면 없음/);
  assert.match(usageScreenText(open("no-answer", false))!, /^사용량 화면 없음/);
  assert.equal(usageScreenText(open("asking", true)), null);
  assert.equal(usageScreenText(open("unknown", true)), null);
  for (const board of ["closed", "released", "none"] as const) assert.equal(usageScreenText({ ...open("ok", true), board }), null);
  assert.equal(usageScreenText({ ...open("ok", true), daemon: "other-daemon" }), null);
  assert.deepEqual([NO_STATE.usageReadAt, NO_STATE.usageScreen], [null, false]);
});

// Contract U2: while firmware is written the menu neither attaches, releases nor quits.
test("S9 tray during a firmware write: board row and quit are off", () => {
  for (const board of ["open", "released", "closed"] as const) {
    const s = st({ board, flashing: true });
    assert.deepEqual(boardAction(s), { action: "attach", label: "펌웨어 쓰는 중…", enabled: false });
    const rows = trayRows(s, 0);
    assert.equal(rows.find((r) => r.act === "quit")?.enabled, false);
    assert.ok(!rows.some((r) => (r.act === "release" || r.act === "attach") && r.enabled));
  }
  assert.equal(trayRows(st({ board: "open" }), 0).find((r) => r.act === "quit")?.enabled, true);
  assert.match(helloText(st({ board: "open", hello: { status: "ok", protocol: APP_LINE_PROTOCOL, firmware: "u1", elf: null } })).head, /함께 쓸 수 있어요/);
});

// 2026-11-27: the menu and the page's board lines carry no development terms.
test("S10 board and hello lines in plain words", () => {
  const DEV = /데몬|포트|프로토콜|pio|npm|터미널|모니터|업로드/;
  const states: Partial<AppState>[] = [
    { daemon: "other-daemon" }, { daemon: "failed" }, { board: "open" }, { board: "released" }, { board: "closed" }, { board: "none" },
    ...(["ok", "board-older", "app-older", "no-answer", "asking"] as const).map((status) => ({ board: "open" as const, hello: { status, protocol: 2, firmware: "u1", elf: null } })),
  ];
  for (const o of states) {
    const s = st(o);
    const h = helloText(s);
    for (const t of [boardText(s), h.head, h.detail, boardAction(s)?.label ?? ""]) assert.ok(!DEV.test(t), t);
  }
});

// Contract BL4: a board reached over Bluetooth says so; USB stays "연결됨" as before.
test("T-BL4 board text names Bluetooth when that is the link", () => {
  assert.equal(boardText(st({ board: "open", link: "ble" })), "보드: 블루투스로 연결됨");
  assert.equal(boardText(st({ board: "open", link: "ble", transferring: true })), "보드: 블루투스로 연결됨 (펫 전송 중)");
  assert.equal(boardText(st({ board: "open", link: "usb" })), "보드: 연결됨");
});

// Contract F1: the paid edition's lines (its battery line) go right under the board's, read-only.
test("F1 tray rows: extra lines under the board line, none by default", () => {
  const s = st({ board: "open" });
  const plain = trayRows(s, 0);
  const more = trayRows(s, 0, ["a line", "another"]);
  assert.deepEqual(more.map((r) => r.label), [plain[0]!.label, "a line", "another", ...plain.slice(1).map((r) => r.label)]);
  assert.ok(more.slice(1, 3).every((r) => !r.enabled && r.act === undefined));
});
