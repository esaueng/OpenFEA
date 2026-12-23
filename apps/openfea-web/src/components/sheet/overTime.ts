import { finiteExtrema } from "@openfea/core";
import type { ResultField } from "@openfea/schema";
import { RESULT_FIELDS } from "@openfea/study-core";
import type { Positions } from "../../state/positions";
import { resultQuantityLabel } from "../../state/resultView";
import { resolveResultProbe, selectActiveResultField, stressComponentForField, type ResultProbePin } from "../../resultSelection";
import { lowerFirst } from "../../textCase";
import type { ResultMode, StressComponent } from "../../workspaceViewTypes";

type Quantity = { resultMode: ResultMode; stressComponent: StressComponent };
type SurfaceMesh = Parameters<typeof selectActiveResultField>[0]["surfaceMesh"];

export interface OverTime {
  label: string;
  units: string;
  /** The value of each saved moment that says most: the lowest of a safety factor. */
  values: number[];
  /** For each pin its value at each saved moment. */
  atPins: number[][];
}

/** One quantity at every saved moment, over the whole part and at the pinned points. */
export function overTime(fields: ResultField[], frameIndexes: Positions["frameIndexes"], { resultMode, stressComponent }: Quantity, surfaceMesh: SurfaceMesh, pins: readonly ResultProbePin[] = []): OverTime | null {
  const isLowest = RESULT_FIELDS[resultMode].governing === "min" || (resultMode === "stress" && stressComponent === "principal_min");
  const moments = frameIndexes.map((frameIndex) => {
    const onSurface = selectActiveResultField({ fields, resultMode, stressComponent, surfaceMesh, frameIndex }).scalarField;
    // The stress of the elements is the one that is judged. On the surface it is averaged.
    const inElements = fields.find((field) => field.frameIndex === frameIndex && field.type === resultMode && field.location === "element" && (resultMode !== "stress" || stressComponentForField(field) === stressComponent));
    return { onSurface, whole: inElements ?? onSurface };
  });
  const [first] = moments;
  if (!first?.whole) return null;
  return {
    label: resultMode === "displacement" ? "Largest movement" : `${isLowest ? "Lowest" : "Highest"} ${lowerFirst(resultQuantityLabel(resultMode, stressComponent))}`,
    units: resultMode === "safety_factor" ? "" : first.whole.units,
    values: moments.map(({ whole }) => {
      // An element without stress has a factor of zero.
      const range = whole && finiteExtrema(whole.values, (value) => (resultMode === "safety_factor" && value === 0 ? Number.NaN : value));
      return (isLowest ? range?.min : range?.max) ?? (resultMode === "safety_factor" ? Infinity : 0);
    }),
    atPins: pins.map((pin) => moments.map(({ onSurface }) => resolveResultProbe(pin, onSurface, surfaceMesh)?.value ?? Number.NaN))
  };
}
