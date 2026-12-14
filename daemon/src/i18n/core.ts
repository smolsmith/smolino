// Contract I18N (docs/decisions/0010): the four languages and the message format, shared by the
// daemon's messages (./index.ts) and the app's (app/src/shared/i18n/). Plain TypeScript, no Node:
// the settings page bundles it too.
//
// A message is a string with placeholders:
//   {name}            the value as text
//   {name:one|other}  English plurals: "one" when the value is 1, "other" otherwise; # in the
//                     chosen part is the value ("{n:# session|# sessions}")
// Korean, Japanese and Chinese have no plural forms and use {name} only.

export const LANGS = ["ko", "en", "ja", "zh"] as const;
export type Lang = (typeof LANGS)[number];
// The user's choice ("auto": the order of the system's languages).
export type LangSetting = Lang | "auto";
export const LANG_SETTINGS: readonly LangSetting[] = ["auto", ...LANGS];
export const FALLBACK_LANG: Lang = "en";

// Each language's name in itself (the language menu shows these in every language).
export const LANG_NAMES: Record<Lang, string> = { ko: "한국어", en: "English", ja: "日本語", zh: "简体中文" };

export const isLang = (v: unknown): v is Lang => typeof v === "string" && (LANGS as readonly string[]).includes(v);
export const isLangSetting = (v: unknown): v is LangSetting => v === "auto" || isLang(v);

// One system language tag ("ko-KR", "zh-Hans-CN", "en") -> ours, or null. Chinese is Simplified
// only: zh-Hant and the regions that write Traditional (TW, HK, MO) are not taken as "zh".
export function langOfTag(tag: string): Lang | null {
  const parts = tag.toLowerCase().replace(/_/g, "-").split("-");
  const base = parts[0];
  if (base === "zh") {
    if (parts.includes("hant")) return null;
    if (parts.includes("hans")) return "zh";
    if (parts.some((p) => p === "tw" || p === "hk" || p === "mo")) return null;
    return "zh";
  }
  return isLang(base) ? base : null;
}

// The language to use: the user's choice, or the first system language we have, or English.
export function resolveLang(setting: LangSetting, systemTags: readonly string[]): Lang {
  if (setting !== "auto") return setting;
  for (const tag of systemTags) {
    const l = langOfTag(tag);
    if (l !== null) return l;
  }
  return FALLBACK_LANG;
}

export type Values = Record<string, string | number>;

const PLACEHOLDER = /\{(\w+)(?::([^{}|]*)\|([^{}]*))?\}/g;

// Fills a message. A placeholder without a value is left as it is (the tests look for that).
export function format(template: string, values: Values = {}): string {
  return template.replace(PLACEHOLDER, (whole, name: string, one?: string, other?: string) => {
    const v = values[name];
    if (v === undefined) return whole;
    if (one === undefined || other === undefined) return String(v);
    return (v === 1 ? one : other).replace(/#/g, String(v));
  });
}

// The placeholder names in a message, sorted (the catalog test compares them across languages).
export function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1]!))].sort();
}

// A catalog per language, the Korean one being the list of keys.
export type Catalog<K extends string> = Record<K, string>;
