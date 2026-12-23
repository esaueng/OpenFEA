import { createPortal } from "react-dom";
import { AlertTriangle, ShieldCheck, ShieldQuestion } from "lucide-react";
import type { ReactNode } from "react";
import type { ResultSummary } from "@openfea/schema";
import { resultTierChip } from "../../../resultProvenance";
import type { ConditionalAssessment } from "../../../resultQuality";
import type { ResultCase } from "../../../state/resultView";
import { formatResultProvenanceLabel } from "../../../unitDisplay";

export function PartialConvergenceWarnings({ summary }: { summary: ResultSummary }) {
  return summary.diagnostics?.filter((diagnostic) => diagnostic.id === "partial-convergence").map((diagnostic) => (
    <p key={diagnostic.message} className="panel-warning" role="status"><AlertTriangle size={16} />{diagnostic.message}</p>
  ));
}

/**
 * On screen, Results puts its report and export actions in the panel footer, where the
 * other steps keep Continue; in server-rendered markup (and before the footer mounts)
 * they stay inline at the end of the panel, so nothing is ever lost.
 */
export function ResultActionsSlot({ slot, children }: { slot?: HTMLElement | null; children: ReactNode }) {
  return slot ? createPortal(<div className="result-actions-footer">{children}</div>, slot) : <>{children}</>;
}

const ASSESSMENT_ICON: Record<ConditionalAssessment["status"], typeof ShieldCheck> = {
  pass: ShieldCheck,
  conditional: ShieldQuestion,
  warning: AlertTriangle,
  fail: AlertTriangle,
  unknown: AlertTriangle
};

/** Which load case the verdict and the numbers below it belong to. */
export function ResultCaseLine({ cases, activeId }: { cases: readonly ResultCase[]; activeId: string }) {
  const active = cases.find(({ id }) => id === activeId);
  if (!active) return null;
  const worst = cases.find((item) => item.worst);
  return (
    <p className="result-case">
      Load case: <strong>{active.name}</strong>{active === worst ? ", the worst" : null}.{worst && active !== worst ? ` Worst: ${worst.name}, safety factor ${worst.safetyFactor}.` : null}
    </p>
  );
}

/** The verdict in one box: icon, statement and what it rests on. */
export function AssessmentCard({ assessment }: { assessment: ConditionalAssessment }) {
  const Icon = ASSESSMENT_ICON[assessment.status];
  return (
    <div className={`failure-assessment ${assessment.status}`}>
      <span className="assessment-icon"><Icon size={26} strokeWidth={1.8} aria-hidden="true" /></span>
      <span>
        <strong>{assessment.title}</strong>
        <small>{assessment.message}</small>
      </span>
    </div>
  );
}

/**
 * The verdict, tier and headline numbers. When the study changed after the run, a
 * green "Unlikely to yield" card used to stay exactly as confident as a current one
 * (only the banner and legend said otherwise); it now reads as outdated in place.
 */
export function ResultAnswer({ outdated, children }: { outdated: boolean; children: ReactNode }) {
  return (
    <div className={outdated ? "result-answer outdated" : "result-answer"}>
      {outdated && (
        <p className="result-outdated-label">
          <AlertTriangle size={14} aria-hidden="true" />
          <strong>Outdated</strong>
          <span>The study changed after this run. Re-run to update these values.</span>
        </p>
      )}
      {children}
    </div>
  );
}

/**
 * The visible provenance tier, beside the verdict and headline it qualifies. A
 * preview or estimate used to share the computed result's verdict card with only
 * a muted source line below it to tell them apart.
 */
export function ResultTierBadge({ summary }: { summary: ResultSummary }) {
  const chip = resultTierChip(summary.provenance);
  return (
    <p className="result-tier">
      <span className={`result-tier-chip ${chip.tone}`}>{chip.label}</span>
      {chip.tone !== "computed" && <span className="result-tier-note">{chip.description}</span>}
    </p>
  );
}

export function resultSourceLabelForPanel(resultSummary: ResultSummary): string {
  const label = formatResultProvenanceLabel(resultSummary.provenance);
  // Thermal provenance reads "OpenFEA Core Local" without the suffix; both are the
  // in-browser solver and read the same way the Run panel names it.
  return label === "OpenFEA Core Local (in-browser)" || label === "OpenFEA Core Local" ? "Local (in-browser)" : label;
}

export function rangeProgressPercent(value: number, min: number, max: number) {
  if (max <= min) return 0;
  return Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
}
