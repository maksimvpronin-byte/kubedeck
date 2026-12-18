import type { ResourceRow } from "../types";

export function isWarningEvent(row: ResourceRow): boolean {
  return String(row.type).toLowerCase() === "warning";
}

export function filterEventRows(rows: ResourceRow[], warningOnly: boolean): ResourceRow[] {
  return warningOnly ? rows.filter(isWarningEvent) : rows;
}

export function EventLogControls({
  total,
  warnings,
  warningOnly,
  onWarningOnly,
  onOpenProblems,
  t,
}: {
  total: number;
  warnings: number;
  warningOnly: boolean;
  onWarningOnly: (enabled: boolean) => void;
  onOpenProblems: () => void;
  t: (key: string) => string;
}) {
  return (
    <section className="diagnostic-bar" aria-label={t("nav.events")}>
      <p>{t("diagnostics.events.hint")}</p>
      <div className="segmented-control">
        <button type="button" className={warningOnly ? "" : "active"} aria-pressed={!warningOnly} onClick={() => onWarningOnly(false)}>
          {t("diagnostics.events.all")} · {total}
        </button>
        <button type="button" className={warningOnly ? "active" : ""} aria-pressed={warningOnly} onClick={() => onWarningOnly(true)}>
          {t("diagnostics.events.warnings")} · {warnings}
        </button>
      </div>
      <button type="button" className="secondary-btn" onClick={onOpenProblems}>
        {t("nav.problems")} →
      </button>
    </section>
  );
}
