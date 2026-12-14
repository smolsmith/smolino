// Contract I18N (docs/decisions/0010): the user's language choice, kept in ~/.smolino/lang.json
// (or SMOLINO_HOME) as {"lang": "auto" | "ko" | "en" | "ja" | "zh"}, private (0600) like the
// other notes of this app. Anything else in the file, or no file, is "auto": the first of the
// system's languages we have, else English (resolveLang). No `electron` import: index.ts passes
// the system's languages in (app.getPreferredSystemLanguages()).
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { ensurePrivateDir, writePrivateAtomic } from "../../../daemon/src/platform.ts";
import { smolinoHome } from "../../../daemon/src/config.ts";
import { isLangSetting, resolveLang, type Lang, type LangSetting } from "../shared/i18n/index.ts";

const MAX_BYTES = 256;
const langPath = (home: string): string => join(home, "lang.json");

// The file's bytes when it is a plain file of at most MAX_BYTES; null otherwise. The type and
// size are checked before anything is read (no link, FIFO or large file is read; review
// 2026-12-05), like readPlain in backup.ts.
function readSmall(file: string): string | null {
  try { if (!lstatSync(file).isFile()) return null; } catch { return null; }
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    const buf = Buffer.alloc(st.size + 1);
    let n = 0;
    for (let k; n < buf.length && (k = readSync(fd, buf, n, buf.length - n, n)) > 0;) n += k;
    return n === st.size ? buf.subarray(0, n).toString("utf8") : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

export function readLangSetting(home: string = smolinoHome()): LangSetting {
  try {
    const text = readSmall(langPath(home));
    if (text === null) return "auto";
    const v: unknown = JSON.parse(text);
    const l = typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>).lang : undefined;
    return isLangSetting(l) ? l : "auto";
  } catch {
    return "auto";
  }
}

// Throws when the file cannot be written (the caller keeps the language it had).
export function writeLangSetting(setting: LangSetting, home: string = smolinoHome()): void {
  if (!isLangSetting(setting)) throw new Error("not a language setting");
  ensurePrivateDir(home);
  writePrivateAtomic(langPath(home), JSON.stringify({ lang: setting }) + "\n");
}

export interface LangState { setting: LangSetting; lang: Lang }

export function langState(setting: LangSetting, systemTags: readonly string[]): LangState {
  return { setting, lang: resolveLang(setting, systemTags) };
}
