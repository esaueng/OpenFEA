import type { Study } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
import { AlertTriangle, Check, ChevronRight, Circle } from "lucide-react";
import { studyHasGeneratedMesh } from "../../../runReadiness";
import type { StripAction } from "../../../state/answerActions";
import { closingAction } from "../../../state/answerStrip";
import type { Gap } from "../../../state/gaps";
import type { SetupState } from "../../../state/workspaceState";
import { capitalize, lowerFirst } from "../../../textCase";
import { displayUnitText, formatForce, type UnitSystem } from "../../../unitDisplay";
import { SectionTitle } from "../PanelChrome";

interface BeforeRunProps {
  study: Study;
  unitSystem: UnitSystem;
  gaps: readonly Gap[];
  setup: SetupState;
  onAnswerAction?: (action: StripAction) => void;
}

/** What is missing before the study can run, and what the run will use. */
export function BeforeRun({ study, unitSystem, gaps, setup, onAnswerAction }: BeforeRunProps) {
  return (
    <>
      {gaps.length ? (
        <section className="result-part before-run" aria-label="Missing">
          <SectionTitle>Missing</SectionTitle>
          <ul>
            {gaps.map((gap) => {
              const Icon = gap.missing ? Circle : AlertTriangle;
              return (
                <li key={gap.id}>
                  <button type="button" onClick={() => onAnswerAction?.(closingAction(gap, setup))}>
                    <Icon className="before-run-open" size={14} aria-hidden="true" />
                    <span>{gap.task}{gap.missing ? null : <small>{gap.detail}</small>}</span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <section className="result-part before-run" aria-label="What the run uses">
        <SectionTitle>What the run uses</SectionTitle>
        <ul>
          {usedRows(study, unitSystem, setup).map(({ label, value, isOpen }) => {
            const Icon = isOpen ? Circle : Check;
            return (
              <li key={label}>
                <Icon className={isOpen ? "before-run-open" : undefined} size={14} aria-hidden="true" />
                <span>{label}</span>
                <strong>{displayUnitText(value)}</strong>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}

interface UsedRow {
  label: string;
  value: string;
  isOpen?: boolean;
}

function usedRows(study: Study, unitSystem: UnitSystem, { isChecking, findings }: SetupState): UsedRow[] {
  const { physics, usesLoads } = STUDY_TYPES[study.type];
  const { preset, summary } = study.meshSettings;
  const isMechanical = physics === "structural";
  return [
    ...(isMechanical && usesLoads ? [loadRow(study, unitSystem, findings?.totalForce ?? null)] : []),
    ...(isMechanical ? [{ label: "Held against all movement", ...heldState(study, isChecking, findings) }] : []),
    { label: "Mesh", value: `${capitalize(preset)}, ${studyHasGeneratedMesh(study) && summary?.nodes ? `${summary.nodes.toLocaleString()} nodes` : "made when it runs"}` }
  ];
}

function loadRow({ loads, loadCases = [] }: Study, unitSystem: UnitSystem, totalForce: number | null): UsedRow {
  const cases = loadCases.filter(({ enabled, loadIds }) => enabled && loadIds.length);
  if (cases.length > 1) return { label: "Loads", value: `${cases.length} load cases` };
  if (!loads.length) return { label: "Total load", value: "None yet", isOpen: true };
  if (totalForce === null) return { label: "Loads", value: String(loads.length) };
  return { label: "Total load", value: formatForce(totalForce, "N", unitSystem) };
}

function heldState({ constraints }: Study, isChecking: boolean, findings: SetupState["findings"]): Pick<UsedRow, "value" | "isOpen"> {
  if (!constraints.length) return { value: "Not yet", isOpen: true };
  if (isChecking) return { value: "Checking" };
  if (findings?.movement) return { value: lowerFirst(findings.movement.short), isOpen: true };
  return { value: findings?.isHeld ? "Yes" : "Checked when it runs" };
}
