// Contract I18N (docs/decisions/0010): the app's catalogs, the language file, the words in use.
//   C1  every app catalog has exactly the Korean keys, the same placeholders, no empty message;
//       every key the code names exists (t("..."), the per-code and per-scene keys)
//   C4  lang.json: the five settings round-trip; anything else (also a link, folder or FIFO) is
//       "auto"; the file is private
//   C6  in English, Japanese and Chinese, the menu, the firmware page's verdicts and results,
//       and the board-write dialogs' keys have no Hangul
// Forbidden: a missing key or placeholder in one language, a key named in the code that is not
// in the catalog, an unreadable or odd lang.json taken as a language, Korean text shown in
// another language.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { placeholders } from "../../daemon/src/i18n/core.ts";
import { APP_CATALOGS, LANGS, setLang, t } from "../src/shared/i18n/index.ts";
import { ko } from "../src/shared/i18n/ko.ts";
import { langState, readLangSetting, writeLangSetting } from "../src/main/lang.ts";
import { NO_STATE, type AppState, type FirmwareEvent } from "../src/shared/api.ts";
import { firmwareResultText, freeVerdictText, installBlockText, verdictText, writeBlockText } from "../src/shared/fw-compare.ts";
import { helloText, trayRows } from "../src/shared/status-text.ts";

import { checkKeySites, SRC, sources } from "./i18n-sites.ts";

const HANGUL = /[가-힣]/;

test("C1 every app catalog has the Korean keys and placeholders, nothing empty", () => {
  const keys = Object.keys(ko).sort();
  for (const lang of LANGS) {
    const c = APP_CATALOGS[lang] as Record<string, string>;
    assert.deepEqual(Object.keys(c).sort(), keys, lang);
    for (const k of keys) {
      // The sentence separator is empty in Japanese and Chinese on purpose.
      if (k !== "sep.sentence") assert.ok(c[k]!.trim() !== "", `${lang} ${k} is empty`);
      assert.deepEqual(placeholders(c[k]!), placeholders((ko as Record<string, string>)[k]!), `${lang} ${k}`);
    }
  }
});

test("C1 every key the app's code names exists", () => {
  // The free code alone (contract F3; the paid code's keys: test/pro/i18n.test.ts). 183 sites
  // on 2026-12-13.
  const seen = checkKeySites(sources(SRC, false));
  assert.ok(seen >= 150, `found ${seen} sites`);
  // Keys made from names: the Claude page's problem codes (the pets page's: test/pro/i18n.test.ts).
  const claude = readFileSync(join(SRC, "renderer", "pages", "ClaudePage.tsx"), "utf8");
  const list = /const PROBLEMS = \[([^\]]*)\]/.exec(claude)![1]!;
  const codes = [...list.matchAll(/"([\w-]+)"/g)].map((m) => m[1]!);
  assert.ok(codes.length >= 20);
  for (const c of codes) assert.ok(`claude.problem.${c}` in ko, c);
});

test("C4 lang.json: the five settings, anything else is auto, private file", () => {
  const home = mkdtempSync(join(tmpdir(), "smolino-lang-"));
  after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal(readLangSetting(home), "auto", "no file");
  for (const s of ["auto", "ko", "en", "ja", "zh"] as const) {
    writeLangSetting(s, home);
    assert.equal(readLangSetting(home), s);
  }
  if (process.platform !== "win32") assert.equal(statSync(join(home, "lang.json")).mode & 0o777, 0o600);
  for (const bad of ['{"lang":"fr"}', '{"lang":"zh-Hant"}', '{"lang":1}', '["ko"]', "null", "ko", "{", `{"lang":"ko","x":"${"y".repeat(300)}"}`]) {
    writeFileSync(join(home, "lang.json"), bad);
    assert.equal(readLangSetting(home), "auto", bad);
  }
  // Not a plain file: a folder, a link (to a valid file), a FIFO; read as "auto", never blocking.
  rmSync(join(home, "lang.json"));
  mkdirSync(join(home, "lang.json"));
  assert.equal(readLangSetting(home), "auto", "a folder");
  rmSync(join(home, "lang.json"), { recursive: true });
  writeFileSync(join(home, "real.json"), '{"lang":"ja"}');
  symlinkSync(join(home, "real.json"), join(home, "lang.json"));
  assert.equal(readLangSetting(home), "auto", "a link");
  rmSync(join(home, "lang.json"));
  if (process.platform !== "win32") {
    execFileSync("mkfifo", [join(home, "lang.json")]);
    assert.equal(readLangSetting(home), "auto", "a FIFO");
    rmSync(join(home, "lang.json"));
  }
  assert.throws(() => writeLangSetting("fr" as never, home));
  assert.deepEqual(langState("auto", ["zh-Hant-TW", "ja-JP"]), { setting: "auto", lang: "ja" });
  assert.deepEqual(langState("auto", ["fr-FR"]), { setting: "auto", lang: "en" });
  assert.deepEqual(langState("zh", ["ko-KR"]), { setting: "zh", lang: "zh" });
});

// The texts the app makes for a spread of states and events.
function shown(): string[] {
  const st = (o: Partial<AppState>): AppState => ({ ...NO_STATE, daemon: "running", ...o });
  const out: string[] = [];
  for (const s of [st({}), st({ board: "open", transferring: true }), st({ board: "released" }), st({ board: "open", flashing: true }),
    st({ board: "open", link: "ble", sessions: { total: 3, running: 1, waiting: 1, completed: true }, usage: { "5h": { pct: 40, min: 75 }, "7d": { pct: 2, min: 2880 } }, usageReadAt: 0 })]) {
    out.push(...trayRows(s, 600_000).map((r) => r.label));
  }
  for (const status of ["unknown", "asking", "ok", "board-older", "app-older", "no-answer"] as const) {
    const h = helloText(st({ board: "open", hello: { status, protocol: 2, firmware: "u1", elf: null } }));
    out.push(h.head, h.detail);
  }
  for (const v of [{ kind: "no-answer" }, { kind: "board-newer", higher: ["use", "sfx"] }, { kind: "update", gained: ["pet"] }, { kind: "same" }] as const) {
    const x = verdictText(v);
    out.push(x.head, x.detail);
    out.push(freeVerdictText(v).head);      // contract F1
  }
  for (const b of ["no-daemon", "not-smolino", "edition"] as const) out.push(writeBlockText(b));
  out.push(installBlockText("is-smolino"));
  const events: FirmwareEvent[] = [
    { fw: "done", ms: 7000, build: "same", mode: "install", backup: "/b/board-backup.bin" },
    { fw: "error", failure: "layout", wrote: false, mode: "install", install: "partitions" },
    { fw: "error", failure: "connect", wrote: false, mode: "restore" },
    { fw: "done", ms: 90_000, build: "same", mode: "restore" },
    { fw: "error", failure: "many-boards", wrote: false },
  ];
  for (const e of events) {
    const x = firmwareResultText(e)!;
    out.push(x.head, x.detail);
  }
  return out;
}

test("C6 no Hangul outside Korean: the menu, the firmware page, the dialogs", () => {
  setLang("ko");
  assert.ok(shown().some((x) => HANGUL.test(x)), "the Korean run is Korean");
  for (const lang of LANGS) {
    if (lang === "ko") continue;
    setLang(lang);
    for (const x of shown()) assert.ok(!HANGUL.test(x), `${lang}: ${x}`);
    for (const [k, v] of Object.entries(APP_CATALOGS[lang])) assert.ok(!HANGUL.test(v), `${lang} ${k}: ${v}`);
  }
  setLang("en");
  assert.equal(t("sessions.summary", { total: 1, running: 1, waiting: 0 }), "1 session · 1 working · 0 awaiting approval");
  assert.equal(t("time.dh", { d: 2, h: 3 }), "2 days 3 hr");
  setLang("ja");
  const r = firmwareResultText({ fw: "error", failure: "many-boards", wrote: false })!;
  assert.ok(!r.detail.includes("。 "), "Japanese sentences are joined without a space");
  setLang("xx");
  assert.equal(t("tray.quit"), "Quit Smolino", "an unknown language is English");
});
