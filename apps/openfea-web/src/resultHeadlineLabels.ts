import type { RunVariantRef, StructuralResultSummary, ThermalResultSummary } from "@openfea/schema";

export type StructuralHeadlineLabels = {
  stress: string;
  displacement: string;
  safetyFactor: string;
  reactionForce: string;
  /** Prefix for the legend's run-wide peak ("Peak 1.83 MPa"). */
  peak: string;
};

/** The run went ahead with a part that nothing holds in some direction, so only where its points stand to each other is known. */
export const isMovementRelative = ({ diagnostics }: Pick<StructuralResultSummary, "diagnostics">) => diagnostics?.some(({ id }) => id === "unconstrained-motion") === true;

/**
 * What each structural headline number is. A dynamic run's summary holds the
 * peak over time (stress, displacement), the minimum safety factor over
 * time and the largest reaction, or in an older result the last frame's; the
 * legend and frame scrubber show one frame. Under the default ramp load on a
 * stiff part (the Bracket Demo) the peak is the end-of-ramp, full-load frame, so it legitimately
 * matches the static answer to display precision; the label has to say it is a
 * peak over time so it is not read as the static result shown for a dynamic run.
 * A frequency response reports amplitudes at the frequency with the largest one.
 * An envelope mixes cases: its stress, displacement and reaction can each come
 * from a different one.
 */
export function structuralHeadlineLabels(
  summary: Pick<StructuralResultSummary, "transient" | "frequencyResponse" | "diagnostics">,
  safetyFactorBasis?: string,
  variantKind?: RunVariantRef["kind"]
): StructuralHeadlineLabels {
  // With a basis (plan 036 R3.4) the label says what the factor divides by and
  // that it is the model minimum: "Min safety factor (yield, von Mises)".
  const basis = safetyFactorBasis ? ` (${safetyFactorBasis})` : "";
  if (variantKind === "envelope") {
    return {
      stress: "Max stress, any case",
      displacement: "Max displacement, any case",
      safetyFactor: `Min safety factor, any case${basis}`,
      reactionForce: "Largest reaction force",
      peak: "Peak, any case"
    };
  }
  if (summary.frequencyResponse) {
    return {
      stress: "Peak stress amplitude",
      displacement: "Peak displacement amplitude",
      safetyFactor: `Min safety factor on the amplitude${basis}`,
      reactionForce: "Reaction force amplitude",
      peak: "Peak amplitude"
    };
  }
  if (!summary.transient) {
    return { stress: "Max stress", displacement: `Max displacement${isMovementRelative(summary) ? ", relative only" : ""}`, safetyFactor: basis ? `Min safety factor${basis}` : "Safety factor", reactionForce: "Reaction force", peak: "Peak" };
  }
  return {
    stress: "Peak stress over time",
    displacement: "Peak displacement over time",
    safetyFactor: `Min safety factor over time${basis}`,
    reactionForce: summary.transient.peakReactionForce === undefined ? "Reaction force, final frame" : "Largest reaction force over time",
    peak: "Peak over time"
  };
}

/** The force that `structuralHeadlineLabels` names, in `reactionForceUnits`. */
export const headlineReaction = ({ reactionForce, transient }: Pick<StructuralResultSummary, "reactionForce" | "transient">) => transient?.peakReactionForce ?? reactionForce;

export function convectedHeatReadouts({ convectedHeat }: Pick<ThermalResultSummary, "convectedHeat">): Array<{ label: string; value: number }> {
  if (!convectedHeat) return [];
  const { gained, lost } = convectedHeat;
  return [...(lost || !gained ? [{ label: "Heat out to the air", value: lost }] : []), ...(gained ? [{ label: "Heat in from the air", value: gained }] : [])];
}

/**
 * Heat the fixed-temperature faces exchange. The solver reports it as heat put
 * in, so a part that sheds its applied heat has a negative value.
 */
export function boundaryHeatReadout(summary: Pick<ThermalResultSummary, "reactionHeat">): { label: string; value: number } {
  return summary.reactionHeat <= 0
    ? { label: "Heat out at fixed temperatures", value: Math.abs(summary.reactionHeat) }
    : { label: "Heat in at fixed temperatures", value: summary.reactionHeat };
}
