import { isBucklingResultSummary, isModeShapeResultSummary, isStructuralResultSummary, type ResultField, type ResultVolumeMesh, type ResultVolumeState } from "@openfea/schema";
import { RESULT_FIELDS } from "@openfea/study-core";
import { pressureToPascals } from "@openfea/units";
import type { ResultVolumeField } from "./components/viewer/results/volumeSection";
import { modalPhaseFactor, SAFETY_FACTOR_DISPLAY_CAP, SAFETY_FACTOR_DISPLAY_FLOOR } from "./resultFields";
import type { ResultData } from "./state/resultSession";
import { shapeQuantityLabel } from "./state/resultView";
import { resultValueForUnits, type UnitSystem } from "./unitDisplay";
import type { ResultMode, StressComponent } from "./workspaceViewTypes";

/** What a section through the shown result can draw on the cut face: contours, or the reason there are none. */
export type SectionContours = { field: ResultVolumeField; note?: undefined } | { field?: undefined; note: string };

export interface SectionContoursInput {
  data: Pick<ResultData, "summary" | "volumeMesh" | "volumeStates">;
  resultMode: ResultMode;
  stressComponent: StressComponent;
  /** The shown transient frame, or the phase of the shown mode. */
  frameIndex: number;
  modeIndex: number;
  playing: boolean;
  unitSystem: UnitSystem;
  /** Strength that the safety factor divides by, when it is not the yield strength of each material. */
  strengthPascals?: number;
}

const RUN_AGAIN = "This result has no values inside the part. Run the simulation again to see contours on the cut face.";
const PLAYING = "Contours on the cut face show while the animation is paused.";

export function sectionContours(input: SectionContoursInput): SectionContours {
  const { data, resultMode, stressComponent } = input;
  const { volumeMesh: mesh, volumeStates: states } = data;
  if (resultMode === "contact_pressure") return { note: "Contact pressure acts on the surface only, so the cut face has no contours." };
  if (!mesh || !states?.length) return { note: RUN_AGAIN };
  if (input.playing) return { note: PLAYING };
  const state = shownState(input, states);
  if (!state) return { note: "This run is too large to keep values inside the part at every time step. The cut face has contours at the step with the highest stress." };
  const scalar = resultMode === "safety_factor" ? safetyFactors(mesh, state, input.strengthPascals) : fieldValues(state, resultMode, stressComponent, input.unitSystem);
  if (!scalar) return { note: missingFieldNote(input) };
  return { field: { ...solidOf(mesh), ...shownPhase(input, scalar, displacementOf(state, input.unitSystem)) } };
}

const solidOf = ({ nodePositions, connectivity, nodesPerElement }: ResultVolumeMesh) => ({ nodePositions, connectivity, nodesPerElement });

function shownState({ data: { summary }, frameIndex, modeIndex }: SectionContoursInput, states: ResultVolumeState[]): ResultVolumeState | undefined {
  if (isModeShapeResultSummary(summary)) return states.find((state) => state.modeIndex === modeIndex);
  if (isStructuralResultSummary(summary) && summary.transient) return states.find((state) => state.frameIndex === frameIndex);
  return states[0];
}

function fieldValues(state: ResultVolumeState, type: ResultMode, component: StressComponent, unitSystem: UnitSystem): Float32Array | undefined {
  const field = state.fields.find((candidate) => candidate.type === type && (type !== "stress" || candidate.component === component));
  return field && inDisplayUnits(field, field.values, unitSystem);
}

function displacementOf(state: ResultVolumeState, unitSystem: UnitSystem): Float32Array | undefined {
  const field = state.fields.find(({ type }) => type === "displacement" || type === "mode_shape");
  return field && state.displacement && inDisplayUnits(field, state.displacement, unitSystem);
}

function inDisplayUnits(field: Pick<ResultField, "type" | "units">, values: Float32Array, unitSystem: UnitSystem): Float32Array {
  if (resultValueForUnits(field, 1, unitSystem).units === field.units) return values;
  return values.map((value) => resultValueForUnits(field, value, unitSystem).value);
}

/** The same ratio and limits as the safety factor on the surface. */
function safetyFactors(mesh: ResultVolumeMesh, state: ResultVolumeState, strengthPascals: number | undefined): Float32Array | undefined {
  const stress = state.fields.find((field) => field.type === "stress" && field.component === "von_mises");
  if (!stress || (!mesh.yieldStrengths && strengthPascals === undefined)) return undefined;
  const strength = strengthPascals === undefined ? undefined : strengthPascals / pressureToPascals(1, stress.units);
  return stress.values.map((value, node) => {
    const limit = strength ?? mesh.yieldStrengths![node]!;
    if (!(limit > 0) || !(value > 0)) return SAFETY_FACTOR_DISPLAY_CAP;
    return Math.min(SAFETY_FACTOR_DISPLAY_CAP, Math.max(SAFETY_FACTOR_DISPLAY_FLOOR, limit / value));
  });
}

/** A mode shape is shown at one moment of its cycle; every other result as it is. */
function shownPhase({ resultMode, frameIndex }: SectionContoursInput, scalar: Float32Array, displacement: Float32Array | undefined): Pick<ResultVolumeField, "scalar" | "displacement"> {
  if (resultMode !== "mode_shape") return { scalar, ...(displacement ? { displacement } : {}) };
  const factor = modalPhaseFactor(frameIndex);
  return {
    scalar: scalar.map((value) => value * Math.abs(factor)),
    ...(displacement ? { displacement: displacement.map((value) => value * factor) } : {})
  };
}

function missingFieldNote({ data: { summary }, resultMode }: SectionContoursInput): string {
  const label = resultMode === "mode_shape" ? shapeQuantityLabel(isBucklingResultSummary(summary)) : RESULT_FIELDS[resultMode].label;
  const quantity = label.toLowerCase();
  if (isStructuralResultSummary(summary) && summary.transient) return `Inside the part, a run over time keeps von Mises stress and displacement only, so the cut face has no contours of ${resultMode === "stress" ? "this stress measure" : quantity}.`;
  return `This result has no ${resultMode === "stress" ? "values of this stress measure" : quantity} inside the part, so the cut face has no contours.`;
}
