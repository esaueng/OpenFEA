import { describe, expect, test } from "vitest";
import type { Study } from "@openfea/schema";
import { boundariesFor, notCopied } from "./studyTypeSwitch";

function study(type: Study["type"], setup: { constraints?: number; loads?: number; loadType?: string } = {}): Study {
  return {
    id: `study-${type}`,
    name: `My ${type}`,
    type,
    constraints: Array.from({ length: setup.constraints ?? 0 }, (_, index) => ({ id: `c${index}`, type: type === "steady_state_thermal" ? "prescribed_temperature" : "fixed" })),
    loads: Array.from({ length: setup.loads ?? 0 }, (_, index) => ({ id: `l${index}`, type: setup.loadType ?? (type === "steady_state_thermal" ? "heat_flux" : "force") }))
  } as unknown as Study;
}

describe("the setup another analysis has no use for", () => {
  test("nothing between structural types that share supports and loads, or in an empty study", () => {
    expect(notCopied(study("static_stress", { constraints: 1, loads: 1 }), "dynamic_structural")).toBeNull();
    expect(notCopied(study("static_stress"), "steady_state_thermal")).toBeNull();
  });

  test("everything between structural and thermal, in the words of the study it stays in", () => {
    expect(notCopied(study("static_stress", { constraints: 2, loads: 1 }), "steady_state_thermal")).toBe("supports and loads");
    expect(notCopied(study("steady_state_thermal", { constraints: 1 }), "static_stress")).toBe("thermal boundaries");
  });

  test("a load the other analysis cannot take, even within one physics", () => {
    const heated = study("static_stress", { constraints: 1, loads: 2, loadType: "temperature" });
    expect(notCopied(heated, "harmonic_response")).toBe("loads");
    expect(notCopied(heated, "linear_buckling")).toBeNull();
  });
});

test("a load case that is off does not join in through one that takes none of it", () => {
  const source = {
    ...study("static_stress", { constraints: 1, loads: 2 }),
    loadCases: [{ id: "off", name: "Off", enabled: false, loadIds: ["l0"] }, { id: "on", name: "On", enabled: true, loadIds: ["l1"] }],
    loadCombinations: [{ id: "empty", name: "Empty", enabled: true, factors: [{ caseId: "off", factor: 0 }] }]
  } as Study;
  expect(boundariesFor(source, "linear_buckling").boundaries.loads.map(({ id }) => id)).toEqual(["l1"]);
});
