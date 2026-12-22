import { AlertTriangle, ChevronDown, CircleAlert, CircleCheck, Grid3X3, Play } from "lucide-react";
import type { Study } from "@openfea/schema";
import { QUALITY_STATUS_LABEL, type QualityLine, type QualityRemedy, type QualityStatus, type ResultQuality } from "../../resultQuality";
import { finerMeshSizing } from "../../state/meshCommands";
import { displayUnitText, formatLength, type UnitSystem } from "../../unitDisplay";
import { SectionTitle } from "./PanelChrome";
import "../../styles/result-quality.css";

const STATUS_ICON: Record<QualityStatus, typeof CircleCheck> = { pass: CircleCheck, check: CircleAlert, concern: AlertTriangle };

/**
 * Whether the numbers above can be relied on: one line per check, with what to do
 * for each open one. Concerns lead and passed checks fold away, so the list reads
 * as a to-do list and shrinks as the result improves. The first thing to do is a button.
 */
export function ResultQualityCard({ quality, study, unitSystem, canRun, onRemedy }: {
  quality: ResultQuality;
  study: Study;
  unitSystem: UnitSystem;
  /** Whether a run can start now, as for the run button of the top bar. */
  canRun: boolean;
  /** Left out for results that no longer belong to the study. */
  onRemedy?: (remedy: QualityRemedy) => void;
}) {
  const open = [...quality.lines.filter((line) => line.status === "concern"), ...quality.lines.filter((line) => line.status === "check")];
  const passed = quality.lines.filter((line) => line.status === "pass");
  return (
    <section className="result-quality" aria-label="Result quality">
      <SectionTitle>Result quality</SectionTitle>
      {open.length > 0 && <QualityList lines={open} />}
      {onRemedy && <RemedyButton lines={open} study={study} unitSystem={unitSystem} canRun={canRun} onRemedy={onRemedy} />}
      {passed.length > 0 && (
        <details className="result-quality-passed">
          <summary>
            <CircleCheck size={15} aria-hidden="true" />
            <span>{open.length ? `${passed.length} ${passed.length === 1 ? "check" : "checks"} passed` : quality.headline}</span>
            <ChevronDown size={15} aria-hidden="true" />
          </summary>
          <QualityList lines={passed} />
        </details>
      )}
    </section>
  );
}

function RemedyButton({ lines, study, unitSystem, canRun, onRemedy }: { lines: readonly QualityLine[]; study: Study; unitSystem: UnitSystem; canRun: boolean; onRemedy: (remedy: QualityRemedy) => void }) {
  const remedy = lines.find((line) => line.remedy)?.remedy;
  if (!remedy) return null;
  const finer = finerMeshSizing(study.meshSettings);
  if (remedy === "finer_mesh" && finer) {
    const mesh = finer.targetSizeMm === undefined ? `the ${finer.preset} mesh` : `${formatLength(finer.targetSizeMm, "mm", unitSystem)} elements`;
    return <button className="secondary wide" type="button" disabled={!canRun} onClick={() => onRemedy(remedy)}><Play size={15} aria-hidden="true" />Run again with {mesh}</button>;
  }
  return <button className="secondary wide" type="button" onClick={() => onRemedy(remedy)}><Grid3X3 size={15} aria-hidden="true" />{remedy === "finer_mesh" ? "Refine the mesh further" : "Check mesh convergence"}</button>;
}

function QualityList({ lines }: { lines: readonly QualityLine[] }) {
  return (
    <ul>
      {lines.map((line) => {
        const Icon = STATUS_ICON[line.status];
        return (
          <li key={line.id} data-status={line.status} data-check={line.id}>
            <Icon size={15} aria-hidden="true" />
            <span>{line.label}</span>
            <span className="result-quality-status">{QUALITY_STATUS_LABEL[line.status]}</span>
            <strong>{displayUnitText(line.value)}</strong>
            <small>{line.detail}</small>
          </li>
        );
      })}
    </ul>
  );
}
