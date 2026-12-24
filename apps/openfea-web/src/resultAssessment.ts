import { assessResultFailure, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, FailureAssessment, ResultField, ResultSummary, SafetyFactorStrength, StructuralResultSummary, Study } from "@openfea/schema";
import { drivenByImposedMotion } from "@openfea/study-core";
import { formatPercent } from "./meshConvergenceAnalysis";
import { canShowReverseLoadCapacity } from "./resultProvenance";
import { formatResultNumber } from "./unitDisplay";

/**
 * The strength verdict of a result without yielding: its safety factor, unless
 * contact stopped the run before the full load.
 */
export function assessStructuralResult(summary: StructuralResultSummary, strength: SafetyFactorStrength): FailureAssessment {
  const { nonlinear } = summary;
  if (nonlinear && nonlinear.loadFraction < 1) {
    return { status: "fail", title: "Gives way before the full load", message: `The part carries ${formatPercent(nonlinear.loadFraction)} of the applied load. ${nonlinear.warning ?? "Every value shown is at that share of the load."}` };
  }
  return assessResultFailure(summary, strength);
}

/** Past its strength the stress stops rising, so its safety factor measures nothing any more. */
export function yieldsAnywhere(summary: ResultSummary): boolean {
  return isStructuralResultSummary(summary) && (summary.nonlinear?.plasticity?.yieldedElements ?? 0) > 0;
}

export function formatPlasticStrain(strain: number): string {
  return `${formatResultNumber(strain * 100)}%`;
}

/** Permanent strain past which equations for small changes of shape no longer describe the part. A choice, not computed. */
export const LARGEST_FOLLOWED_STRAIN = 0.05;
/** A part that moves this many times as far for the same added load as at the start has little left that holds it. A choice: a part that still carried its load was at 6 times, those that let go at 29 and more. */
const RUNS_AWAY_FROM = 10;

/** Whether the last step moved the part far more for its share of the load than the first one did. */
export function runsAway({ nonlinear }: Pick<StructuralResultSummary, "nonlinear">): boolean {
  const steps = nonlinear?.loadStepHistory ?? [];
  const [before, last] = steps.slice(-2);
  return last !== undefined && (last.maxDisplacement - before!.maxDisplacement) / (last.loadFraction - before!.loadFraction) > RUNS_AWAY_FROM * steps[0]!.maxDisplacement / steps[0]!.loadFraction;
}

/**
 * The share of the load at which a part that yields gives way at the latest, with the last one before
 * it that it carries, if the run says so. The solver can balance the whole load with a part that has
 * long let go, so there the strain and the movement tell. Strain at a corner or a support edge
 * alone does not: it grows with every finer mesh.
 */
export function givesWayAt({ nonlinear, solveRecord }: Pick<StructuralResultSummary, "nonlinear" | "solveRecord">): { at: number; after?: number } | null {
  const { loadFraction = 1, loadStepHistory: steps, plasticity } = nonlinear ?? {};
  if (!plasticity || plasticity.maxPlasticStrain <= LARGEST_FOLLOWED_STRAIN) return null;
  const isStopped = loadFraction < 1;
  if (!isStopped && !runsAway({ nonlinear })) return null;
  const firstPast = (strains: readonly number[] = []) => strains.findIndex((strain) => strain > LARGEST_FOLLOWED_STRAIN);
  const largest = steps?.map(({ maxPlasticStrain = 0 }) => maxPlasticStrain);
  const rest = solveRecord?.plasticStrain?.restSteps;
  let past = firstPast(rest ?? largest);
  if (past < 0 && isStopped) past = firstPast(largest);
  if (past < 0) return isStopped ? { at: loadFraction } : null;
  return { at: steps![past]!.loadFraction, after: steps![past - 1]?.loadFraction };
}

/** The load steps that are a state the part can be in: those before it gives way. */
export function realLoadSteps(summary: Pick<StructuralResultSummary, "nonlinear" | "solveRecord">) {
  const way = givesWayAt(summary);
  return (summary.nonlinear?.loadStepHistory ?? []).filter(({ loadFraction }) => !way || loadFraction < way.at);
}

/** "at 90% of the load at the latest", or where only the whole load is too much "past 90% of the load". */
export const givesWayWhere = ({ at, after }: NonNullable<ReturnType<typeof givesWayAt>>, load: string) =>
  at < 1 ? `at ${formatLoadReached(at)} of ${load} at the latest` : `past ${formatLoadReached(after!)} of ${load}`;

/** The share of the load that the part carries for certain; 1 where that is all of it. */
export function carriedShare(summary: Pick<StructuralResultSummary, "nonlinear" | "solveRecord">): number {
  const way = givesWayAt(summary);
  return way ? way.after ?? 0 : summary.nonlinear?.loadFraction ?? 1;
}

/** What the panel and the report call it, where the answer may be held against that of the rest of the part. */
export function largestStrainLabel({ solveRecord }: StructuralResultSummary): string {
  const { corner, held_edge: edge, rest } = solveRecord?.plasticStrain ?? {};
  return `Largest permanent strain${rest && Math.max(corner?.strain ?? 0, edge?.strain ?? 0) > rest.strain ? ", whole part" : ""}`;
}

/** The part of the load that a run reached, which never reads as all of it. */
export const formatLoadReached = (fraction: number) => formatPlasticStrain(Math.min(Math.round(fraction * 1000) / 1000, 0.999));

/** Two forces two degrees apart add up to within this of their magnitudes. */
const SAME_DIRECTION_TOLERANCE = 1e-3;

/**
 * Whether the reaction in the summary is the whole load on the part. It is not
 * where loads push against each other, in a transient, which reports its last
 * frame, and in a vibration, which resonance amplifies. Nothing is recorded
 * where a temperature or an imposed displacement stresses the part too, for an
 * envelope and in results of earlier versions. There only a factor on the loads
 * holds.
 */
export function reactionIsAppliedLoad({ reactionForce, loadSummary, transient, frequencyResponse }: Pick<StructuralResultSummary, "reactionForce" | "loadSummary" | "transient" | "frequencyResponse">): boolean {
  const applied = loadSummary?.appliedLoadMagnitude;
  return applied !== undefined && !transient && !frequencyResponse && Math.abs(reactionForce - applied) <= applied * SAME_DIRECTION_TOLERANCE;
}

/** What the solver leaves of forces that cancel, in the unit of the reaction. */
const CANCELLED_FORCE = 1e-6;

/**
 * Whether no force but those of the supports, the moved ones included, acts on the part, so that they add up to
 * nothing. The study does not say what an outdated result was solved with, so there the result has to.
 */
export function supportForcesCancel(study: Study, { loadSummary, transient, reactionForce }: Pick<StructuralResultSummary, "loadSummary" | "transient" | "reactionForce">, isOutdated: boolean): boolean {
  // A part that speeds up needs a force.
  if (transient || loadSummary?.appliedLoadMagnitude !== undefined) return false;
  return isOutdated ? reactionForce < CANCELLED_FORCE : !study.loads.length && drivenByImposedMotion(study);
}

export const AWAY_FROM_OPEN_PLACES = "away from sharp corners and the edges of supports";

/** The rest of the part, where a sharp corner or the edge of a support has the lowest safety factor: what those read belongs to the mesh. */
export function restBehindPeak({ solveRecord }: StructuralResultSummary) {
  const { corner, held_edge: edge, rest } = solveRecord?.stress?.regions ?? {};
  const factor = (peak: typeof rest) => peak?.safetyFactor ?? Number.POSITIVE_INFINITY;
  return Math.min(factor(corner), factor(edge)) < factor(rest) ? rest : undefined;
}

/**
 * How many times larger the loads can be until the goal of a static study is
 * only just met, or in another analysis until the strength is reached, away
 * from sharp corners and the edges of supports where the run tells them apart.
 * Null where stress is not in proportion to them.
 */
export function loadMultiplier({ summary, basisFactor, displayModel, fields, study, answer }: {
  /** With its safety factor on the basis of the study, which `basisFactor` leads to. */
  summary: StructuralResultSummary;
  basisFactor: number;
  displayModel: DisplayModel;
  fields: ResultField[];
  study: Study;
  answer: { loadMultiplier?: number } | null;
}): number | null {
  if (!canShowReverseLoadCapacity(summary, displayModel, fields, study)) return null;
  const rest = restBehindPeak(summary)?.safetyFactor;
  const multiplier = study.type === "static_stress" ? answer?.loadMultiplier : rest === undefined ? summary.safetyFactor : rest * basisFactor;
  return multiplier !== undefined && Number.isFinite(multiplier) && multiplier > 0 ? multiplier : null;
}

/**
 * What a load multiplier multiplies: stress is in proportion to all of it
 * together. Of a temperature that is the difference from the stress-free
 * temperature, not the number typed.
 */
export function scaledLoads(study: Study): string {
  const loads = drivenByImposedMotion(study) ? "every load and imposed displacement" : "every load";
  return study.loads.some((load) => load.type === "temperature") ? `${loads} (for a temperature, its difference from the stress-free temperature)` : loads;
}
