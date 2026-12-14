// Contract I18N (docs/decisions/0010): the daemon's messages in the user's language.
// The language comes from a source the front end sets (startDaemon's `lang` option, the pet
// worker's request); without one the daemon speaks English (the command line).
import { format, FALLBACK_LANG, isLang, type Catalog, type Lang, type Values } from "./core.ts";
import { en } from "./en.ts";
import { ja } from "./ja.ts";
import { ko, type DaemonKey } from "./ko.ts";
import { zh } from "./zh.ts";

export const DAEMON_CATALOGS: Record<Lang, Catalog<DaemonKey>> = { ko, en, ja, zh };
export type { DaemonKey };

let source: () => Lang = () => FALLBACK_LANG;

// The front end's language, read each time a message is made (it may change while running).
export function setLangSource(get: () => Lang): void {
  source = get;
}

// A fixed language (the pet worker gets it with each request).
export function setLang(lang: unknown): void {
  const l: Lang = isLang(lang) ? lang : FALLBACK_LANG;
  source = () => l;
}

export function currentLang(): Lang {
  const l = source();
  return isLang(l) ? l : FALLBACK_LANG;
}

export function dt(key: DaemonKey, values?: Values): string {
  return format(DAEMON_CATALOGS[currentLang()][key] ?? ko[key], values);
}
