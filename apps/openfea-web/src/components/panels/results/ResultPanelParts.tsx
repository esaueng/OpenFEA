import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";
import type { ResultSummary } from "@openfea/schema";
import { resultTierChip } from "../../../resultProvenance";
import type { ConditionalAssessment } from "../../../resultQuality";
import type { SettingHelpId } from "../../../settingHelp";
import { formatResultProvenanceLabel } from "../../../unitDisplay";
import { SectionTitle } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";
import { ResultExportMenu, resultExportMenuItems, type ResultExportMenuSource } from "./ResultExportMenu";
import "../../../styles/result-panel.css";

export function PartialConvergenceWarnings({ summary }: { summary: ResultSummary }) {
  return summary.diagnostics?.filter((diagnostic) => diagnostic.id === "partial-convergence").map((diagnostic) => (
    <p key={diagnostic.message} className="panel-warning" role="status"><AlertTriangle size={16} />{diagnostic.message}</p>
  ));
}

type ResultActionsProps = ResultExportMenuSource & Pick<RightPanelProps, "footerSlot" | "reportError" | "pngExportError" | "htmlExportError" | "dataExportError">;

/** The downloads, in the panel's footer once it is mounted. */
export function ResultActions({ footerSlot, scope = "state", reportError, pngExportError, htmlExportError, dataExportError, ...source }: ResultActionsProps & { scope?: "state" | "mode" }) {
  const actions = (
    <>
      <ResultExportMenu items={resultExportMenuItems(source, scope)} />
      {[reportError, pngExportError, htmlExportError, dataExportError].filter(Boolean).map((error) => (
        <p key={error} className="panel-warning" role="alert"><AlertTriangle size={16} />{error}</p>
      ))}
    </>
  );
  return footerSlot ? createPortal(<div className="result-actions-footer">{actions}</div>, footerSlot) : actions;
}

/** What an analysis without a goal says of its result. */
export function AssessmentText({ assessment: { title, message } }: { assessment: ConditionalAssessment }) {
  return <p className="result-assessment"><strong>{title}.</strong> {message}</p>;
}

/** Where the numbers come from; the checks of the result say what that is good for. */
export function ResultTier({ summary }: { summary: ResultSummary }) {
  const chip = resultTierChip(summary.provenance);
  return <span className={`result-tier-chip ${chip.tone}`} title={chip.description}>{chip.label}</span>;
}

/** One part of a result panel, with a line above it. */
export function ResultPart({ title, helpId, outdated = false, children }: { title: string; helpId?: SettingHelpId; outdated?: boolean; children: ReactNode }) {
  return (
    <section className={outdated ? "result-part outdated" : "result-part"} aria-label={title}>
      <SectionTitle helpId={helpId}>{title}</SectionTitle>
      {children}
    </section>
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
