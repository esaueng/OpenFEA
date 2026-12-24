import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { headlineReaction, structuralHeadlineLabels } from "./resultHeadlineLabels";

describe("structural headline labels", () => {
  test("static runs keep their plain labels", () => {
    expect(structuralHeadlineLabels({})).toEqual({
      stress: "Highest stress",
      displacement: "Largest movement",
      safetyFactor: "Safety factor",
      reactionForce: "Force at the supports",
      peak: "Highest"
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
    expect(labels.stress).toBe("Highest stress over time");
    expect(labels.displacement).toBe("Largest movement over time");
    expect(labels.safetyFactor).toBe("Lowest safety factor over time");
    expect(labels.reactionForce).toBe("Force at the supports at the end");
    expect(labels.peak).toBe("Highest over time");
  });

  test("the reaction force is the largest over time where the run kept it", () => {
    const transient = { frameCount: 21, analysisType: "dynamic_structural" as const, startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, peakDisplacement: 0.001433, peakDisplacementTimeSeconds: 0.1 };
    expect(structuralHeadlineLabels({ transient: { ...transient, peakReactionForce: 720 } }).reactionForce).toBe("Largest force at the supports over time");
    expect(headlineReaction({ reactionForce: 500, transient: { ...transient, peakReactionForce: 720 } })).toBe(720);
    expect(headlineReaction({ reactionForce: 500, transient })).toBe(500);
  });

  test("with a safety-factor basis the label names it and that it is the model minimum (plan 036 R3.4)", () => {
    expect(structuralHeadlineLabels({}, "yield, von Mises").safetyFactor).toBe("Lowest safety factor (yield, von Mises)");
    expect(structuralHeadlineLabels({}, "allowable 138 MPa, von Mises").safetyFactor).toBe("Lowest safety factor (allowable 138 MPa, von Mises)");
    const dynamic = structuralHeadlineLabels({
      transient: { frameCount: 21, analysisType: "dynamic_structural", startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, peakDisplacement: 0.001433, peakDisplacementTimeSeconds: 0.1 }
    }, "ultimate, von Mises");
    expect(dynamic.safetyFactor).toBe("Lowest safety factor over time (ultimate, von Mises)");
  });

  test("an envelope says each peak may come from a different case", () => {
    expect(structuralHeadlineLabels({}, "yield, von Mises", "envelope")).toEqual({
      stress: "Highest stress, any case",
      displacement: "Largest movement, any case",
      safetyFactor: "Lowest safety factor, any case (yield, von Mises)",
      reactionForce: "Largest force at the supports",
      peak: "Highest, any case"
    });
    expect(structuralHeadlineLabels({}, undefined, "case").stress).toBe("Highest stress");
  });

  test("a part that nothing holds in some direction has only a relative displacement", () => {
    expect(structuralHeadlineLabels({ diagnostics: [{ id: "unconstrained-motion", severity: "warning", source: "solver", message: "", suggestedActions: [] }] }).displacement).toBe("Largest movement, relative only");
  });

  // The legend's peak is pinned in state/derived.test.ts.
  test("the results headline uses these labels", () => {
    const figures = readFileSync(resolve(__dirname, "state/resultFigures.ts"), "utf8");
    expect(figures).toContain("structuralHeadlineLabels(summary, safetyFactorBasis.shortLabel, variantKind)");
    expect(figures).not.toMatch(/label: "Highest stress", value: formatResultMetric\(summary\.maxStress,/);
  });
});
