import { assessResultFailure } from "@openfea/schema";
import type { DisplayModel, FailureAssessment, ResultField, SafetyFactorStrength, StructuralResultSummary, Study } from "@openfea/schema";
import { drivenByImposedMotion } from "@openfea/study-core";
import { formatPercent } from "./meshConvergenceAnalysis";
import { canShowReverseLoadCapacity } from "./resultProvenance";
import { formatResultNumber } from "./unitDisplay";

/** "4.2 x applied load": the factor multiplies everything `scaledLoads` names. */
export function formatLoadFactor(loadFactor: number): string {
  return `${formatResultNumber(loadFactor)}× applied load`;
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
 * How many times larger the loads can be until the goal of a static study is
 * only just met, or in another analysis until the strength is reached. Null
 * where stress is not in proportion to them.
 */
export function loadMultiplier({ summary, displayModel, fields, study, answer }: {
  summary: StructuralResultSummary;
  displayModel: DisplayModel;
  fields: ResultField[];
  study: Study;
  answer: { loadMultiplier?: number } | null;
}): number | null {
  if (!canShowReverseLoadCapacity(summary, displayModel, fields, study)) return null;
  const multiplier = study.type === "static_stress" ? answer?.loadMultiplier : summary.safetyFactor;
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
