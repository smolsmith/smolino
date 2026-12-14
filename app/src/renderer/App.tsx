import { useState } from "react";
import { pageExtras } from "#page-extras";
import type { AppState } from "../shared/api.ts";
import { boardText, sessionsText, usageAgeText, usageText } from "../shared/status-text.ts";
import { useAppState } from "./api.ts";
import { t } from "../shared/i18n/index.ts";
import type { ExtraPage } from "./extras.ts";
import { BoardPage } from "./pages/BoardPage.tsx";
import { ClaudePage } from "./pages/ClaudePage.tsx";
import { FirmwarePage } from "./pages/FirmwarePage.tsx";
import { GeneralPage } from "./pages/GeneralPage.tsx";

// The pages of the settings window, in the order of the side list (labels in the page's language).
// Contract F1: the paid edition's pages (#page-extras) go before the page each names.
type Page = Omit<ExtraPage, "before">;
const CORE: readonly Page[] = [
  { id: "board", label: () => t("nav.board"), view: (s: AppState) => <BoardPage state={s} /> },
  { id: "claude", label: () => t("nav.claude"), view: () => <ClaudePage /> },
  { id: "firmware", label: () => t("nav.firmware"), view: (s: AppState) => <FirmwarePage state={s} /> },
  { id: "general", label: () => t("nav.general"), view: (s: AppState) => <GeneralPage state={s} /> },
];
const PAGES: readonly Page[] = CORE.flatMap((p) => [...pageExtras.pages.filter((x) => x.before === p.id), p]);
type PageId = string;

function boardTone(s: AppState): "ok" | "warn" | "bad" {
  if (s.daemon !== "running") return "bad";
  return s.board === "open" ? "ok" : "warn";
}

export function App() {
  const state = useAppState();
  const [page, setPage] = useState<PageId>(PAGES[0]!.id);
  const current = PAGES.find((p) => p.id === page) ?? PAGES[0]!;
  if (state === null) return <div className="shell" />;
  // Contract F2: while the edition's gate is closed, its page alone.
  if (state.gate?.locked === true && pageExtras.Gate !== null) {
    return <div className="shell gate"><main className="page"><pageExtras.Gate state={state} /></main></div>;
  }
  const age = usageAgeText(state, Date.now());
  return (
    <div className="shell">
      <nav className="side">
        <div className="brand">{pageExtras.brand}</div>
        {PAGES.map((p) => (
          <button key={p.id} className={p.id === page ? "nav on" : "nav"} onClick={() => setPage(p.id)}>{p.label()}</button>
        ))}
        <div className="status">
          <div className={`dot ${boardTone(state)}`}>{boardText(state)}</div>
          <div>{sessionsText(state)}</div>
          <div>{usageText("5h", state.usage["5h"])}</div>
          <div>{usageText("7d", state.usage["7d"])}</div>
          {age !== null && <div className="muted small">{age}</div>}
        </div>
      </nav>
      <main className="page">{current.view(state)}</main>
    </div>
  );
}
