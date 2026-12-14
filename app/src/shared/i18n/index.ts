// Contract I18N (docs/decisions/0010): the app's words in the user's language, for the main
// process (menu bar, dialogs) and the settings page alike. The main process sets the language
// from ~/.smolino/lang.json and the system's languages (main/lang.ts); the page from AppState.lang.
// The format and the language list are the daemon's (daemon/src/i18n/core.ts), so both speak
// the same way.
import { format, FALLBACK_LANG, isLang, type Catalog, type Lang, type Values } from "../../../../daemon/src/i18n/core.ts";
import { en } from "./en.ts";
import { ja } from "./ja.ts";
import { ko, type AppKey } from "./ko.ts";
import { zh } from "./zh.ts";

export {
  LANGS, LANG_NAMES, LANG_SETTINGS, isLang, isLangSetting, resolveLang, type Lang, type LangSetting,
} from "../../../../daemon/src/i18n/core.ts";
export type { AppKey };

export const APP_CATALOGS: Record<Lang, Catalog<AppKey>> = { ko, en, ja, zh };

let current: Lang = FALLBACK_LANG;

export function setLang(lang: unknown): void {
  current = isLang(lang) ? lang : FALLBACK_LANG;
}

export function getLang(): Lang {
  return current;
}

export function t(key: AppKey, values?: Values): string {
  return format(APP_CATALOGS[current][key] ?? ko[key], values);
}

// Sentences of one paragraph, joined the way the language does (a space, or nothing in
// Japanese and Chinese).
export function sentences(...parts: string[]): string {
  return parts.filter((p) => p !== "").join(t("sep.sentence"));
}

// A list of words ("a, b" / "a、b").
export function listText(items: readonly string[]): string {
  return items.join(t("sep.list"));
}
