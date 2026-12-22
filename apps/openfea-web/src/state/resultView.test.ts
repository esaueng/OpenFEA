import type { ResultSummary } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { nonlinearSummary } from "../newAnalysisFixtures";
import type { ResultData } from "./resultSession";
import { resultCases, resultQuantities } from "./resultView";
import { dynamicResults, staticResults } from "./testSupport";

const labels = (summary: ResultSummary, fields = staticResults("run-1").fields) => resultQuantities(summary, fields).map(({ label }) => label);

describe("what the colors can show", () => {
  test("follows the analysis, by the names of the results", () => {
    expect(labels(staticResults("run-1").summary)).toEqual(["Stress, von Mises", "Displacement", "Safety factor"]);
    expect(labels(dynamicResults("run-1").summary)).toEqual(["Stress, von Mises", "Displacement", "Safety factor", "Velocity", "Acceleration"]);
    expect(labels(nonlinearSummary)).toEqual(expect.arrayContaining(["Contact pressure", "Plastic strain"]));
    expect(labels({ analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 25 } as ResultSummary, [])).toEqual(["Temperature", "Heat flux"]);
    expect(labels({ analysisType: "modal_analysis", modes: [] } as unknown as ResultSummary, [])).toEqual(["Mode shape"]);
  });
});

describe("the load cases of a result", () => {
  const variant = (id: string, kind: "case" | "combination" | "envelope", maxStress: number) => ({ id, name: id, kind, summary: staticResults("run-1", maxStress).summary, fields: [] });
  const all = [variant("Dead", "case", 3), variant("Wind", "case", 69), variant("Both", "combination", 6), variant("Envelope", "envelope", 69)];
  const cases = (held = all, factor = 1) => resultCases({ variants: held, variantRefs: all.map(({ id, name, kind }) => ({ id, name, kind })) } as unknown as Pick<ResultData, "variants" | "variantRefs">, factor);

  test("have their safety factor on the chosen basis, and one is the worst", () => {
    expect(cases().map(({ safetyFactor, worst }) => [safetyFactor, worst])).toEqual([["92", false], ["4", true], ["46", false], ["4", false]]);
    expect(cases(all, 0.5)[1]!.safetyFactor).toBe("2");
    // The kind is only added when the name does not already say it.
    expect(cases().at(-1)!.name).toBe("Envelope");
  });

  test("have no worst while one of them is not in memory: it could be lower", () => {
    const held = cases(all.slice(1));
    expect(held[0]).toEqual({ id: "Dead", name: "Dead", worst: false });
    expect(held.some(({ worst }) => worst)).toBe(false);
  });

  test("are none for a single one", () => {
    expect(resultCases({ variants: all.slice(0, 1), variantRefs: [{ id: "Dead", name: "Dead", kind: "case" }] } as unknown as Pick<ResultData, "variants" | "variantRefs">, 1)).toEqual([]);
  });
});
