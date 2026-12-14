import { useEffect, useState } from "react";
import type { AppState, LoginStatus } from "../../shared/api.ts";
import { LANG_NAMES, LANGS, isLangSetting, t } from "../../shared/i18n/index.ts";
import { api } from "../api.ts";
import { pageExtras } from "#page-extras";

export function GeneralPage({ state }: { state: AppState }) {
  const [login, setLoginStatus] = useState<LoginStatus | null>(null);
  useEffect(() => { void api.getLogin().then(setLoginStatus); }, []);

  return (
    <section>
      <h1>{t("general.title")}</h1>
      <div className="card">
        <label className="row check">
          <div>
            <div className="strong">{t("general.loginHead")}</div>
            <p className="muted">
              {login !== null && !login.available ? t("general.loginUnavailable") : t("general.loginHelp")}
            </p>
          </div>
          <input type="checkbox" checked={login?.enabled ?? false} disabled={login === null || !login.available}
                 onChange={(e) => { void api.setLogin(e.target.checked).then(setLoginStatus); }} />
        </label>
      </div>
      {/* Contract I18N: the language; each language is named in itself. The new state redraws the page. */}
      <div className="card">
        <label className="row">
          <div>
            <div className="strong">{t("general.langHead")}</div>
            <p className="muted">{t("general.langHelp")}</p>
          </div>
          <select value={state.lang.setting}
                  onChange={(e) => { if (isLangSetting(e.target.value)) void api.setLanguage(e.target.value); }}>
            <option value="auto">{t("general.langAuto")}</option>
            {LANGS.map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
          </select>
        </label>
      </div>
      {pageExtras.GeneralCards !== null && <pageExtras.GeneralCards state={state} />}
    </section>
  );
}
