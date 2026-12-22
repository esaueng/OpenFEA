import { assessResultFailure } from "@openfea/schema";
import type { BucklingResultSummary, FailureAssessment, RunVariantRef, SafetyFactorStrength, StructuralResultSummary } from "@openfea/schema";
import { formatPercent } from "./meshConvergenceAnalysis";
import { formatResultNumber } from "./unitDisplay";

/**
 * Margin the verdict asks for. The computed factor is for a perfect part under
 * perfectly placed loads; real parts buckle below it, so a factor of about three
 * is a common design target.
 */
export const BUCKLING_FACTOR_TARGET = 3;

export const BUCKLING_LIMIT_NOTE = "Linear buckling assumes a perfectly shaped, elastic part, so real parts buckle at a lower load.";

/** "4.2 x applied load": the factor multiplies every load in the study together. */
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
    ? ` Its peak stress reaches yield before that, at ${formatResultNumber(yieldFactor)} times the load, so strength is the limit.`
    : "";
  if (first.loadFactor < 1) {
    return { status: "fail", title: "Buckles under the applied load", message: `The part buckles at ${factor} times the applied load.${yieldsFirst}` };
  }
  if (first.loadFactor < BUCKLING_FACTOR_TARGET) {
    return { status: "warning", title: "Low margin against buckling", message: `The part buckles at ${factor} times the applied load. A factor of ${BUCKLING_FACTOR_TARGET} or more is a common target, because real parts buckle earlier than this ideal value.${yieldsFirst}` };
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

/**
 * Whether the reaction in the summary is the load behind its peak stress. A
 * transient reports the last frame's, an envelope the largest of several cases,
 * and a vibrating part one amplified by resonance, so there only a factor on
 * the load holds and not a load.
 */
export function reactionIsAppliedLoad(summary: Pick<StructuralResultSummary, "transient" | "frequencyResponse">, variantKind?: RunVariantRef["kind"]): boolean {
  return !summary.transient && !summary.frequencyResponse && variantKind !== "envelope";
}
