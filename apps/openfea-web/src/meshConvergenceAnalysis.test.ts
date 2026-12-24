import { describe, expect, test } from "vitest";
import type { MeshConvergenceRung } from "@openfea/schema";
import { analyzeConvergence, analyzeRegionStress, convergenceHeadline, describeConvergence, distanceFromFinest, inconclusiveAdvice, lastMeshesAgree, observedOrder, richardsonExtrapolation, statedEstimate } from "./meshConvergenceAnalysis";

const ELEMENTS = [360, 1242, 2880] as const;
const SIZES = ELEMENTS.map((count) => count ** (-1 / 3)) as [number, number, number];

function ladder(displacement: (h: number) => number, stress: (h: number) => number, patch: Partial<MeshConvergenceRung> = {}): { rungs: MeshConvergenceRung[] } {
  return {
    rungs: (["coarse", "medium", "fine"] as const).map((requestedPreset, index) => ({
      requestedPreset,
      status: "complete",
      actualNodeCount: 1000 * (index + 1),
      actualElementCount: ELEMENTS[index],
      totalDofs: 3000 * (index + 1),
      freeDofs: 2900 * (index + 1),
      actualMeshSizeMm: 10,
      elementType: "Tet10",
      maxDisplacement: displacement(SIZES[index]!),
      displacementUnits: "mm",
      rawElementPeakVonMises: stress(SIZES[index]!),
      stressUnits: "MPa",
      ...patch
    }))
  };
}

describe("mesh convergence analysis", () => {
  test("recovers the order and limit of f = L + C h^p for unequal refinement ratios", () => {
    for (const order of [1, 2, 3.4]) {
      const values = SIZES.map((h) => 7 - 40 * h ** order) as [number, number, number];
      expect(observedOrder(values, SIZES)!).toBeCloseTo(order, 6);
      expect(richardsonExtrapolation(values[1], values[2], SIZES[1] / SIZES[2], order)).toBeCloseTo(7, 9);
    }
  });

  test("reports no order for values that rise and fall, and a negative one for growing changes", () => {
    expect(observedOrder([1, 1.2, 1.1], SIZES)).toBeNull();
    expect(observedOrder(SIZES.map((h) => 5 * h ** -0.4) as [number, number, number], SIZES)!).toBeCloseTo(-0.4, 6);
  });

  test("judges the distance from the mesh-independent value, not the last step", () => {
    // First-order displacement: the last step is 3.9% but 11% remains, which a step-size rule would accept at 5%.
    const slow = analyzeConvergence(ladder((h) => 1 - 1.5 * h, () => 10)).displacement;
    expect(slow.lastChange!).toBeLessThan(0.05);
    expect(slow.estimatedError!).toBeCloseTo(1.5 * SIZES[2], 6);
    expect(slow.verdict).toBe("not_converged");
    expect(describeConvergence(slow, "SI")).toContain("Use a finer mesh");

    const good = analyzeConvergence(ladder((h) => 1 - 0.5 * h ** 2, (h) => 100 - 80 * h ** 1.5));
    expect(good.displacement).toMatchObject({ label: "Largest displacement", verdict: "converged" });
    expect(good.displacement.extrapolated!).toBeCloseTo(1, 9);
    expect(good.peak_stress.verdict).toBe("converged");
    expect(convergenceHeadline(ladder((h) => 1 - 0.5 * h ** 2, (h) => 100 - 80 * h ** 1.5))).toBe("Movement settled, highest stress settled");
  });

  test("words an error too small to name as a limit, not as an estimate", () => {
    const wording = (scale: number) => describeConvergence(analyzeConvergence(ladder((h) => 1 - scale * h ** 2, () => 10)).displacement, "SI");
    expect(wording(0.5)).toMatch(/has settled to within about \d/);
    expect(wording(0.05)).toContain("has settled to within less than 0.1%.");
  });

  test("limits the extrapolation to the element's own order", () => {
    // A fitted order of 8 is luck; a linear element converges no faster than h^2 in displacement.
    const linear = analyzeConvergence(ladder((h) => 1 - 1e5 * h ** 8, () => 10, { elementType: "Tet4" })).displacement;
    expect(linear.observedOrder!).toBeCloseTo(8, 4);
    expect(linear.estimatedError!).toBeGreaterThan(1e5 * SIZES[2] ** 8);
  });

  test("states no estimate when the steps shrink faster than the element can converge", () => {
    // A drilled plate: the ultra mesh of 15,226 elements gave 0.03999 mm, 0.3% above the fine one.
    const solved = [[1128, 0.0395, 74.64], [2215, 0.0398, 78.92], [5301, 0.03986, 81.65]] as const;
    const plate = { rungs: ladder(() => 1, () => 1).rungs.map((rung, index) => ({ ...rung, actualElementCount: solved[index]![0], maxDisplacement: solved[index]![1], rawElementPeakVonMises: solved[index]![2] })) };
    const { displacement, peak_stress: stress } = analyzeConvergence(plate);
    expect(displacement.observedOrder!).toBeGreaterThan(7);
    expect(displacement.verdict).toBe("converged");
    expect(statedEstimate(displacement)).toBeUndefined();
    expect(describeConvergence(displacement, "SI")).toBe("Largest displacement passes this check: the last step changed it by 0.2%. The steps shrink too unevenly to say how close it is to the value on an endlessly fine mesh.");
    expect(stress).toMatchObject({ verdict: "converged", uneven: true });
    expect(describeConvergence(stress, "SI")).toMatch(/^Highest von Mises stress passes this check: the last step changed it by 3\.3%\./);
    // An order at the limit but for rounding is steady.
    const atLimit = analyzeConvergence(ladder((h) => 1 - 0.5 * h ** 2, () => 10, { elementType: "Tet4" }));
    expect(statedEstimate(atLimit.displacement)).toBeCloseTo(1, 6);
    // Three equal values have no steps to be uneven.
    expect(statedEstimate(atLimit.peak_stress)).toBe(10);
  });

  test("calls a stress that keeps climbing singular, and says where", () => {
    const { displacement, peak_stress: stress } = analyzeConvergence(ladder((h) => 1 - 0.2 * h ** 2, (h) => 12 * h ** -0.45));
    expect(displacement.verdict).toBe("converged");
    expect(stress.verdict).toBe("singular_suspected");
    expect(stress.extrapolated).toBeUndefined();
    expect(describeConvergence(stress, "SI", "inside_corner")).toContain("sharp inside corner");
    // A falling stress with no order is just unconverged.
    expect(analyzeConvergence(ladder(() => 1, (h) => 12 * h ** 0.2)).peak_stress.verdict).toBe("not_converged");
  });

  test("a finer mesh is only advised where it can settle the value", () => {
    // Order 0.8, still far from its estimate.
    const { displacement, peak_stress: stress } = analyzeConvergence(ladder((h) => 1 - 0.5 * h ** 0.8, (h) => 12 - 8 * h ** 0.8));
    expect(stress.verdict).toBe("not_converged");
    expect(describeConvergence(stress, "SI", "elsewhere")).toContain("Use a finer mesh before you rely on it.");
    expect(describeConvergence(displacement, "SI", "inside_corner")).toContain("Use a finer mesh before you rely on it.");
    for (const site of ["inside_corner", "support_edge"] as const) {
      expect(describeConvergence(stress, "SI", site)).toContain("the calculated stress grows without limit. Read the stress a few elements away from it");
      expect(describeConvergence(stress, "SI", site)).not.toContain("finer mesh");
    }
  });

  test("accepts oscillating values only inside the tolerance band", () => {
    const wobble = (amplitude: number) => (h: number) => 1 + (h === SIZES[1] ? amplitude : 0);
    expect(analyzeConvergence(ladder(wobble(0.01), () => 10)).displacement.verdict).toBe("converged");
    expect(analyzeConvergence(ladder(wobble(0.05), () => 10)).displacement.verdict).toBe("not_converged");
  });

  test("refuses to judge an incomplete ladder, a mixed element order or too little refinement", () => {
    const good = ladder((h) => 1 - h ** 2, () => 10);
    const skipped = { rungs: good.rungs.map((rung, index) => index === 2 ? { ...rung, status: "skipped" as const, skipReason: "too large" } : rung) };
    expect(convergenceHeadline(skipped)).toBe("Not clear yet");
    const mixed = { rungs: good.rungs.map((rung, index) => index === 2 ? { ...rung, elementType: "Tet4" as const } : rung) };
    expect(analyzeConvergence(mixed).displacement.verdict).toBe("inconclusive");
    const barely = { rungs: good.rungs.map((rung, index) => ({ ...rung, actualElementCount: 1000 + index * 50 })) };
    expect(analyzeConvergence(barely).displacement.verdict).toBe("inconclusive");

    expect(inconclusiveAdvice(good)).toBeNull();
    expect(inconclusiveAdvice(skipped)).toEqual({ message: "The fine mesh is too large to solve in the browser. Simplify the part and check again.", remedy: "convergence_check" });
    expect(inconclusiveAdvice(mixed)?.message).toContain("different element types");
  });

  test("does not blame the meshes for a value that falls to zero", () => {
    const { displacement } = analyzeConvergence(ladder((h) => (h === SIZES[2] ? 0 : h), () => 10));
    expect(displacement.verdict).toBe("inconclusive");
    expect(describeConvergence(displacement, "SI")).toBe("Largest displacement cannot be judged: it is zero on the fine mesh but not on a coarser one.");
  });

  test("blames the meshes when they cannot be compared, also for a value that is zero", () => {
    const mixed = ladder((h) => h, () => 0).rungs.map((rung, index) => ({ ...rung, elementType: index ? "Tet10" as const : "Tet4" as const }));
    const { peak_stress: stress } = analyzeConvergence({ rungs: mixed });
    expect(stress.verdict).toBe("inconclusive");
    expect(describeConvergence(stress, "SI")).toBe("Highest von Mises stress cannot be judged: it needs three completed meshes of the same element type, each clearly finer than the last.");
  });

  test("says which meshes are too alike, why, and what to do", () => {
    // A part with engraved text: the small letters set the element count of the quick presets.
    const counts = [8104, 10_543, 17_137];
    const engraved = { rungs: ladder(() => 1, () => 10).rungs.map((rung, index) => ({ ...rung, actualElementCount: counts[index] })) };
    expect(convergenceHeadline(engraved)).toBe("Not clear yet");
    const advice = inconclusiveAdvice(engraved)!;
    expect(advice.message).toMatch(/^The medium mesh is hardly finer than the coarse one \(10,543 against 8,104 elements\)/);
    expect(advice.message).toContain("Remove details that carry no load and check again, or run the study with smaller elements and compare the results.");
    expect(advice.remedy).toBe("finer_mesh");
  });

  test("reads a record from before peak displacement was tracked as a probe study", () => {
    const old = ladder(() => 1, () => 10);
    const rungs = old.rungs.map(({ maxDisplacement: _max, elementType: _type, ...rung }) => ({ ...rung, probeDisplacement: 0.4 }));
    expect(analyzeConvergence({ rungs }).displacement).toMatchObject({ label: "Displacement of the tracked point", values: [0.4, 0.4, 0.4], verdict: "converged" });
  });

  test("prints values in the project's units", () => {
    const { displacement } = analyzeConvergence(ladder((h) => 25.4 - 5 * h ** 2, () => 10));
    expect(describeConvergence(displacement, "US")).toContain("1 in");
  });

  test("the rest of a part settles while its corner keeps rising", () => {
    const { rungs } = ladder(() => 1, () => 60);
    const regions = [[46.6, 27], [52.9, 29.8], [62.6, 29]].map(([corner, rest]) => ({ corner: { stress: corner!, pointMm: [0, 0, 0] as [number, number, number], bandMm: 4 }, rest: { stress: rest!, pointMm: [9, 0, 0] as [number, number, number] } }));
    const record = { rungs: rungs.map((rung, mesh) => ({ ...rung, regions: regions[mesh]! })) };
    const rest = analyzeRegionStress(record, ["rest"])!;
    expect(rest.values).toEqual([27, 29.8, 29]);
    expect(lastMeshesAgree(rest)).toBe(true);
    expect(distanceFromFinest(rest, 29.8)).toBeCloseTo(0.0276, 4);
    const corner = analyzeRegionStress(record, ["corner"])!;
    expect(corner.verdict).toBe("singular_suspected");
    expect(lastMeshesAgree(corner)).toBe(false);
    // Together the higher one stands for both.
    expect(analyzeRegionStress(record, ["corner", "rest"])!.values).toEqual(corner.values);
    expect(analyzeRegionStress(record, ["held_edge"])!.verdict).toBe("inconclusive");
    expect(analyzeRegionStress({ rungs }, ["rest"])).toBeNull();
  });
});
