// The keys the app's code names, for the free C1 (test/i18n.test.ts) and the paid C1
// (test/pro/i18n.test.ts). Contract F3: each edition counts its own code, so the public tree,
// which has no pro/ folders, passes the free test alone.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ko } from "../src/shared/i18n/ko.ts";

export const SRC = join(import.meta.dirname, "..", "src");

// The .ts/.tsx files under dir, without the catalogs; paid: only the pro/ folders' files, else
// none of them.
export function sources(dir: string, paid: boolean, inPro = false): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "i18n" ? [] : sources(p, paid, inPro || n === "pro");
    return /\.(ts|tsx)$/.test(n) && inPro === paid ? [p] : [];
  });
}

// Checks that every key the files name exists; returns how many t("…")/rich("…") sites it saw.
export function checkKeySites(files: string[]): number {
  let seen = 0;
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\b(?:t|rich)\("([\w.-]+)"/g)) {
      seen++;
      assert.ok(m[1]! in ko, `${file}: no key ${m[1]}`);
    }
    // Keys given as data ("x.y": maps of codes to keys) and in ternaries.
    for (const m of text.matchAll(/"((?:status|sessions|time|usage|action|tray|hello|sound|feature|verdict|block|iblock|refusal|stage|fw|r|dlg|main|pets|board|claude|fwp|general|nav|common|sep)\.[\w.-]+)"/g)) {
      assert.ok(m[1]! in ko, `${file}: no key ${m[1]}`);
    }
  }
  return seen;
}
