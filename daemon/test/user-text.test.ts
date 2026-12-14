// Reasons the app shows as they are come from the daemon's catalog, in the user's language
// (contract I18N). The core's sites (contract F1: the paid part's are in
// test/pro/user-text.test.ts, which reads these files too).
// Forbidden: a hard-coded sentence reaching the app from the core.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ko } from "../src/i18n/ko.ts";

const SRC = join(import.meta.dirname, "..", "src");
const SITES: Record<string, RegExp> = {
  "bridge.ts": /(?:refuse|\.fail)\((["`])((?:(?!\1).)*)\1\)/g,   // one-argument calls (not refuse("pet", reason, ...))
  "main.ts": /reason: (["`])((?:(?!\1).)*)\1/g,
};

test("core: user-facing sites take no literal sentence and name existing keys (contract I18N)", () => {
  let seen = 0;
  for (const [file, re] of Object.entries(SITES)) {
    const text = readFileSync(join(SRC, file), "utf8");
    for (const m of text.matchAll(re)) assert.fail(`${file}: a literal reaches the user: ${m[2]}`);
    for (const m of text.matchAll(/dt\("([\w.]+)"/g)) {
      seen++;
      assert.ok(m[1]! in ko, `${file}: no key ${m[1]}`);
    }
  }
  assert.ok(seen >= 2, `found ${seen} sites`);
});
