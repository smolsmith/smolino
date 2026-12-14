import { useEffect, useState } from "react";
import { pageExtras } from "#page-extras";
import type { AppState, BoardBackup, UpdateCheck } from "../../shared/api.ts";
import { backupTimeText, freeVerdictText, installBlockText } from "../../shared/fw-compare.ts";
import { boardText, helloText, usageScreenText } from "../../shared/status-text.ts";
import { t } from "../../shared/i18n/index.ts";
import { api } from "../api.ts";
import { Outcome, Progress, type Kind, type Result, type Writing } from "./firmware-parts.tsx";

// The running write and the last result, kept outside the page (App.tsx shows one page at a time,
// so this page is unmounted on another page): going away and back, also during a write, still
// shows the progress and then the result with the backup's path, while this window is open.
// The next write replaces the result.
type Run = { writing: Writing; result: Result };
let run: Run = { writing: null, result: null };
const watchers = new Set<(r: Run) => void>();
let following = false;
function setRun(change: (r: Run) => Run): void {
  run = change(run);
  for (const w of watchers) w(run);
}
function useRun(): Run {
  const [now, setNow] = useState(run);
  useEffect(() => {
    if (!following) {
      following = true;
      // For the window's life: a new stage starts its own count; progress belongs to the stage shown last.
      api.onFirmwareProgress((e) => {
        if (e.fw === "stage") setRun((r) => r.writing === null ? r : { ...r, writing: { ...r.writing, stage: e.stage, pct: null } });
        else if (e.fw === "progress") {
          const pct = e.total > 0 ? Math.floor((e.written * 100) / e.total) : 0;
          setRun((r) => r.writing === null ? r : { ...r, writing: { ...r.writing, pct } });
        }
      });
    }
    watchers.add(setNow);
    setNow(run);
    return () => { watchers.delete(setNow); };
  }, []);
  return now;
}

// Contract F1 (docs/decisions/0012): the free edition does not write over Smolino firmware
// (the update is the paid edition's). It only compares: a board with another build is told how
// to match it (restore the backup, then the first install).
function BuildCard({ check }: { check: UpdateCheck | null }) {
  if (check === null) return null;
  const verdict = freeVerdictText(check.verdict);
  return (
    <div className="card">
      <div className="strong">{t("fwp.buildHead")}</div>
      <p className={verdict.tone === "ok" ? "ok-text" : verdict.tone === "warn" ? "warn-text" : "muted"}>{verdict.head}</p>
      <p className="muted small">
        {t("fwp.boardFw", { tag: check.board?.tag ?? t("common.unknown") })}
        {check.bundled !== null && t("fwp.appFw", { tag: check.bundled.tag })}
      </p>
    </div>
  );
}

export function FirmwarePage({ state }: { state: AppState }) {
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const { writing, result } = useRun();
  // Asked again whenever the board's answer changes (attached, released, another build) or a
  // write starts or ends.
  const { status, firmware, elf } = state.hello;
  useEffect(() => {
    let live = true;
    void api.checkFirmware().then((c) => { if (live) setCheck(c); });
    return () => { live = false; };
  }, [state.board, status, firmware, elf, state.transferring, state.flashing, writing === null]);
  // Contract R: the backups the main process lists (asked again after every write).
  const [backups, setBackups] = useState<BoardBackup[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void api.listBackups().then((b) => {
      if (!live) return;
      setBackups(b);
      setChosen((c) => (c !== null && b.some((x) => x.name === c) ? c : (b[0]?.name ?? null)));
    });
    return () => { live = false; };
  }, [writing === null]);
  const start = async (kind: Kind, name?: string): Promise<void> => {
    setRun(() => ({ writing: { kind, stage: null, pct: null }, result: null }));
    try {
      const event = await (kind === "install" ? api.installFirmware()
        : kind === "restore" ? api.restoreFirmware(name ?? "") : api.writeFirmware());
      setRun((r) => ({ ...r, result: { kind, event } }));
    } finally {
      setRun((r) => ({ ...r, writing: null }));
    }
  };

  const hello = helloText(state);
  const usageLine = usageScreenText(state);
  // Contract U3: the install card is for a device that does not answer as smolino.
  const showInstall = check !== null && check.installBlock !== "is-smolino";
  // A finished install leaves a board that answers as smolino, which hides the button; its result
  // (with the backup's path) stays until the next write starts (run, while the window is open).
  const installDone = writing === null && result?.kind === "install";

  return (
    <section>
      <h1>{t("fwp.title")}</h1>
      <div className="card">
        <div className="strong">{boardText(state)}</div>
        <p className={hello.tone === "ok" ? "ok-text" : hello.tone === "warn" ? "warn-text" : "muted"}>{hello.head}</p>
        {hello.detail !== "" && <p className="muted small">{hello.detail}</p>}
        {usageLine !== null && <p className="muted small">{usageLine}</p>}
      </div>
      {pageExtras.UpdateCard !== null
        ? <pageExtras.UpdateCard check={check} writing={writing} result={result} start={(kind) => { void start(kind); }} />
        : <BuildCard check={check} />}
      {/* Also while an install runs: at "reconnect" the board already answers as smolino. */}
      {(showInstall || installDone || writing?.kind === "install") && (
        <div className="card">
          <div className="strong">{t("fwp.installHead")}</div>
          {showInstall && (
            <>
              <p className="muted">{t("fwp.installHelp")}</p>
              <div className="action-row">
                <button className="btn" disabled={!check.canInstall || writing !== null} onClick={() => { void start("install"); }}>
                  {t("fwp.install")}
                </button>
              </div>
              {writing === null && check.installBlock !== null && check.installBlock !== "flashing" && (
                <p className="muted small">{installBlockText(check.installBlock)}</p>
              )}
            </>
          )}
          {writing?.kind === "install" && <Progress writing={writing} />}
          {installDone && <Outcome result={result.event} />}
        </div>
      )}
      {/* Contract R: only the app's own backups (with their note) are listed. */}
      {(backups.length > 0 || writing?.kind === "restore" || result?.kind === "restore") && (
        <div className="card">
          <div className="strong">{t("fwp.restoreHead")}</div>
          <p className="muted">{t("fwp.restoreHelp")}</p>
          {backups.map((b) => (
            <label key={b.name} className="small" style={{ display: "block" }}>
              <input
                type="radio" name="backup" checked={chosen === b.name} disabled={writing !== null}
                onChange={() => setChosen(b.name)}
              />
              {" "}{backupTimeText(b.made)}{b.recovering ? t("fwp.recoveringNote") : ""}
            </label>
          ))}
          <div className="action-row">
            <button
              className="btn" disabled={chosen === null || writing !== null || state.transferring}
              onClick={() => { if (chosen !== null) void start("restore", chosen); }}
            >
              {t("fwp.restore")}
            </button>
          </div>
          {writing?.kind === "restore" && <Progress writing={writing} />}
          {writing === null && result?.kind === "restore" && <Outcome result={result.event} />}
        </div>
      )}
    </section>
  );
}
