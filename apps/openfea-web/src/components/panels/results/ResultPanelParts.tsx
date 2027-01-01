import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import type { DisplayModel, MeshSummary, ResultSummary, Study } from "@openfea/schema";
import { resultTierChip, solverMethodLabel } from "../../../resultProvenance";
import type { SettingHelpId } from "../../../settingHelp";
import { formatMeshSourceLabel, formatResultProvenanceLabel, solverMethodForResult } from "../../../unitDisplay";
import { Collapsible, Info, PanelWarning, SectionTitle } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";
import { ResultExportMenu, type ResultExportMenuSource } from "./ResultExportMenu";
import "../../../styles/result-panel.css";

type ResultActionsProps = ResultExportMenuSource & Pick<RightPanelProps, "footerSlot" | "reportError" | "pngExportError" | "htmlExportError" | "dataExportError">;

/** The downloads, in the panel's footer once it is mounted. */
export function ResultActions({ footerSlot, scope = "state", reportError, pngExportError, htmlExportError, dataExportError, ...source }: ResultActionsProps & { scope?: "state" | "mode" }) {
  const actions = (
    <>
      <ResultExportMenu {...source} scope={scope} />
      {[reportError, pngExportError, htmlExportError, dataExportError].filter(Boolean).map((error) => (
        <PanelWarning key={error} ref={bringIntoView} role="alert">{error}</PanelWarning>
      ))}
    </>
  );
  return footerSlot ? createPortal(<div className="result-actions-footer">{actions}</div>, footerSlot) : actions;
}

/** A message can come below what a low sheet shows. */
const bringIntoView = (message: Element | null) => message?.scrollIntoView?.({ block: "nearest" });

/** Stands beside the title only where the numbers are not simply those of the study as it is. The checks of the result say what that means. */
export function ResultSource({ summary, isOutdated }: { summary: ResultSummary; isOutdated: boolean }) {
  const { tone, label, description } = resultTierChip(summary.provenance);
  if (tone !== "computed") return <span className={`result-source ${tone}`} title={description}>{label}</span>;
  return isOutdated ? <span className="result-source" title="The study was changed after this run.">Outdated</span> : null;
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

/** How the figures were made. `children` are what one analysis has besides. */
export function RunDetails({ summary, study, displayModel, solverMeshSummary, children }: { summary: ResultSummary; study: Study; displayModel: DisplayModel; solverMeshSummary?: MeshSummary; children?: ReactNode }) {
  // The study can have another mesh by now. Only results from before the record have no other figures.
  const recorded = summary.solveRecord?.mesh;
  const mesh = solverMeshSummary ?? (recorded ? { ...recorded, source: "core_solver" } : study.meshSettings.summary);
  const method = solverMethodLabel(solverMethodForResult(summary, study));
  return (
    <Collapsible title="Run details" subtitle={method}>
      <Info label="Result source" value={resultSourceLabel(summary)} />
      <Info label="Mesh source" value={formatMeshSourceLabel(summary.provenance?.meshSource, displayModel)} />
      {mesh && <Info label="Nodes" value={meshCount(mesh.nodes, mesh)} />}
      {mesh && <Info label="Elements" value={meshCount(mesh.elements, mesh)} />}
      <Info label="Solver method" value={method} />
      {children}
    </Collapsible>
  );
}

/** Before a mesh is made its preset only plans the counts. */
function meshCount(count: number, { source }: Pick<MeshSummary, "source">): string {
  return `${count.toLocaleString()}${source === "core_solver" ? "" : " (est.)"}`;
}

function resultSourceLabel(resultSummary: ResultSummary): string {
  const label = formatResultProvenanceLabel(resultSummary.provenance);
  // Heat results saved before they carried a runner version read "OpenFEA Core Local"
  // without the suffix; both are the in-browser solver and read the same way the
  // Run panel names it.
  return label === "OpenFEA Core Local (in-browser)" || label === "OpenFEA Core Local" ? "Solved in this browser" : label;
}

export function rangeProgressPercent(value: number, min: number, max: number) {
  if (max <= min) return 0;
  return Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
}
