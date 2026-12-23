import type { Study } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
import { AlertTriangle, Check, ChevronRight, Circle, CircleDashed } from "lucide-react";
import { solvedLoads, studyHasGeneratedMesh } from "../../../runReadiness";
import { HOLD_TOO, type StripAction } from "../../../state/answerActions";
import { closingAction } from "../../../state/answerStrip";
import type { Gap } from "../../../state/gaps";
import type { SetupState } from "../../../state/workspaceState";
import { capitalize } from "../../../textCase";
import { displayUnitText, formatForce, type UnitSystem } from "../../../unitDisplay";
import { SectionTitle } from "../PanelChrome";

interface BeforeRunProps {
  study: Study;
  unitSystem: UnitSystem;
  gaps: readonly Gap[];
  setup: Pick<SetupState, "isChecking" | "findings">;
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
              const action = closingAction(gap, setup);
              return (
                <li key={gap.id}>
                  <button type="button" onClick={() => onAnswerAction?.(action)}>
                    <Icon className="before-run-open" size={14} aria-hidden="true" />
                    <span>{gap.task}{gap.missing ? null : <small>{gap.detail}</small>}</span>
                    {action.id === "hold_too" ? <strong>{HOLD_TOO}</strong> : <ChevronRight size={16} aria-hidden="true" />}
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
          {usedRows(study, unitSystem, gaps, setup).map(({ label, value, state = "done" }) => {
            const Icon = ROW_ICONS[state];
            return (
              <li key={label}>
                <Icon className={state === "open" ? "before-run-open" : undefined} size={14} aria-hidden="true" />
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

const ROW_ICONS = { done: Check, open: Circle, unknown: CircleDashed };

interface UsedRow {
  label: string;
  value: string;
  /** Open where something is missing, and unknown until a run tells. */
  state?: keyof typeof ROW_ICONS;
}

function usedRows(study: Study, unitSystem: UnitSystem, gaps: readonly Gap[], { isChecking, findings }: BeforeRunProps["setup"]): UsedRow[] {
  const { physics, usesLoads } = STUDY_TYPES[study.type];
  const { preset, summary } = study.meshSettings;
  const isMechanical = physics === "structural";
  return [
    ...(isMechanical && usesLoads ? [loadRow(study, unitSystem, gaps, findings?.totalForce ?? null)] : []),
    ...(isMechanical ? [{ label: "Held against all movement", ...heldState(study, isChecking, findings) }] : []),
    { label: "Mesh", value: `${capitalize(preset)}, ${studyHasGeneratedMesh(study) && summary?.nodes ? `${summary.nodes.toLocaleString()} nodes` : "made when it runs"}` }
  ];
}

function loadRow(study: Study, unitSystem: UnitSystem, gaps: readonly Gap[], totalForce: number | null): UsedRow {
  if (!study.loads.length) return gaps.some(({ missing }) => missing === "load") ? { label: "Loads", value: "None yet", state: "open" } : { label: "Loads", value: "None, a support moves the part" };
  const { cases, combinations } = solvedLoads(study);
  const count = (items: readonly unknown[], noun: string) => (items.length ? [`${items.length} ${noun}${items.length === 1 ? "" : "s"}`] : []);
  if (cases.length + combinations.length !== 1 || !cases[0]) return { label: "Loads", value: [...count(cases, "load case"), ...count(combinations, "combination")].join(" and ") || "None switched on" };
  const [loads] = cases;
  if (totalForce === null || (!totalForce && loads.length < 2)) return { label: "Loads", value: String(loads.length) };
  return { label: loads.length > 1 ? "Loads added up" : "Load", value: totalForce ? formatForce(totalForce, "N", unitSystem) : "0 N, they cancel out" };
}

function heldState({ constraints }: Study, isChecking: boolean, findings: SetupState["findings"]): Pick<UsedRow, "value" | "state"> {
  if (!constraints.length) return { value: "Not yet", state: "open" };
  if (isChecking) return { value: "Checking", state: "unknown" };
  if (findings?.movement) return { value: findings.movement.short, state: "open" };
  if (findings?.isHeld === false) return { value: "No, the last run found it free", state: "open" };
  return findings?.isHeld ? { value: "Yes" } : { value: "Checked when it runs", state: "unknown" };
}
