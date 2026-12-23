import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { boundaryHeatReadout, convectedHeatReadouts, headlineReaction, structuralHeadlineLabels } from "./resultHeadlineLabels";

describe("structural headline labels", () => {
  test("static runs keep their plain labels", () => {
    expect(structuralHeadlineLabels({})).toEqual({
      stress: "Max stress",
      displacement: "Max displacement",
      safetyFactor: "Safety factor",
      reactionForce: "Reaction force",
      peak: "Peak"
    });
  });

  test("dynamic runs say the headline is a peak over time, not the static result", () => {
    // Live review: the Bracket Demo's dynamic headline (1.827 MPa, 0.001433 mm)
    // matched static. That is physics, not a stale static result: the default
    // 0.1 s ramp is quasi-static for the stiff bracket, so the end-of-ramp
    // frame peaks at the static answer (computed dynamic and static differ in
    // the fifth significant figure). The labels must make the distinction.
    const labels = structuralHeadlineLabels({
      transient: { frameCount: 21, analysisType: "dynamic_structural", startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, peakDisplacement: 0.001433, peakDisplacementTimeSeconds: 0.1 }
    });
    expect(labels.stress).toBe("Peak stress over time");
    expect(labels.displacement).toBe("Peak displacement over time");
    expect(labels.safetyFactor).toBe("Min safety factor over time");
    expect(labels.reactionForce).toBe("Reaction force, final frame");
    expect(labels.peak).toBe("Peak over time");
  });

  test("the reaction force is the largest over time where the run kept it", () => {
    const transient = { frameCount: 21, analysisType: "dynamic_structural" as const, startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, peakDisplacement: 0.001433, peakDisplacementTimeSeconds: 0.1 };
    expect(structuralHeadlineLabels({ transient: { ...transient, peakReactionForce: 720 } }).reactionForce).toBe("Largest reaction force over time");
    expect(headlineReaction({ reactionForce: 500, transient: { ...transient, peakReactionForce: 720 } })).toBe(720);
    expect(headlineReaction({ reactionForce: 500, transient })).toBe(500);
  });

  test("with a safety-factor basis the label names it and that it is the model minimum (plan 036 R3.4)", () => {
    expect(structuralHeadlineLabels({}, "yield, von Mises").safetyFactor).toBe("Min safety factor (yield, von Mises)");
    expect(structuralHeadlineLabels({}, "allowable 138 MPa, von Mises").safetyFactor).toBe("Min safety factor (allowable 138 MPa, von Mises)");
    const dynamic = structuralHeadlineLabels({
      transient: { frameCount: 21, analysisType: "dynamic_structural", startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, peakDisplacement: 0.001433, peakDisplacementTimeSeconds: 0.1 }
    }, "ultimate, von Mises");
    expect(dynamic.safetyFactor).toBe("Min safety factor over time (ultimate, von Mises)");
  });

  test("an envelope says each peak may come from a different case", () => {
    expect(structuralHeadlineLabels({}, "yield, von Mises", "envelope")).toEqual({
      stress: "Max stress, any case",
      displacement: "Max displacement, any case",
      safetyFactor: "Min safety factor, any case (yield, von Mises)",
      reactionForce: "Largest reaction force",
      peak: "Peak, any case"
    });
    expect(structuralHeadlineLabels({}, undefined, "case").stress).toBe("Max stress");
  });

  test("a part that nothing holds in some direction has only a relative displacement", () => {
    expect(structuralHeadlineLabels({ diagnostics: [{ id: "unconstrained-motion", severity: "warning", source: "solver", message: "", suggestedActions: [] }] }).displacement).toBe("Max displacement, relative only");
  });

  test("boundary heat states its direction instead of a signed reaction", () => {
    expect(boundaryHeatReadout({ reactionHeat: -6.12 })).toEqual({ label: "Heat out at fixed temperatures", value: 6.12 });
    expect(boundaryHeatReadout({ reactionHeat: 3 })).toEqual({ label: "Heat in at fixed temperatures", value: 3 });
  });

  test("heat that passes through the air has its own rows", () => {
    expect(convectedHeatReadouts({})).toEqual([]);
    expect(convectedHeatReadouts({ convectedHeat: { gained: 0, lost: 12, share: 1 } })).toEqual([{ label: "Heat out to the air", value: 12 }]);
    expect(convectedHeatReadouts({ convectedHeat: { gained: 3, lost: 12, share: 1 } })).toEqual([{ label: "Heat out to the air", value: 12 }, { label: "Heat in from the air", value: 3 }]);
  });

  // The legend's peak is pinned in state/derived.test.ts.
  test("the results headline uses these labels", () => {
    const panel = readFileSync(resolve(__dirname, "components/panels/ResultsPanels.tsx"), "utf8");
    expect(panel).toContain("structuralHeadlineLabels(resultSummary, safetyFactorBasis.shortLabel, activeVariant?.kind)");
    expect(panel).not.toMatch(/label: "Max stress", value: formatResultMetric\(resultSummary\.maxStress/);
  });
});
