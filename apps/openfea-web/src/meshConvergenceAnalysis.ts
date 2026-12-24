import { convergenceDisplacements } from "@openfea/schema";
import type { MeshConvergenceRecord, MeshConvergenceRung, StressRegion } from "@openfea/schema";
import { moreLoaded } from "./peakStressSite";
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
  /**
   * The steps shrink faster than the element can converge, so the last one is
   * small by luck. `extrapolated` and `estimatedError` then assume the best the
   * element can do: good enough to hold a run against, too optimistic to state.
   */
  uneven?: true;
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
export const MINIMUM_REFINEMENT_RATIO = 1.1;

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
    displacement: analyzeQuantity("displacement", usesMaximum ? "Largest displacement" : "Displacement of the tracked point", complete[0]?.displacementUnits ?? "mm", complete, displacements ?? []),
    peak_stress: analyzeQuantity("peak_stress", "Highest von Mises stress", complete[0]?.stressUnits ?? "MPa", complete, stresses)
  };
}

/**
 * How the highest stress of some regions of the part changes from mesh to mesh.
 * Null where an earlier version saved the meshes without their regions.
 */
export function analyzeRegionStress({ rungs }: Pick<MeshConvergenceRecord, "rungs">, regions: readonly StressRegion[]): ConvergenceAnalysis | null {
  const complete = rungs.filter((rung) => rung.status === "complete");
  if (!complete.length || complete.some((rung) => !rung.regions)) return null;
  const peaks = complete.map((rung) => regions.map((region) => rung.regions![region]).reduce(moreLoaded, undefined));
  return analyzeQuantity("peak_stress", "Highest stress", complete[0]!.stressUnits ?? "MPa", complete, peaks.flatMap((peak) => peak?.stress ?? []));
}

/** Whether the last two meshes agree within the accepted distance. */
export function lastMeshesAgree({ quantity, verdict, lastChange }: ConvergenceAnalysis): boolean {
  return verdict !== "inconclusive" && lastChange! <= CONVERGED_WITHIN[quantity];
}

/** How far a value of another mesh is from the one of the finest, relative to it. */
export function distanceFromFinest({ values }: ConvergenceAnalysis, value: number): number {
  const finest = values.at(-1)!;
  return finest === value ? 0 : Math.abs(value - finest) / Math.abs(finest);
}

function analyzeQuantity(
  quantity: ConvergenceQuantity,
  label: string,
  units: string,
  rungs: readonly MeshConvergenceRung[],
  values: number[]
): ConvergenceAnalysis {
  const base = { quantity, label, units };
  const sizes = rungs.map(elementSize);
  const elementType = rungs[0]?.elementType;
  if (
    values.length !== 3
    || rungs.length !== 3
    || rungs.some((rung) => rung.elementType !== elementType)
    || !isRefined(rungs[0]!, rungs[1]!)
    || !isRefined(rungs[1]!, rungs[2]!)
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
  const limit = orderLimit(quantity, elementType);
  const extrapolated = richardsonExtrapolation(medium, fine, sizes[1]! / sizes[2]!, Math.min(order, limit));
  const estimatedError = extrapolated === 0 ? Number.POSITIVE_INFINITY : Math.abs(fine - extrapolated) / Math.abs(extrapolated);
  return {
    ...measured,
    observedOrder: order,
    extrapolated,
    estimatedError,
    ...(order > limit + ORDER_SCATTER && coarse !== fine ? { uneven: true as const } : {}),
    verdict: estimatedError <= CONVERGED_WITHIN[quantity] || lastChange <= SETTLED_CHANGE ? "converged" : "not_converged"
  };
}

const MAXIMUM_FITTED_ORDER = 12;
/** The order is shown with one decimal; less than that above the limit is not above it. */
const ORDER_SCATTER = 0.1;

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

/** The mesh-independent estimate, where the trend is steady enough to state one. */
export function statedEstimate({ extrapolated, uneven }: ConvergenceAnalysis): number | undefined {
  return uneven ? undefined : extrapolated;
}

/** What the extrapolated value is, for anywhere it is printed. */
export const EXTRAPOLATION_NOTE =
  "Estimate for an endlessly fine mesh: the value the three meshes are heading to (Richardson extrapolation). It is an estimate from the trend, not a solved result.";

export function convergenceHeadline(record: Pick<MeshConvergenceRecord, "rungs">): string {
  const { displacement, peak_stress: stress } = analyzeConvergence(record);
  if (displacement.verdict === "inconclusive" && stress.verdict === "inconclusive") return "Not clear yet";
  return `Movement ${VERDICT_PHRASE[displacement.verdict]}, highest stress ${VERDICT_PHRASE[stress.verdict]}`;
}

const VERDICT_PHRASE: Record<ConvergenceVerdict, string> = {
  converged: "settled",
  not_converged: "not settled yet",
  singular_suspected: "keeps rising",
  inconclusive: "not clear"
};

export interface InconclusiveAdvice {
  message: string;
  remedy: "finer_mesh" | "convergence_check";
}

/**
 * Why the meshes cannot be judged and what to do about it; null when they can.
 * It is about the ladder, so it is said once and not for each quantity.
 */
export function inconclusiveAdvice({ rungs }: Pick<MeshConvergenceRecord, "rungs">): InconclusiveAdvice | null {
  const unsolved = rungs.find((rung) => rung.status !== "complete");
  if (unsolved) {
    const message = unsolved.status === "skipped"
      ? `The ${unsolved.requestedPreset} mesh is too large to solve in the browser. Simplify the part and check again.`
      : `The ${unsolved.requestedPreset} mesh did not solve, for the reason listed with it. Correct that and check again.`;
    return { message, remedy: "convergence_check" };
  }
  if (rungs.some((rung) => rung.elementType !== rungs[0]?.elementType)) {
    return { message: "The meshes were solved with different element types, so they cannot be compared. Check again.", remedy: "convergence_check" };
  }
  const step = rungs.findIndex((rung, index) => index > 0 && !isRefined(rungs[index - 1]!, rung));
  if (step < 0) return null;
  const [coarser, finer] = [rungs[step - 1]!, rungs[step]!];
  return {
    message: `The ${finer.requestedPreset} mesh is hardly finer than the ${coarser.requestedPreset} one (${elementCount(finer)} against ${elementCount(coarser)} elements), so a trend cannot be told from scatter. Small details such as engraved text usually cause this, because they need small elements at every preset. Remove details that carry no load and check again, or run the study with smaller elements and compare the results.`,
    remedy: "finer_mesh"
  };
}

/** Whether a mesh is enough finer than another for the two to show a trend. */
export function isRefined(coarser: MeshConvergenceRung, finer: MeshConvergenceRung): boolean {
  return elementSize(coarser) / elementSize(finer) >= MINIMUM_REFINEMENT_RATIO;
}

function elementSize(rung: MeshConvergenceRung): number {
  return (rung.actualElementCount ?? 0) ** (-1 / 3);
}

function elementCount(rung: MeshConvergenceRung): string {
  return (rung.actualElementCount ?? 0).toLocaleString();
}

/** One or two plain sentences on what the ladder showed for a quantity. */
export function describeConvergence(
  analysis: ConvergenceAnalysis,
  unitSystem: UnitSystem,
  peakStressSite?: MeshConvergenceRung["peakStressSite"]
): string {
  const { label, verdict, lastChange, estimatedError, uneven } = analysis;
  const stated = statedEstimate(analysis);
  const estimate = stated !== undefined ? formatConvergenceValue(analysis, stated, unitSystem) : null;
  const readBeside = `${singularityCause(peakStressSite)} Read the stress a few elements away from it, or give the part its real fillet and the support its real stiffness.`;
  // A finer mesh does not settle a stress that has no finite value.
  const advice = analysis.quantity === "peak_stress" && (peakStressSite === "inside_corner" || peakStressSite === "support_edge") ? readBeside : "Use a finer mesh before you rely on it.";
  switch (verdict) {
    case "inconclusive":
      // The last change is only taken between meshes that can be compared.
      return lastChange !== undefined
        ? `${label} cannot be judged: it is zero on the fine mesh but not on a coarser one.`
        : `${label} cannot be judged: it needs three completed meshes of the same element type, each clearly finer than the last.`;
    case "converged":
      if (estimate && estimatedError !== undefined) return `${label} has settled to within ${estimatedError < 0.001 ? "" : "about "}${formatPercent(estimatedError)}. It is heading to ${estimate}.`;
      return uneven
        ? `${label} passes this check: the last step changed it by ${formatPercent(lastChange ?? 0)}. The steps shrink too unevenly to say how close it is to the value on an endlessly fine mesh.`
        : `${label} has settled: the last step changed it by ${formatPercent(lastChange ?? 0)}.`;
    case "not_converged":
      return estimate && estimatedError !== undefined
        ? `${label} still changes with the mesh. The fine mesh is about ${formatPercent(estimatedError)} from the estimate of ${estimate}. ${advice}`
        : `${label} still changes with the mesh, by ${formatPercent(lastChange ?? 0)} in the last step and with no steady trend. ${advice}`;
    case "singular_suspected":
      return `${label} keeps rising as the mesh is refined, by ${formatPercent(lastChange ?? 0)} in the last step. ${readBeside}`;
  }
}

function singularityCause(site: MeshConvergenceRung["peakStressSite"]): string {
  switch (site) {
    case "support_edge": return "It sits at the edge of a rigid support, where the calculated stress grows without limit.";
    case "inside_corner": return "It sits on a sharp inside corner, where the calculated stress grows without limit.";
    case "elsewhere":
    case undefined: return "That is typical of a sharp inside corner, a support edge or a point load, where the calculated stress grows without limit.";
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
