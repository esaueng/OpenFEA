import { isStructuralResultSummary } from "@openfea/schema";
import type { ResultField, ResultSummary } from "@openfea/schema";
import { RESULT_FIELDS } from "@openfea/study-core";
import { resultModesForSummary } from "../resultFields";
import { availableStressComponents } from "../resultSelection";
import { rebaseSafetyFactorSummary } from "../safetyFactorBasis";
import { formatResultNumber } from "../unitDisplay";
import type { ResultMode, StressComponent } from "../workspaceViewTypes";
import type { ResultData } from "./resultSession";

export const REPORT_CAPTURE_BUSY_TITLE = "Preparing report figures; the view switches briefly.";

/** One thing the colors of the part can show. */
export interface ResultQuantity {
  id: string;
  label: string;
  /** What a name alone does not say. */
  detail?: string;
  resultMode: ResultMode;
  stressComponent?: StressComponent;
}

const STRESS_MEASURES: Record<StressComponent, { label: string; detail: string }> = {
  von_mises: { label: "von Mises", detail: "For metals that yield. Averaged on the surface, so it can stay below Max stress" },
  principal_max: { label: "σ₁", detail: "Largest principal stress, above 0 in tension. For brittle parts" },
  principal_min: { label: "σ₃", detail: "Smallest principal stress, below 0 in compression" },
  max_shear: { label: "max shear", detail: "Half of σ₁ minus σ₃" }
};

export function resultQuantities(summary: ResultSummary, fields: ResultField[]): ResultQuantity[] {
  return resultModesForSummary(summary).flatMap((resultMode): ResultQuantity[] => {
    const { label } = RESULT_FIELDS[resultMode];
    if (resultMode !== "stress") return [{ id: resultMode, label, resultMode, ...(resultMode === "safety_factor" ? { detail: "Red below 1, orange and yellow up to 2, blue from 2" } : {}) }];
    return availableStressComponents(fields).map((stressComponent) => {
      const measure = STRESS_MEASURES[stressComponent];
      return { id: `${resultMode}:${stressComponent}`, label: `${label}, ${measure.label}`, detail: measure.detail, resultMode, stressComponent };
    });
  });
}

/** A load case, combination or envelope of the shown run. */
export interface ResultCase {
  id: string;
  name: string;
  /** Missing where the case is not in memory or has no safety factor. */
  safetyFactor?: string;
  worst: boolean;
}

/** `basisFactor` re-bases the stored safety factors to the study's choice. */
export function resultCases({ variants, variantRefs }: Pick<ResultData, "variants" | "variantRefs">, basisFactor: number): ResultCase[] {
  if (variantRefs.length < 2) return [];
  const cases = variantRefs.map(({ id, name, kind }) => {
    const held = variants.find((variant) => variant.id === id);
    const summary = held && rebaseSafetyFactorSummary(held.summary, basisFactor);
    const factor = summary && isStructuralResultSummary(summary) && summary.safetyFactor > 0 ? summary.safetyFactor : Number.POSITIVE_INFINITY;
    return { id, name: kind === "envelope" && !/envelope/i.test(name) ? `${name} · envelope` : name, isEnvelope: kind === "envelope", held: Boolean(held), factor };
  });
  // The envelope repeats the lowest factor of the others. A case that is not in memory could be lower still.
  const compared = cases.filter(({ isEnvelope }) => !isEnvelope);
  const lowest = compared.every(({ held }) => held) ? Math.min(...compared.map(({ factor }) => factor)) : Number.POSITIVE_INFINITY;
  const worst = compared.find(({ factor }) => Number.isFinite(factor) && factor === lowest);
  return cases.map(({ id, name, factor }) => ({
    id,
    name,
    ...(Number.isFinite(factor) ? { safetyFactor: formatResultNumber(factor) } : {}),
    worst: id === worst?.id
  }));
}
