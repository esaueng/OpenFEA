import type { MeshSummary, ResultField } from "@openfea/schema";
import { RESULT_FIELDS } from "@openfea/study-core";
import { type ResolvedResultColorScale, SAFETY_FACTOR_FIXED_RANGE, SAFETY_FACTOR_LIMIT } from "../../../resultColorScale";
import { formatDeformationFactor, type SurfaceDeformation } from "../../../resultDeformation";
import { formatResultValue } from "../../../resultFields";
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
 *  any non-trivial gradient; the narrow-legend tier drops the two quarter labels in CSS.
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

/** One line naming what the contours are drawn from, with the field's own extent when the
 *  bar is a fixed scale and so cannot show it. */
export function resultLegendBasis(surfaceAveraged: boolean, field: Pick<ResultField, "min" | "max">, resultMode: ResultMode): string {
  const basis = !surfaceAveraged ? "Face-sampled values" : isNodalResult(resultMode) ? "Nodal surface values" : "Nodal-averaged surface values";
  if (resultMode !== "safety_factor" || !Number.isFinite(field.min) || !Number.isFinite(field.max)) return basis;
  return `${basis}: ${formatResultValue(field.min)} to ${formatResultValue(field.max)}`;
}

export function resultLegendFallbackUnit(resultMode: ResultMode, unitSystem: UnitSystem): string {
  if (resultMode === "stress" || resultMode === "contact_pressure") return stressForUnits(0, "MPa", unitSystem).units;
  if (resultMode === "displacement") return lengthForUnits(0, "mm", unitSystem).units;
  if (resultMode === "velocity") return lengthForUnits(0, "mm/s", unitSystem).units;
  if (resultMode === "acceleration") return lengthForUnits(0, "mm/s^2", unitSystem).units;
  if (resultMode === "plastic_strain") return "%";
  if (resultMode === "mode_shape") return "normalized";
  if (resultMode === "temperature") return unitSystem === "US" ? "°F" : "°C";
  if (resultMode === "heat_flux") return unitSystem === "US" ? "BTU/(h·ft²)" : "W/m²";
  return "";
}

export const RESULT_LEGEND_KEYBOARD_STEP = 16;
export const RESULT_LEGEND_KEYBOARD_LARGE_STEP = 64;

/** Keyboard resize for the legend grip: arrows grow or shrink by 16px (64px with Shift)
 *  within the same limits as the pointer drag. Returns null for keys it does not handle. */
export function resultLegendKeyboardResize(
  size: ResultLegendSize,
  key: string,
  shiftKey: boolean,
  limits: { maxHeight: number; maxWidth: number; minHeight: number; minWidth: number }
): ResultLegendSize | null {
  const step = shiftKey ? RESULT_LEGEND_KEYBOARD_LARGE_STEP : RESULT_LEGEND_KEYBOARD_STEP;
  const delta = key === "ArrowRight" ? [step, 0]
    : key === "ArrowLeft" ? [-step, 0]
      : key === "ArrowDown" ? [0, step]
        : key === "ArrowUp" ? [0, -step]
          : null;
  if (!delta) return null;
  return resultLegendResizeDimensions({
    currentClientX: delta[0]!,
    currentClientY: delta[1]!,
    startClientX: 0,
    startClientY: 0,
    startWidth: size.width,
    startHeight: size.height,
    ...limits
  });
}

/** The basis wording the legend needs; `ResolvedSafetyFactorBasis` satisfies it. */
export type SafetyFactorLegendBasis = { shortLabel: string; limitNote: string };

export function resultLegendTitle(resultMode: ResultMode, stressComponent: StressComponent, safetyFactorBasis?: Pick<SafetyFactorLegendBasis, "shortLabel">): string {
  if (resultMode === "stress") {
    if (stressComponent === "principal_max") return "Principal stress σ₁";
    if (stressComponent === "principal_min") return "Principal stress σ₃";
    if (stressComponent === "max_shear") return "Maximum shear stress";
    return "Von Mises stress";
  }
  if (resultMode === "mode_shape") return "Normalized mode shape";
  const { label } = RESULT_FIELDS[resultMode];
  return resultMode === "safety_factor" && safetyFactorBasis ? `${label} (${safetyFactorBasis.shortLabel})` : label;
}

export function legendMeshStats(meshSummary: MeshSummary | undefined) {
  if (!meshSummary) return { nodes: "--", elements: "--" };
  // Preset summaries are planning estimates; only solver-reported statistics are exact.
  const suffix = meshSummary.source === "core_solver" ? "" : " (est.)";
  return {
    nodes: `${meshSummary.nodes.toLocaleString()}${suffix}`,
    elements: `${meshSummary.elements.toLocaleString()}${suffix}`
  };
}

/** What the drawn shape is multiplied by, or null when it is undeformed. */
export function legendDeformationLabel(deformation: SurfaceDeformation, resultMode: ResultMode, emphasis: number): string | null {
  if (deformation.vectorScale <= 0) return null;
  if (resultMode === "mode_shape") return `Mode shape: x${formatDeformationFactor(emphasis)} emphasis (relative amplitude)`;
  const { factor } = deformation;
  if (factor === null) return "Deformed shape, scale unknown";
  if (factor === 1) return "Deformation: true scale (1:1)";
  return `Deformation: x${formatDeformationFactor(factor)} (${factor > 1 ? "exaggerated" : "reduced"})`;
}

/** Results the solver has at the nodes. The rest are computed inside elements and averaged. */
function isNodalResult(resultMode: ResultMode): boolean {
  return RESULT_FIELDS[resultMode].computedAt === "node";
}

/** The headline peak with where it was taken: element peaks are not averaged, so for those
 *  the number can exceed the contour's own maximum. */
export function legendPeakText(peakLabel: string, resultMode: ResultMode): string {
  return `${peakLabel} (${isNodalResult(resultMode) ? "nodal" : "element, unaveraged"})`;
}

export const RESULT_LEGEND_MIN_WIDTH = 280;
export const RESULT_LEGEND_MIN_HEIGHT = 154;
const RESULT_LEGEND_DEFAULT_WIDTH = 360;
const RESULT_LEGEND_DEFAULT_HEIGHT = 154;
const RESULT_LEGEND_GROW_HEIGHT = 176;
const RESULT_LEGEND_MIN_CONTENT_SCALE = 0.72;
const RESULT_LEGEND_MAX_CONTENT_SCALE = 2.4;
export const RESULT_LEGEND_VIEWPORT_INSET = 12;

export type ResultLegendSize = { width: number; height: number };
export type ResultLegendResizeDrag = ResultLegendSize & {
  maxHeight: number;
  maxWidth: number;
  pointerId: number;
  startClientX: number;
  startClientY: number;
};

export function resultLegendResizeDimensions({
  currentClientX,
  currentClientY,
  maxHeight,
  maxWidth,
  minHeight,
  minWidth,
  startClientX,
  startClientY,
  startHeight,
  startWidth
}: {
  currentClientX: number;
  currentClientY: number;
  maxHeight: number;
  maxWidth: number;
  minHeight: number;
  minWidth: number;
  startClientX: number;
  startClientY: number;
  startHeight: number;
  startWidth: number;
}): ResultLegendSize {
  return {
    width: Math.round(clampNumber(startWidth + currentClientX - startClientX, minWidth, maxWidth)),
    height: Math.round(clampNumber(startHeight + currentClientY - startClientY, minHeight, maxHeight))
  };
}

export function resultLegendContentScale(size: ResultLegendSize) {
  const widthScale = size.width / RESULT_LEGEND_DEFAULT_WIDTH;
  const compactHeightScale = size.height / RESULT_LEGEND_DEFAULT_HEIGHT;
  const growHeightScale = size.height / RESULT_LEGEND_GROW_HEIGHT;
  const scale = widthScale < 1 || compactHeightScale < 1
    ? Math.min(widthScale, compactHeightScale)
    : Math.max(1, Math.min(widthScale, growHeightScale));

  return Number(clampNumber(
    scale,
    RESULT_LEGEND_MIN_CONTENT_SCALE,
    RESULT_LEGEND_MAX_CONTENT_SCALE
  ).toFixed(2));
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
