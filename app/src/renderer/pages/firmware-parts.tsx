// Pieces of the firmware page that the paid edition's update card uses too (contract F1;
// moved out of pages/FirmwarePage.tsx without a change).
import type { FirmwareEvent, FirmwareStage } from "../../shared/api.ts";
import { firmwareResultText, firmwareStageText } from "../../shared/fw-compare.ts";
import { t } from "../../shared/i18n/index.ts";

// A write as the page follows it (contract U2): the main process asks the user and does it.
// kind: which button started it (contract U3: the first install shows in its own card; contract R:
// the restore too).
export type Kind = "update" | "install" | "restore";
export type Writing = { kind: Kind; stage: FirmwareStage | null; pct: number | null } | null;
export type Result = { kind: Kind; event: FirmwareEvent } | null;

export function Progress({ writing }: { writing: NonNullable<Writing> }) {
  const counted = writing.stage === "write" || writing.stage === "backup";
  return (
    <div className="progress after-action" role="progressbar" aria-valuenow={writing.pct ?? 0} aria-valuemin={0} aria-valuemax={100}>
      <div className="bar" style={{ width: `${counted ? (writing.pct ?? 0) : 0}%` }} />
      <span>
        {writing.stage === null ? t("fwp.choosing") : firmwareStageText(writing.stage)}
        {counted && writing.pct !== null ? ` ${writing.pct}%` : ""}
      </span>
    </div>
  );
}

export function Outcome({ result }: { result: FirmwareEvent }) {
  const outcome = firmwareResultText(result);
  if (outcome === null) return null;
  return (
    <div className="after-action">
      <p className={outcome.tone === "ok" ? "ok-text" : "bad-text"}>{outcome.head}</p>
      {outcome.detail !== "" && <p className="muted small">{outcome.detail}</p>}
    </div>
  );
}
