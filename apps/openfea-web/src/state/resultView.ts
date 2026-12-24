import { isBucklingResultSummary, isStructuralResultSummary } from "@openfea/schema";
import type { BucklingResultSummary, ModalResultSummary, ResultField, ResultSummary } from "@openfea/schema";
import { RESULT_FIELDS } from "@openfea/study-core";
import { resultModesForSummary } from "../resultModes";
import { availableStressComponents } from "../resultSelection";
import { rebaseSafetyFactorSummary } from "../safetyFactorBasis";
import { formatDisplayNumber, formatResultNumber } from "../unitDisplay";
import type { ResultMode, StressComponent } from "../workspaceViewTypes";
import type { AnalysisAnswer } from "./analysisAnswers";
import type { JudgedCase } from "./answer";
import { caseSummaries, type ResultData } from "./resultSession";

export const REPORT_CAPTURE_BUSY_TITLE = "Preparing report figures; the view switches briefly.";

/** One thing the colors of the part can show. */
export interface ResultQuantity {
  id: string;
  label: string;
  /** What a name alone does not say. */
  detail?: string;
  resultMode: ResultMode;
  stressComponent?: StressComponent;
  /** The key that shows it. */
  shortcut?: "1" | "2";
}

const STRESS_MEASURES: Record<StressComponent, { label: string; detail: string }> = {
  von_mises: { label: "von Mises", detail: "For metals that yield. Averaged on the surface, so it can stay below the highest stress in the figures" },
  principal_max: { label: "σ₁", detail: "Largest principal stress, above 0 in tension. For brittle parts" },
  principal_min: { label: "σ₃", detail: "Smallest principal stress, below 0 in compression" },
  max_shear: { label: "max shear", detail: "Half of σ₁ minus σ₃" }
};

export function resultQuantityLabel(resultMode: ResultMode, stressComponent: StressComponent): string {
  const { label } = RESULT_FIELDS[resultMode];
  return resultMode === "stress" ? `${label}, ${STRESS_MEASURES[stressComponent].label}` : label;
}

export const shapeQuantityLabel = (isBuckling: boolean) => (isBuckling ? "Buckling shape" : "Vibration shape");

/** `chosen` is the stress measure that key 1 shows, where the result has it. */
export function resultQuantities(summary: ResultSummary, fields: ResultField[], chosen: StressComponent): ResultQuantity[] {
  return resultModesForSummary(summary).flatMap((resultMode): ResultQuantity[] => {
    if (resultMode !== "stress") {
      return [{
        id: resultMode,
        label: resultMode === "mode_shape" ? shapeQuantityLabel(isBucklingResultSummary(summary)) : resultQuantityLabel(resultMode, chosen),
        resultMode,
        ...(resultMode === "safety_factor" ? { detail: "Red below 1, orange and yellow up to 2, blue from 2" } : {}),
        ...(resultMode === "displacement" ? { detail: "Displacement: how far each point has moved", shortcut: "2" } : {})
      }];
    }
    const measures = availableStressComponents(fields);
    const first = measures.includes(chosen) ? chosen : measures[0];
    return measures.map((stressComponent) => ({
      id: `${resultMode}:${stressComponent}`,
      label: resultQuantityLabel(resultMode, stressComponent),
      detail: STRESS_MEASURES[stressComponent].detail,
      resultMode,
      stressComponent,
      ...(stressComponent === first ? { shortcut: "1" } : {})
    }));
  });
}

/** A load case, combination or envelope of the shown run. */
export interface ResultCase {
  id: string;
  name: string;
  /** Missing where what the case gave is not known or it has no safety factor, and for an envelope, which repeats the worst. */
  safetyFactor?: string;
  /** What a goal of another quantity found in it, where that decides. */
  found?: string;
  /** The one that decides, or without a goal the one with the lowest safety factor. */
  worst: boolean;
  /** Whether it misses the goal. */
  missed: boolean;
}

/** A shape the part vibrates or buckles in. */
export interface ResultShape {
  modeIndex: number;
  /** Counted from 1. */
  number: number;
  /** Its frequency, or how many times the load may be. */
  figure: string;
  /** Whether it misses the goal. */
  missed: boolean;
}

export function resultShapes(summary: BucklingResultSummary | ModalResultSummary, missed: ReadonlySet<number>): ResultShape[] {
  const figures = isBucklingResultSummary(summary)
    ? summary.modes.map(({ modeIndex, loadFactor }) => ({ modeIndex, figure: `${formatResultNumber(loadFactor)}×` }))
    : summary.modes.map(({ modeIndex, frequencyHz }) => ({ modeIndex, figure: `${formatDisplayNumber(frequencyHz)} Hz` }));
  return figures.map((shape, index) => ({ ...shape, number: index + 1, missed: missed.has(index + 1) }));
}

/** `basisFactor` re-bases the stored safety factors to the study's choice. */
export function resultCases({ variants, variantRefs }: Pick<ResultData, "variants" | "variantRefs">, basisFactor: number, judged: ReadonlyArray<Pick<JudgedCase, "variantId" | "safetyFactor" | "state" | "decides">> = []): ResultCase[] {
  if (variantRefs.length < 2) return [];
  const cases = caseSummaries({ variants, variantRefs }).map(({ id, name, kind, summary: stored }) => {
    const summary = stored && rebaseSafetyFactorSummary(stored, basisFactor);
    const own = summary && isStructuralResultSummary(summary) && summary.safetyFactor > 0 ? summary.safetyFactor : Number.POSITIVE_INFINITY;
    // Where the study has a goal, its answer leaves out the places whose stress has no value.
    const answered = judged.find((item) => item.variantId === id);
    const factor = answered ? answered.safetyFactor ?? Number.POSITIVE_INFINITY : own;
    const isKnown = Boolean(summary) && !(answered && answered.safetyFactor === undefined);
    return { id, missed: answered?.state === "missed", name: kind === "envelope" && !/envelope/i.test(name) ? `${name} · envelope` : name, isEnvelope: kind === "envelope", isKnown, factor };
  });
  // The one the answer hangs on need not have the lowest factor. Without an answer, one that is not known could be lower still.
  const compared = cases.filter(({ isEnvelope }) => !isEnvelope);
  const decidingId = compared.every(({ id }) => variants.some((variant) => variant.id === id)) ? judged.find(({ decides }) => decides)?.variantId : undefined;
  const lowest = compared.every(({ isKnown }) => isKnown) ? Math.min(...compared.map(({ factor }) => factor)) : Number.POSITIVE_INFINITY;
  const worstId = decidingId ?? compared.find(({ factor }) => Number.isFinite(factor) && factor === lowest)?.id;
  return cases.map(({ id, name, factor, isEnvelope, missed }) => ({
    id,
    name,
    ...(Number.isFinite(factor) && !isEnvelope ? { safetyFactor: formatResultNumber(factor) } : {}),
    worst: id === worstId,
    missed
  }));
}

/**
 * The cases as the shared rule judges them, with what the goal that decides found
 * in each. A factor against yield says nothing of a part that yields, and a part
 * that gives way has no figure at all.
 */
export function judgedCases(cases: readonly ResultCase[], { kind, checks, goals, limit, figuresAreUnreal }: AnalysisAnswer, yields: boolean): ResultCase[] {
  const missed = new Set(goals.flatMap(({ cases: solved }) => solved.filter(({ state }) => state === "missed").map(({ variantId }) => variantId)));
  const deciding = goals.find(({ decides }) => decides);
  const failing = kind === "no" ? (limit ?? deciding)?.place.variantId : undefined;
  if (failing) missed.add(failing);
  const isEveryCaseKnown = checks.every(({ id }) => id !== "cases");
  return cases.map((item) => {
    const { id, name } = item;
    const solved = deciding?.cases.find(({ variantId }) => variantId === id);
    if (deciding && solved) return { id, name, ...(deciding.key === "safetyFactor" && solved.value !== undefined ? { safetyFactor: solved.found } : { found: solved.found }), worst: isEveryCaseKnown && solved === deciding.cases[0], missed: missed.has(id) };
    return yields || figuresAreUnreal ? { id, name, worst: false, missed: missed.has(id) } : { ...item, missed: missed.has(id) };
  });
}
