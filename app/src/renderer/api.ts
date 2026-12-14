// The page's only way to the main process: window.smolino, put there by the preload script.
import { useEffect, useState } from "react";
import type { AppState, SmolinoApi } from "../shared/api.ts";
import { setLang } from "../shared/i18n/index.ts";

declare global {
  interface Window { smolino: SmolinoApi }
}

export const api: SmolinoApi = window.smolino;

// The daemon's state, kept up to date for as long as the component is shown; null until the
// first answer (nothing is drawn from a made-up state). Contract I18N: each state sets the
// page's language (shared/i18n) before it is drawn, so a change in the General page or the
// main process redraws every page in the new language.
export function useAppState(): AppState | null {
  const [state, setState] = useState<AppState | null>(null);
  useEffect(() => {
    let live = true;
    const take = (s: AppState): void => {
      if (!live) return;
      setLang(s.lang.lang);
      document.documentElement.lang = s.lang.lang === "zh" ? "zh-Hans" : s.lang.lang;
      setState(s);
    };
    const stop = api.onState(take);
    void api.getState().then(take);
    return () => { live = false; stop(); };
  }, []);
  return state;
}
