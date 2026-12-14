import { useState } from "react";
import { pageExtras } from "#page-extras";
import type { AppState } from "../../shared/api.ts";
import { boardAction, boardText } from "../../shared/status-text.ts";
import { t } from "../../shared/i18n/index.ts";
import { api } from "../api.ts";

export function BoardPage({ state }: { state: AppState }) {
  const [note, setNote] = useState("");
  const action = boardAction(state);

  async function press(): Promise<void> {
    if (action === null) return;
    setNote("");
    if (action.action === "attach") { await api.attachBoard(); return; }
    const r = await api.releaseBoard();
    if (r === "transferring") setNote(t("board.releaseRefused"));
  }

  return (
    <section>
      <h1>{t("board.title")}</h1>
      <div className="card">
        <div className="row">
          <div>
            <div className="strong">{boardText(state)}</div>
            <p className="muted">{t("board.releaseHelp")}</p>
          </div>
          {action !== null && (
            <button className="btn" disabled={!action.enabled} onClick={() => { void press(); }}>
              {t(action.action === "attach" ? "board.attach" : "board.release")}
            </button>
          )}
        </div>
        {note !== "" && <p className="warn-text">{note}</p>}
        {state.daemon === "other-daemon" && (
          <p className="warn-text">{t("board.otherDaemon")}</p>
        )}
      </div>

      {pageExtras.BoardCards !== null && <pageExtras.BoardCards state={state} />}
    </section>
  );
}
