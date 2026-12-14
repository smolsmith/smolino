// Contract I18N (docs/decisions/0010): the daemon's catalogs and the shared message format.
//   C1  every catalog has exactly the Korean keys, the same placeholders, no empty message
//   C2  system language tags -> ko / en / ja / zh (Simplified only), the user's choice first
//   C3  placeholders and English plurals
//   C6  English, Japanese and Chinese messages have no Hangul (the pet import in the worker:
//       test/pro/i18n.test.ts, contract F1)
// Forbidden: a missing key, a placeholder one language lacks, a Traditional-Chinese system
// shown Simplified Chinese, Korean text in another language.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { format, LANGS, langOfTag, placeholders, resolveLang } from "../src/i18n/core.ts";
import { DAEMON_CATALOGS, currentLang, dt, setLang, setLangSource } from "../src/i18n/index.ts";
import { ko } from "../src/i18n/ko.ts";

const HANGUL = /[가-힣]/;

test("C1 every daemon catalog has the Korean keys and placeholders, nothing empty", () => {
  const keys = Object.keys(ko).sort();
  for (const lang of LANGS) {
    const c = DAEMON_CATALOGS[lang] as Record<string, string>;
    assert.deepEqual(Object.keys(c).sort(), keys, lang);
    for (const k of keys) {
      assert.ok(c[k]!.trim() !== "", `${lang} ${k} is empty`);
      assert.deepEqual(placeholders(c[k]!), placeholders((ko as Record<string, string>)[k]!), `${lang} ${k}`);
    }
  }
});

test("C2 language tags and the user's choice", () => {
  const cases: [string, string | null][] = [
    ["ko-KR", "ko"], ["ko", "ko"], ["en-US", "en"], ["en-GB", "en"], ["ja-JP", "ja"], ["ja", "ja"],
    ["zh-Hans-CN", "zh"], ["zh-CN", "zh"], ["zh", "zh"], ["zh-SG", "zh"], ["zh_CN", "zh"],
    ["zh-Hant-TW", null], ["zh-TW", null], ["zh-HK", null], ["zh-Hant", null], ["fr-FR", null], ["", null],
  ];
  for (const [tag, want] of cases) assert.equal(langOfTag(tag), want, tag);
  assert.equal(resolveLang("auto", ["fr-FR", "ja-JP", "ko-KR"]), "ja", "the first one we have");
  assert.equal(resolveLang("auto", ["zh-Hant-TW", "fr"]), "en", "Traditional Chinese -> English");
  assert.equal(resolveLang("auto", []), "en");
  assert.equal(resolveLang("ko", ["ja-JP"]), "ko", "the user's choice first");
});

test("C3 placeholders and English plurals", () => {
  assert.equal(format("{a} and {b}", { a: 1, b: "x" }), "1 and x");
  assert.equal(format("{n:# cell|# cells}", { n: 1 }), "1 cell");
  assert.equal(format("{n:# cell|# cells}", { n: 3 }), "3 cells");
  assert.equal(format("{n:# cell|# cells}", { n: 0 }), "0 cells");
  assert.equal(format("{missing}", {}), "{missing}", "left for the tests to see");
  assert.deepEqual(placeholders("{b} {a:x|y} {a}"), ["a", "b"]);
  setLang("en");
  assert.equal(dt("pet.rowSkipped", { row: "idle", n: 1 }), "Skipped 1 empty cell in the sheet's \"idle\" row.");
  assert.equal(dt("pet.rowSkipped", { row: "idle", n: 2 }), "Skipped 2 empty cells in the sheet's \"idle\" row.");
});

test("C6 no Hangul outside Korean; the language follows its source", () => {
  for (const lang of LANGS) {
    if (lang === "ko") continue;
    for (const [k, v] of Object.entries(DAEMON_CATALOGS[lang])) assert.ok(!HANGUL.test(v), `${lang} ${k}: ${v}`);
  }
  let l: "ko" | "ja" = "ja";
  setLangSource(() => l);
  assert.equal(currentLang(), "ja");
  assert.equal(dt("zip.notZip"), "zipファイルではありません。");
  l = "ko";
  assert.equal(dt("zip.notZip"), "zip 파일이 아니에요.");
  setLang("xx");
  assert.equal(currentLang(), "en", "an unknown language falls back to English");
});

