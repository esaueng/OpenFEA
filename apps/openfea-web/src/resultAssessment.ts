import { assessResultFailure } from "@openfea/schema";
import type { BucklingResultSummary, DisplayModel, FailureAssessment, ResultField, SafetyFactorStrength, StructuralResultSummary, Study } from "@openfea/schema";
import { drivenByImposedMotion } from "@openfea/study-core";
import { formatPercent } from "./meshConvergenceAnalysis";
import { canShowReverseLoadCapacity } from "./resultProvenance";
import { formatResultNumber } from "./unitDisplay";

/**
 * Margin the verdict asks for. The computed factor is for a perfect part under
 * perfectly placed loads; real parts buckle below it, so a factor of about three
 * is a common design target.
 */
export const BUCKLING_FACTOR_TARGET = 3;

export const BUCKLING_LIMIT_NOTE = "Linear buckling assumes a perfectly shaped, elastic part, so real parts buckle at a lower load.";

/** "4.2 x applied load": the factor multiplies everything `scaledLoads` names. */
export function formatLoadFactor(loadFactor: number): string {
  return `${formatResultNumber(loadFactor)}× applied load`;
}

export function assessBuckling({ modes, reference, warning }: Pick<BucklingResultSummary, "modes" | "reference" | "warning">): FailureAssessment {
  const [first] = modes;
  if (!first) {
    return { status: "unknown", title: "No buckling mode found", message: warning ?? "No load factor converged. Refine the mesh or change the supports and run again." };
  }
  const factor = formatResultNumber(first.loadFactor);
  const yieldFactor = reference.yieldLoadFactor;
  const yieldsFirst = yieldFactor !== undefined && yieldFactor < first.loadFactor
    ? ` It reaches yield before that, at ${formatResultNumber(yieldFactor)} times the load, so strength is the limit.`
    : "";
  // Buckling is no margin for a part that yields first, so yield counts here as it does in a static result.
  const strength = yieldFactor === undefined ? undefined : assessResultFailure({ ...reference, safetyFactor: yieldFactor }).status;
  if (first.loadFactor < 1) {
    return { status: "fail", title: "Buckles under the applied load", message: `The part buckles at ${factor} times the applied load.${yieldsFirst}` };
  }
  if (strength === "fail") {
    return { status: "fail", title: "Yields under the applied load", message: `The part buckles at ${factor} times the applied load.${yieldsFirst}` };
  }
  if (first.loadFactor < BUCKLING_FACTOR_TARGET) {
    return { status: "warning", title: "Low margin against buckling", message: `The part buckles at ${factor} times the applied load. A factor of ${BUCKLING_FACTOR_TARGET} or more is a common target, because real parts buckle earlier than this ideal value.${yieldsFirst}` };
  }
  if (strength === "warning") {
    return { status: "warning", title: "Low margin against yield", message: `The part buckles at ${factor} times the applied load.${yieldsFirst}` };
  }
  return { status: "pass", title: "Buckling margin is above the usual target", message: `The part buckles at ${factor} times the applied load; ${BUCKLING_FACTOR_TARGET} is a common target.${yieldsFirst}` };
}

/**
 * The strength verdict of a structural result. A part that yields sits at its
 * yield stress however much load is left, so for it the factor of safety no
 * longer measures the margin and the load it carried does.
 */
export function assessStructuralResult(summary: StructuralResultSummary, strength: SafetyFactorStrength): FailureAssessment {
  const { nonlinear } = summary;
  if (nonlinear && nonlinear.loadFraction < 1) {
    return { status: "fail", title: "Gives way before the full load", message: `The part carries ${formatPercent(nonlinear.loadFraction)} of the applied load. ${nonlinear.warning ?? "Every value shown is at that share of the load."}` };
  }
  if (nonlinear?.plasticity?.yieldedElements) {
    const { maxPlasticStrain, yieldedElements, elementCount } = nonlinear.plasticity;
    return {
      status: "warning",
      title: "Yields in places, carries the full load",
      message: `${yieldedElements.toLocaleString()} of ${elementCount.toLocaleString()} elements yield, with plastic strain up to ${formatPlasticStrain(maxPlasticStrain)}. The part keeps a permanent set there.`
    };
  }
  return assessResultFailure(summary, strength);
}

export function formatPlasticStrain(strain: number): string {
  return `${formatResultNumber(strain * 100)}%`;
}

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

/**
 * How many times larger the loads can be until the first goal is only just met,
 * or without goals until the strength is reached. Null where stress is not in
 * proportion to them.
 */
export function loadMultiplier({ summary, displayModel, fields, study, goals }: {
  summary: StructuralResultSummary;
  displayModel: DisplayModel;
  fields: ResultField[];
  study: Study;
  goals?: ReadonlyArray<{ quantity: "safety_factor" | "movement"; value: number; limit: number }>;
}): number | null {
  if (!canShowReverseLoadCapacity(summary, displayModel, fields, study)) return null;
  const multiplier = goals
    ? Math.min(...goals.map(({ quantity, value, limit }) => (quantity === "safety_factor" ? value / limit : limit / value)))
    : Number(summary.safetyFactor);
  return Number.isFinite(multiplier) && multiplier > 0 ? multiplier : null;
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
