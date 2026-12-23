import type { ResultField } from "@openfea/schema";
import { type ResolvedResultColorScale, SAFETY_FACTOR_FIXED_RANGE, SAFETY_FACTOR_LIMIT } from "../../../resultColorScale";
import { formatDeformationFactor, type SurfaceDeformation } from "../../../resultDeformation";
import { formatResultValue } from "../../../resultFields";
import { resultQuantityLabel } from "../../../state/resultView";
import { lengthForUnits, stressForUnits, type UnitSystem } from "../../../unitDisplay";
import type { ResultMode, StressComponent } from "../../../workspaceViewTypes";

/** Below this share of the scale's largest value, a tick is written "4.3e-5": all its zeros do not fit under the bar. */
const SMALL_TICK_SHARE = 1e-3;
/** Below this share it is rounding of the solver, not stress: unloaded material reads "0", not "4.3e-13". */
const ZERO_TICK_SHARE = 1e-6;

export function legendTickLabels(minValue: number, maxValue: number) {
  const largest = Math.max(Math.abs(minValue), Math.abs(maxValue));
  const small = SMALL_TICK_SHARE * largest;
  return [0, 0.25, 0.5, 0.75, 1].map((tick) => {
    const value = minValue + (maxValue - minValue) * tick;
    if (Math.abs(value) < ZERO_TICK_SHARE * largest) return "0";
    return value !== 0 && Math.abs(value) < Math.min(small, 1e-2) ? value.toExponential(1) : formatResultValue(value);
  });
}

/** Shown in place of the scale's numbers when there is no result range to label. */
export const RESULT_LEGEND_NO_VALUE = "—";

const SUPERSCRIPT_DIGITS: Record<string, string> = { "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };

/** The power of ten the legend factors out of its ticks: an engineering exponent (a multiple
 *  of three) for ranges below 0.01 or at a million and over, else 0. Without it a 0-0.0013
 *  range printed "0.00003152" beside "0.0007165": different lengths, unreadable at a glance. */
export function legendTickExponent(minValue: number, maxValue: number): number {
  const magnitude = Math.max(Math.abs(minValue), Math.abs(maxValue));
  if (!Number.isFinite(magnitude) || magnitude === 0) return 0;
  if (magnitude >= 1e-2 && magnitude < 1e6) return 0;
  return 3 * Math.floor(Math.log10(magnitude) / 3);
}

/** "×10⁻³" for an exponent, "" for none. */
export function legendTickMultiplier(exponent: number): string {
  if (!exponent) return "";
  return `×10${String(exponent).split("").map((character) => SUPERSCRIPT_DIGITS[character] ?? character).join("")}`;
}

/** Five labels at 0/25/50/75/100% of the bar. Three left the bar's quarters unreadable on
 *  any non-trivial gradient; the flat scale drops the two quarter labels where they are long.
 *  Out-of-range magnitudes share one factored exponent and three significant figures. */
export function displayedLegendTickLabels(minValue: number, maxValue: number) {
  const exponent = legendTickExponent(minValue, maxValue);
  if (!exponent) return legendTickLabels(minValue, maxValue);
  const factor = 10 ** exponent;
  return [0, 0.25, 0.5, 0.75, 1].map((tick) => {
    const scaled = (minValue + (maxValue - minValue) * tick) / factor;
    return scaled === 0 ? "0" : String(Number(scaled.toPrecision(3)));
  });
}

export type ResultLegendTick = { position: number; label: string; minor?: boolean };

/** The ticks the legend draws for a scale: its fixed band edges for the absolute
 *  safety-factor scale, five evenly spaced values otherwise. */
export function resultLegendTicks(scale: Pick<ResolvedResultColorScale, "type" | "min" | "max">): ResultLegendTick[] {
  if (scale.type === "safety_factor" && scale.min === SAFETY_FACTOR_FIXED_RANGE.min && scale.max === SAFETY_FACTOR_FIXED_RANGE.max) {
    const span = scale.max - scale.min;
    const edges = [scale.min, SAFETY_FACTOR_LIMIT, 2, scale.max];
    return edges.map((value, index) => ({
      position: (value - scale.min) / span,
      label: index === edges.length - 1 ? `≥ ${formatResultValue(value)}` : formatResultValue(value)
    }));
  }
  return displayedLegendTickLabels(scale.min, scale.max).map((label, index) => ({ position: index / 4, label, minor: index === 1 || index === 3 }));
}

/** The legend's numeric range, or null when no result field backs it. A colour scale with
 *  no field resolves to a 0-1 placeholder (and this legend used to invent 28-142 MPa on
 *  top of that); neither is a reading, so the legend shows a dash instead. */
export function resultLegendRange(field: Pick<ResultField, "min" | "max"> | undefined, scale: Pick<ResolvedResultColorScale, "min" | "max">): { min: number; max: number } | null {
  if (!field) return null;
  if (!Number.isFinite(scale.min) || !Number.isFinite(scale.max)) return null;
  return { min: scale.min, max: scale.max };
}

/** What the solver calls the unit of a shape, whose largest value is 1. */
export const NORMALIZED = "normalized";

export function resultLegendFallbackUnit(resultMode: ResultMode, unitSystem: UnitSystem): string {
  if (resultMode === "stress" || resultMode === "contact_pressure") return stressForUnits(0, "MPa", unitSystem).units;
  if (resultMode === "displacement") return lengthForUnits(0, "mm", unitSystem).units;
  if (resultMode === "velocity") return lengthForUnits(0, "mm/s", unitSystem).units;
  if (resultMode === "acceleration") return lengthForUnits(0, "mm/s^2", unitSystem).units;
  if (resultMode === "plastic_strain") return "%";
  if (resultMode === "mode_shape") return NORMALIZED;
  if (resultMode === "temperature") return unitSystem === "US" ? "°F" : "°C";
  if (resultMode === "heat_flux") return unitSystem === "US" ? "BTU/(h·ft²)" : "W/m²";
  return "";
}

/** The basis wording the legend needs; `ResolvedSafetyFactorBasis` satisfies it. */
export type SafetyFactorLegendBasis = { shortLabel: string; limitNote: string };

export function resultLegendTitle(resultMode: ResultMode, stressComponent: StressComponent, safetyFactorBasis?: Pick<SafetyFactorLegendBasis, "shortLabel">): string {
  const label = resultQuantityLabel(resultMode, stressComponent);
  return resultMode === "safety_factor" && safetyFactorBasis ? `${label} (${safetyFactorBasis.shortLabel})` : label;
}

/** What the drawn shape is multiplied by, or null when it is undeformed. */
export function legendDeformationLabel(deformation: SurfaceDeformation, resultMode: ResultMode, emphasis: number): string | null {
  if (deformation.vectorScale <= 0) return null;
  if (resultMode === "mode_shape") return `Drawn × ${formatDeformationFactor(emphasis)}`;
  const { factor } = deformation;
  if (factor === null) return "Deformed shape, scale unknown";
  if (factor === 1) return "Deformation: true scale (1:1)";
  return `Deformation: x${formatDeformationFactor(factor)} (${factor > 1 ? "exaggerated" : "reduced"})`;
}

export function selectedResultField(resultFields: ResultField[], resultMode: ResultMode): ResultField | undefined {
  return resultFields.find((candidate) => candidate.type === resultMode && candidate.location === "face")
    ?? resultFields.find((candidate) => candidate.type === resultMode && candidate.samples?.length)
    ?? resultFields.find((candidate) => candidate.type === resultMode);
}

export function resultColorScaleForField(field: ResultField | undefined, resultMode: ResultMode, component?: ResultField["component"]): ResolvedResultColorScale {
  const resolvedComponent = field?.component ?? component;
  // Safety factor reads on the fixed absolute scale, never relative to its own extent.
  if (resultMode === "safety_factor") return { type: resultMode, ...SAFETY_FACTOR_FIXED_RANGE, bands: "continuous" };
  return {
    type: resultMode,
    ...(resolvedComponent ? { component: resolvedComponent } : {}),
    min: Number.isFinite(field?.min) ? field!.min : 0,
    max: Number.isFinite(field?.max) ? field!.max : 1,
    bands: "continuous"
  };
}

export function clampNumber(value: number, minValue: number, maxValue: number) {
  return Math.max(minValue, Math.min(maxValue, value));
}
