import { convergenceDisplacements } from "@openfea/schema";
import type { MeshConvergenceRecord, MeshConvergenceRung } from "@openfea/schema";
import { formatResultMetric, lengthForUnits, stressForUnits, type UnitSystem } from "./unitDisplay";

export type ConvergenceQuantity = "displacement" | "peak_stress";
export type ConvergenceVerdict = "converged" | "not_converged" | "singular_suspected" | "inconclusive";

export interface ConvergenceAnalysis {
  quantity: ConvergenceQuantity;
  label: string;
  units: string;
  verdict: ConvergenceVerdict;
  /** Coarse, medium, fine. Empty when the ladder is incomplete. */
  values: number[];
  /** Medium to fine change over the fine value. */
  lastChange?: number;
  /** p in error = C h^p, from the three solved meshes. Absent when the values do not approach steadily. */
  observedOrder?: number;
  /** Richardson estimate of the value on an infinitely fine mesh. */
  extrapolated?: number;
  /** Distance of the fine value from the extrapolated one, relative to it. */
  estimatedError?: number;
}

/**
 * Accepted distance from the mesh-independent value: 2% for displacement and 5%
 * for peak stress, common acceptance levels for a mesh study.
 */
export const CONVERGED_WITHIN: Record<ConvergenceQuantity, number> = { displacement: 0.02, peak_stress: 0.05 };

/** Below this order a value is not approaching a limit at any useful rate. */
const MINIMUM_USEFUL_ORDER = 0.5;
/** A last step this small is settled whatever the trend; the order is then fitted to noise. */
const SETTLED_CHANGE = 0.002;
/** Refinement below 10% per step cannot separate the trend from mesh-to-mesh scatter. */
const MINIMUM_REFINEMENT_RATIO = 1.1;

/**
 * Highest order each element can reach for the quantity. The extrapolation is
 * limited to it so a lucky pair of meshes cannot claim a tiny remaining error.
 * Unknown element types take the linear limits.
 */
function orderLimit(quantity: ConvergenceQuantity, elementType: MeshConvergenceRung["elementType"]): number {
  if (quantity === "displacement") return elementType === "Tet10" ? 4 : 2;
  return elementType === "Tet10" ? 2 : 1;
}

export function analyzeConvergence(record: Pick<MeshConvergenceRecord, "rungs">): Record<ConvergenceQuantity, ConvergenceAnalysis> {
  const complete = record.rungs.filter((rung) => rung.status === "complete");
  const displacements = convergenceDisplacements(complete);
  const usesMaximum = complete.length > 0 && complete.every((rung) => rung.maxDisplacement !== undefined);
  const stresses = complete.map((rung) => rung.rawElementPeakVonMises).filter((value): value is number => value !== undefined);
  return {
    displacement: analyzeQuantity("displacement", usesMaximum ? "Max displacement" : "Probe displacement", complete[0]?.displacementUnits ?? "mm", complete, displacements ?? []),
    peak_stress: analyzeQuantity("peak_stress", "Peak von Mises stress", complete[0]?.stressUnits ?? "MPa", complete, stresses)
  };
}

function analyzeQuantity(
  quantity: ConvergenceQuantity,
  label: string,
  units: string,
  rungs: readonly MeshConvergenceRung[],
  values: number[]
): ConvergenceAnalysis {
  const base = { quantity, label, units };
  const sizes = rungs.map((rung) => (rung.actualElementCount ?? 0) ** (-1 / 3));
  const elementType = rungs[0]?.elementType;
  if (
    values.length !== 3
    || rungs.length !== 3
    || rungs.some((rung) => rung.elementType !== elementType)
    || !(sizes[0]! / sizes[1]! >= MINIMUM_REFINEMENT_RATIO)
    || !(sizes[1]! / sizes[2]! >= MINIMUM_REFINEMENT_RATIO)
  ) {
    return { ...base, values: values.length === 3 ? values : [], verdict: "inconclusive" };
  }
  const [coarse, medium, fine] = values as [number, number, number];
  if (fine === 0) return { ...base, values, lastChange: 0, verdict: coarse === 0 && medium === 0 ? "converged" : "inconclusive" };
  const lastChange = Math.abs(fine - medium) / Math.abs(fine);
  const measured = { ...base, values, lastChange };
  const order = observedOrder([coarse, medium, fine], sizes as [number, number, number]);

  if (order === null) {
    // The values rise and fall, so only their spread bounds the answer.
    const spread = (Math.max(coarse, medium, fine) - Math.min(coarse, medium, fine)) / Math.abs(fine);
    return { ...measured, verdict: spread <= CONVERGED_WITHIN[quantity] ? "converged" : "not_converged" };
  }
  if (order < MINIMUM_USEFUL_ORDER) {
    if (lastChange <= SETTLED_CHANGE) return { ...measured, observedOrder: order, verdict: "converged" };
    const stillClimbing = quantity === "peak_stress" && fine > medium && medium > coarse;
    return { ...measured, observedOrder: order, verdict: stillClimbing ? "singular_suspected" : "not_converged" };
  }
  const extrapolated = richardsonExtrapolation(medium, fine, sizes[1]! / sizes[2]!, Math.min(order, orderLimit(quantity, elementType)));
  const estimatedError = extrapolated === 0 ? Number.POSITIVE_INFINITY : Math.abs(fine - extrapolated) / Math.abs(extrapolated);
  return {
    ...measured,
    observedOrder: order,
    extrapolated,
    estimatedError,
    verdict: estimatedError <= CONVERGED_WITHIN[quantity] || lastChange <= SETTLED_CHANGE ? "converged" : "not_converged"
  };
}

const MAXIMUM_FITTED_ORDER = 12;

/**
 * Solves (f1 - f2) / (f2 - f3) = (h1^p - h2^p) / (h2^p - h3^p) for p, the general
 * form for unequal refinement ratios. Null when the values are not monotonic.
 * A negative p means the changes grow as the mesh is refined.
 */
export function observedOrder(values: [number, number, number], sizes: [number, number, number]): number | null {
  const first = values[0] - values[1];
  const second = values[1] - values[2];
  if (first === 0 && second === 0) return MAXIMUM_FITTED_ORDER;
  if (first * second < 0) return null;
  if (second === 0) return MAXIMUM_FITTED_ORDER;
  if (first === 0) return -MAXIMUM_FITTED_ORDER;
  const target = first / second;
  // Both sizes are scaled by the finest so the powers stay finite. The ratio rises with p.
  const h1 = sizes[0] / sizes[2];
  const h2 = sizes[1] / sizes[2];
  const ratio = (p: number) => Math.abs(p) < 1e-9
    ? Math.log(h1 / h2) / Math.log(h2)
    : (h1 ** p - h2 ** p) / (h2 ** p - 1);
  let low = -MAXIMUM_FITTED_ORDER;
  let high = MAXIMUM_FITTED_ORDER;
  if (target <= ratio(low)) return low;
  if (target >= ratio(high)) return high;
  for (let iteration = 0; iteration < 80; iteration += 1) {
    const middle = (low + high) / 2;
    if (ratio(middle) < target) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

/** f + (f_fine - f_medium) / (r^p - 1), with r the medium to fine size ratio. */
export function richardsonExtrapolation(medium: number, fine: number, refinementRatio: number, order: number): number {
  return fine + (fine - medium) / (refinementRatio ** order - 1);
}

/** What the extrapolated value is, for anywhere it is printed. */
export const EXTRAPOLATION_NOTE =
  "Mesh-independent estimate: the value the three meshes are heading towards as elements shrink to zero size (Richardson extrapolation). It is an estimate from the trend, not a solved result.";

export function convergenceHeadline(record: Pick<MeshConvergenceRecord, "rungs">): string {
  const { displacement, peak_stress: stress } = analyzeConvergence(record);
  if (displacement.verdict === "inconclusive" && stress.verdict === "inconclusive") return "Inconclusive";
  return `Displacement ${VERDICT_PHRASE[displacement.verdict]}, peak stress ${VERDICT_PHRASE[stress.verdict]}`;
}

const VERDICT_PHRASE: Record<ConvergenceVerdict, string> = {
  converged: "converged",
  not_converged: "not converged",
  singular_suspected: "not converging",
  inconclusive: "inconclusive"
};

/** One or two plain sentences on what the ladder showed for a quantity. */
export function describeConvergence(
  analysis: ConvergenceAnalysis,
  unitSystem: UnitSystem,
  peakStressSite?: MeshConvergenceRung["peakStressSite"]
): string {
  const { label, verdict, lastChange, extrapolated, estimatedError } = analysis;
  const estimate = extrapolated !== undefined ? formatConvergenceValue(analysis, extrapolated, unitSystem) : null;
  switch (verdict) {
    case "inconclusive":
      return `${label} cannot be judged: it needs three completed meshes of the same element type, each clearly finer than the last.`;
    case "converged":
      return estimate && estimatedError !== undefined
        ? `${label} is mesh independent to ${estimatedError < 0.001 ? "" : "about "}${formatPercent(estimatedError)}. It is heading to ${estimate}.`
        : `${label} is mesh independent: the last step changed it by ${formatPercent(lastChange ?? 0)}.`;
    case "not_converged":
      return estimate && estimatedError !== undefined
        ? `${label} still changes with the mesh. The fine mesh is about ${formatPercent(estimatedError)} from the estimate of ${estimate}. Refine further before using it.`
        : `${label} still changes with the mesh, by ${formatPercent(lastChange ?? 0)} in the last step and with no steady trend. Refine further before using it.`;
    case "singular_suspected":
      return `${label} keeps rising as the mesh is refined, by ${formatPercent(lastChange ?? 0)} in the last step. ${singularityCause(peakStressSite)} Read the stress a few elements away from it, or model the real fillet or support stiffness.`;
  }
}

function singularityCause(site: MeshConvergenceRung["peakStressSite"]): string {
  switch (site) {
    case "support_edge": return "It sits at the edge of a rigid support, where linear elasticity has no finite stress.";
    case "inside_corner": return "It sits on a sharp inside corner, where linear elasticity has no finite stress.";
    case "elsewhere":
    case undefined: return "That is typical of a sharp inside corner, a support edge or a point load, where linear elasticity has no finite stress.";
  }
}

export function formatConvergenceValue(analysis: Pick<ConvergenceAnalysis, "quantity" | "units">, value: number, unitSystem: UnitSystem): string {
  const converted = analysis.quantity === "displacement"
    ? lengthForUnits(value, analysis.units, unitSystem)
    : stressForUnits(value, analysis.units, unitSystem);
  return formatResultMetric(converted.value, converted.units);
}

export function formatPercent(ratio: number): string {
  const percent = ratio * 100;
  if (percent < 0.1) return "less than 0.1%";
  return `${percent < 10 ? percent.toFixed(1) : percent.toFixed(0)}%`;
}
