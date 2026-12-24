import { finiteExtrema } from "@openfea/core";
import type { ResultField, StudyGoal } from "@openfea/schema";
import { RESULT_FIELDS } from "@openfea/study-core";
import { valueText } from "./goals";
import type { Positions } from "./positions";
import { resultQuantityLabel } from "./resultView";
import { resolveResultProbe, selectActiveResultField, stressComponentForField, type ResultProbePin } from "../resultSelection";
import { lowerFirst } from "../textCase";
import { lengthForUnits, type UnitSystem } from "../unitDisplay";
import { valueCurve, type ValueCurve } from "../valueCurve";
import type { ResultMode, StressComponent } from "../workspaceViewTypes";

type Quantity = { resultMode: ResultMode; stressComponent: StressComponent };
type SurfaceMesh = Parameters<typeof selectActiveResultField>[0]["surfaceMesh"];

export interface OverTime {
  /** "Stress, max shear", and with what is read of it "Highest stress, max shear". */
  name: string;
  label: string;
  units: string;
  /** Only the values of the surface are kept, which are averaged there. */
  isAveraged: boolean;
  /** The value of each saved moment that says most: the lowest of a safety factor. */
  values: number[];
  /** For each pin its value at each saved moment. */
  atPins: number[][];
}

/** One quantity at every saved moment, over the whole part and at the pinned points. */
export function overTime(fields: ResultField[], frameIndexes: Positions["frameIndexes"], { resultMode, stressComponent }: Quantity, surfaceMesh: SurfaceMesh, pins: readonly ResultProbePin[] = []): OverTime | null {
  const isFactor = resultMode === "safety_factor";
  const isLowest = RESULT_FIELDS[resultMode].governing === "min" || (resultMode === "stress" && stressComponent === "principal_min");
  const moments = frameIndexes.map((frameIndex) => {
    const onSurface = selectActiveResultField({ fields, resultMode, stressComponent, surfaceMesh, frameIndex }).scalarField;
    // The stress of the elements is the one that is judged. On the surface it is averaged.
    const inElements = fields.find((field) => field.frameIndex === frameIndex && field.type === resultMode && field.location === "element" && (resultMode !== "stress" || stressComponentForField(field) === stressComponent));
    return { onSurface, whole: inElements ?? onSurface };
  });
  const [first] = moments;
  if (!first?.whole) return null;
  const name = resultQuantityLabel(resultMode, stressComponent);
  const values = moments.map(({ whole }) => {
    // An element without stress has a factor of zero.
    const range = whole && finiteExtrema(whole.values, (value) => (isFactor && value === 0 ? Number.NaN : value));
    return (isLowest ? range?.min : range?.max) ?? (isFactor ? Infinity : 0);
  });
  return {
    name,
    label: resultMode === "displacement" ? "Largest movement" : `${isLowest ? "Lowest" : "Highest"} ${lowerFirst(name)}`,
    units: isFactor ? "" : first.whole.units,
    isAveraged: (isFactor || resultMode === "stress") && first.whole.location === "node",
    values,
    // While nothing is loaded the surface has a very high factor in place of none.
    atPins: pins.map((pin) => moments.map(({ onSurface }, index) => (values[index] === Infinity ? Infinity : resolveResultProbe(pin, onSurface, surfaceMesh)?.value ?? Number.NaN)))
  };
}

/** Safety factors go to infinity while nothing is loaded. The scale ends where they stop to matter. */
const FACTOR_REACH = 4;

/** The curve through the saved moments, with what is asked of its values. */
export function curveOverTime(seconds: readonly number[], values: readonly number[], resultMode: ResultMode, { maxDisplacementMm, safetyFactor }: StudyGoal, unitSystem: UnitSystem): { curve: ValueCurve; asked?: string } {
  const isFactor = resultMode === "safety_factor";
  const asked = resultMode === "displacement" && maxDisplacementMm !== undefined ? { value: lengthForUnits(maxDisplacementMm, "mm", unitSystem).value, text: `at most ${valueText(maxDisplacementMm, "length", unitSystem)}` }
    : isFactor && safetyFactor !== undefined ? { value: safetyFactor, text: `at least ${valueText(safetyFactor, "ratio", unitSystem)}` }
      : undefined;
  const lowest = Math.min(...values);
  const top = isFactor ? FACTOR_REACH * Math.max(Number.isFinite(lowest) ? lowest : 1, asked?.value ?? 1) : undefined;
  return { curve: valueCurve(seconds, values, { asked: asked?.value, top }), asked: asked?.text };
}
