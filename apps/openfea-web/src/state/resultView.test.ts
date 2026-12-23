import type { ResultSummary } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { nonlinearSummary } from "../newAnalysisFixtures";
import type { ResultData } from "./resultSession";
import { resultCases, resultQuantities } from "./resultView";
import { dynamicResults, staticResults } from "./testSupport";

const labels = (summary: ResultSummary, fields = staticResults("run-1").fields) => resultQuantities(summary, fields, "von_mises").map(({ label }) => label);

describe("what the colors can show", () => {
  test("follows the analysis, by the names of the results", () => {
    expect(labels(staticResults("run-1").summary)).toEqual(["Stress, von Mises", "Displacement", "Safety factor"]);
    expect(labels(dynamicResults("run-1").summary)).toEqual(["Stress, von Mises", "Displacement", "Safety factor", "Velocity", "Acceleration"]);
    expect(labels(nonlinearSummary)).toEqual(expect.arrayContaining(["Contact pressure", "Plastic strain"]));
    expect(labels({ analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 25 } as ResultSummary, [])).toEqual(["Temperature", "Heat flux"]);
    expect(labels({ analysisType: "modal_analysis", modes: [] } as unknown as ResultSummary, [])).toEqual(["Vibration shape"]);
    expect(labels({ analysisType: "linear_buckling", modes: [] } as unknown as ResultSummary, [])).toEqual(["Buckling shape"]);
  });

  test("has a key for the chosen stress measure, or the first where the result does not have it", () => {
    const { summary, fields } = staticResults("run-1");
    const tensor = fields.map((field) => (field.type === "stress" ? { ...field, tensorValues: Array.from({ length: 6 * field.values.length }, () => 1) } : field));
    const keys = (shown: typeof fields) => Object.fromEntries(resultQuantities(summary, shown, "max_shear").flatMap(({ id, shortcut }) => (shortcut ? [[shortcut, id]] : [])));
    expect(keys(tensor)).toEqual({ 1: "stress:max_shear", 2: "displacement" });
    expect(keys(fields)).toEqual({ 1: "stress:von_mises", 2: "displacement" });
  });
});

describe("the load cases of a result", () => {
  const variant = (id: string, kind: "case" | "combination" | "envelope", maxStress: number) => ({ id, name: id, kind, summary: staticResults("run-1", maxStress).summary, fields: [] });
  const all = [variant("Dead", "case", 3), variant("Wind", "case", 69), variant("Both", "combination", 6), variant("Envelope", "envelope", 69)];
  const cases = (held = all, factor = 1) => resultCases({ variants: held, variantRefs: all.map(({ id, name, kind }) => ({ id, name, kind })) } as unknown as Pick<ResultData, "variants" | "variantRefs">, factor);

  test("have their safety factor on the chosen basis, and one is the worst", () => {
    expect(cases().map(({ safetyFactor, worst }) => [safetyFactor, worst])).toEqual([["92", false], ["4", true], ["46", false], [undefined, false]]);
    expect(cases(all, 0.5)[1]!.safetyFactor).toBe("2");
    // The kind is only added when the name does not already say it.
    expect(cases().at(-1)!.name).toBe("Envelope");
  });

  test("have no worst while one of them is not in memory: it could be lower", () => {
    const held = cases(all.slice(1));
    expect(held[0]).toEqual({ id: "Dead", name: "Dead", worst: false, missed: false });
    expect(held.some(({ worst }) => worst)).toBe(false);
  });

  test("take their safety factor, and whether they miss the goal, from the answer", () => {
    const judged = [{ variantId: "Dead", safetyFactor: 92, state: "met" as const, decides: false }, { variantId: "Wind", safetyFactor: 1.2, state: "missed" as const, decides: false }, { variantId: "Both", safetyFactor: 46, state: "met" as const, decides: false }];
    const shown = resultCases({ variants: all, variantRefs: all.map(({ id, name, kind }) => ({ id, name, kind })) } as unknown as Pick<ResultData, "variants" | "variantRefs">, 1, judged);
    expect(shown.map(({ safetyFactor, missed }) => [safetyFactor, missed])).toEqual([["92", false], ["1.2", true], ["46", false], [undefined, false]]);
    // One whose stress outside the places left out is not known could be lower.
    const unknown = judged.map((item) => (item.variantId === "Both" ? { variantId: "Both", state: "open" as const, decides: false } : item));
    expect(resultCases({ variants: all, variantRefs: all.map(({ id, name, kind }) => ({ id, name, kind })) } as unknown as Pick<ResultData, "variants" | "variantRefs">, 1, unknown).some(({ worst }) => worst)).toBe(false);
  });

  test("the worst is the one the answer hangs on, also where that is no matter of its safety factor", () => {
    const judged = ["Dead", "Wind", "Both"].map((variantId) => ({ variantId, safetyFactor: variantId === "Wind" ? 4 : 46, state: "met" as const, decides: variantId === "Dead" }));
    const refs = all.map(({ id, name, kind }) => ({ id, name, kind }));
    const worst = (variants: typeof all) => resultCases({ variants, variantRefs: refs } as unknown as Pick<ResultData, "variants" | "variantRefs">, 1, judged).find((item) => item.worst)?.id;
    expect(worst(all)).toBe("Dead");
    // One that is not in memory was not judged, so it could decide.
    expect(worst(all.filter(({ id }) => id !== "Both"))).toBeUndefined();
  });

  test("are none for a single one", () => {
    expect(resultCases({ variants: all.slice(0, 1), variantRefs: [{ id: "Dead", name: "Dead", kind: "case" }] } as unknown as Pick<ResultData, "variants" | "variantRefs">, 1)).toEqual([]);
  });
});
