import { useCallback, useEffect, useState } from "react";
import type { ClaudeAction, ClaudeApplied, ClaudeChange, ClaudeFolder, ClaudePlan, ClaudeScan } from "../../shared/api.ts";
import { api } from "../api.ts";
import { t, type AppKey } from "../../shared/i18n/index.ts";
import { rich } from "../rich.tsx";

const SOURCE: Record<ClaudeFolder["source"], AppKey> = {
  env: "claude.source.env", default: "claude.source.default", scan: "claude.source.scan",
};
// Why a settings file is not offered, or why a write stopped (codes of daemon/src/claude);
// each code has its catalog key "claude.problem.<code>".
const PROBLEMS = [
  "not-json", "not-an-object", "hooks-shape", "bad-path", "unsupported-os", "not-in-applications", "check-failed", "link",
  "linked", "not-a-file", "other-owner", "too-large", "unreadable", "no-folder", "not-listed", "no-plan", "declined",
  "changed", "backup-failed", "write-failed", "verify-failed",
] as const;
const problemText = (code: string): string =>
  (PROBLEMS as readonly string[]).includes(code) ? t(`claude.problem.${code as (typeof PROBLEMS)[number]}`) : t("claude.problem.other", { code });

const HOOKS_TEXT = { installed: "claude.hooks.installed", update: "claude.hooks.update", absent: "claude.hooks.absent" } as const;
const STATUSLINE_TEXT = {
  installed: "claude.statusline.installed", update: "claude.statusline.update", none: "claude.statusline.none",
  other: "claude.statusline.other",
} as const;

function changeText(c: ClaudeChange): string {
  if (c.kind === "add-hook") return t("claude.addHook", { event: c.event }) + (c.matcher !== "" ? ` (${c.matcher})` : "");
  if (c.kind === "remove-hook") return t("claude.removeHook", { event: c.event }) + (c.matcher !== "" ? ` (${c.matcher})` : "");
  return t(c.kind === "set-statusline" ? "claude.setStatusline" : "claude.removeStatusline");
}

type Shown = { dir: string; plan: ClaudePlan; result: ClaudeApplied | null; writing: boolean };
type OkPlan = Extract<ClaudePlan, { ok: true }>;

// What a write did: done (and where the backup is), or why it stopped and how to go back.
function WriteResult({ result, file }: { result: ClaudeApplied; file: string }) {
  if (result.ok) {
    return (
      <p className="ok-text">
        {t("claude.written")}{result.backup !== null && <> {t("claude.backup")} <code className="path">{result.backup}</code></>}
        <span className="muted"> {t("claude.notLive")}</span>
      </p>
    );
  }
  return (
    <div className={result.problem === "declined" ? "muted" : "bad-text"}>
      <p>{problemText(result.problem)}</p>
      {result.backup !== null && (
        <div className="recover">
          <div>{t("claude.backupBefore")} <code className="path">{result.backup}</code></div>
          {result.problem === "verify-failed" ? (
            <>
              <div>{t("claude.verifyRestore")}</div>
              <code className="path block">cp "{result.backup}" "{file}"</code>
              <div>{t("claude.thenRescan")}</div>
            </>
          ) : <div>{t("claude.unchanged")}</div>}
        </div>
      )}
    </div>
  );
}

// The preview of one install or remove: the file, the backup, each change, then the buttons
// (until it is written) or what the write did.
function PlanPreview({ shown, plan, onWrite, onClose }: {
  shown: Shown; plan: OkPlan; onWrite: (s: Shown) => void; onClose: () => void;
}) {
  return (
    <div className="preview">
      <div className="strong">{t(plan.action === "install" ? "claude.previewInstall" : "claude.previewRemove")}</div>
      <div>{t("claude.fileToWrite")} <code className="path">{plan.file}</code></div>
      {plan.token === null ? <p>{t("claude.nothingToChange")}</p> : (
        <>
          <div>
            {plan.hadFile
              ? rich("claude.backupInFolder", { name: <code>{t("claude.backupName")}</code> })
              : t("claude.newFile")}
          </div>
          <ul className="changes">
            {plan.changes.map((c, i) => (
              <li key={i} className={c.kind.startsWith("add") || c.kind.startsWith("set") ? "add" : "del"}>
                <span>{changeText(c)}</span>
                <code>{c.command}</code>
              </li>
            ))}
          </ul>
          <p className="muted small">
            {t("claude.othersKept", { n: plan.otherHooks })}
            {plan.foreignStatusLine && t("claude.foreignStatusKept")}
            {plan.reformats && t("claude.reformats")}
          </p>
          {shown.result === null && (
            <div className="actions">
              <button className="btn primary" disabled={shown.writing} onClick={() => { onWrite(shown); }}>
                {t(plan.action === "install" ? "claude.writeInstall" : "claude.writeRemove")}
              </button>
              <button className="btn" disabled={shown.writing} onClick={onClose}>{t("claude.close")}</button>
            </div>
          )}
        </>
      )}
      {shown.result !== null && <WriteResult result={shown.result} file={plan.file} />}
    </div>
  );
}

// One settings folder: where it is, what is installed, the install / remove buttons, and the
// preview when it is the one open.
function FolderCard({ f, open, onPreview, onWrite, onClose }: {
  f: ClaudeFolder; open: Shown | null;
  onPreview: (dir: string, action: ClaudeAction) => void; onWrite: (s: Shown) => void; onClose: () => void;
}) {
  return (
    <div className="card">
      <div className="row">
        <div className="grow">
          <div className="strong path">{f.file}</div>
          <div className="muted small">{t(SOURCE[f.source])}{f.state === "no-file" ? t("claude.noFile") : ""}</div>
          {f.state === "problem" ? <p className="warn-text">{problemText(f.problem)}</p> : (
            <ul className="facts">
              <li className={f.hooks === "installed" ? "ok-text" : ""}>{t(HOOKS_TEXT[f.hooks])}</li>
              <li className={f.statusLine === "installed" ? "ok-text" : ""}>{t(STATUSLINE_TEXT[f.statusLine])}</li>
              <li className="muted">{t("claude.otherHooks", { n: f.otherHooks })}</li>
            </ul>
          )}
        </div>
        {f.state !== "problem" && (
          <div className="actions col">
            <button className="btn" disabled={f.hooks === "installed" && (f.statusLine === "installed" || f.statusLine === "other")}
                    onClick={() => { onPreview(f.dir, "install"); }}>
              {t(f.ourHooks > 0 || f.statusLine === "update" ? "claude.update" : "claude.install")}
            </button>
            <button className="btn" disabled={f.ourHooks === 0 && f.statusLine !== "installed" && f.statusLine !== "update"}
                    onClick={() => { onPreview(f.dir, "remove"); }}>
              {t("claude.remove")}
            </button>
          </div>
        )}
      </div>

      {open !== null && !open.plan.ok && <p className="bad-text">{problemText(open.plan.problem)}</p>}
      {open !== null && open.plan.ok && <PlanPreview shown={open} plan={open.plan} onWrite={onWrite} onClose={onClose} />}
    </div>
  );
}

export function ClaudePage() {
  const [scan, setScan] = useState<ClaudeScan | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);

  const rescan = useCallback(async (): Promise<void> => { setScan(await api.scanClaude()); }, []);
  useEffect(() => { void rescan(); }, [rescan]);

  async function preview(dir: string, action: ClaudeAction): Promise<void> {
    setShown({ dir, plan: await api.planClaude(dir, action), result: null, writing: false });
  }
  async function write(s: Shown): Promise<void> {
    if (!s.plan.ok || s.plan.token === null) return;
    setShown({ ...s, writing: true });
    const result = await api.applyClaude(s.plan.token);
    setShown({ ...s, result, writing: false });
    await rescan();
  }

  return (
    <section>
      <div className="title-row">
        <h1>{t("claude.title")}</h1>
        <button className="btn" onClick={() => { setShown(null); void rescan(); }}>{t("claude.rescan")}</button>
      </div>
      <p className="muted lead">{rich("claude.lead", { file: <code>settings.json</code> })}</p>
      {scan !== null && scan.folders.length === 0 && <div className="card muted">{t("claude.noFolders")}</div>}

      {scan?.folders.map((f) => (
        <FolderCard key={f.dir} f={f} open={shown !== null && shown.dir === f.dir ? shown : null}
                    onPreview={(dir, action) => { void preview(dir, action); }}
                    onWrite={(s) => { void write(s); }} onClose={() => setShown(null)} />
      ))}
    </section>
  );
}
