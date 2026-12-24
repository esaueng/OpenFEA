import type { RunVariantRef, StructuralResultSummary } from "@openfea/schema";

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
  // that it is the model minimum: "Lowest safety factor (yield, von Mises)".
  const basis = safetyFactorBasis ? ` (${safetyFactorBasis})` : "";
  if (variantKind === "envelope") {
    return {
      stress: "Highest stress, any case",
      displacement: "Largest displacement, any case",
      safetyFactor: `Lowest safety factor, any case${basis}`,
      reactionForce: "Largest reaction force",
      peak: "Peak, any case"
    };
  }
  if (summary.frequencyResponse) {
    return {
      stress: "Highest stress amplitude",
      displacement: "Largest displacement amplitude",
      safetyFactor: `Lowest safety factor on the amplitude${basis}`,
      reactionForce: "Reaction force amplitude",
      peak: "Peak amplitude"
    };
  }
  if (!summary.transient) {
    return { stress: "Highest stress", displacement: `Largest displacement${isMovementRelative(summary) ? ", relative only" : ""}`, safetyFactor: basis ? `Lowest safety factor${basis}` : "Safety factor", reactionForce: "Reaction force", peak: "Peak" };
  }
  return {
    stress: "Highest stress over time",
    displacement: "Largest displacement over time",
    safetyFactor: `Lowest safety factor over time${basis}`,
    reactionForce: summary.transient.peakReactionForce === undefined ? "Reaction force, final frame" : "Largest reaction force over time",
    peak: "Peak over time"
  };
}

/** The force that `structuralHeadlineLabels` names, in `reactionForceUnits`. */
export const headlineReaction = ({ reactionForce, transient }: Pick<StructuralResultSummary, "reactionForce" | "transient">) => transient?.peakReactionForce ?? reactionForce;
