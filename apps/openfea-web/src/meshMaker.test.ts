import { describe, expect, it } from "vitest";
import type { Study } from "@openfea/schema";
import { hasCountedMesh, mesherOf, stretchingNotes } from "./meshMaker";

it("knows a mesh from an estimate, whichever mesher made it", () => {
  const sources = ["wasm_openfea", "wasm_gmsh", "core_solver", "preset_estimate", undefined];
  expect(sources.map((source) => mesherOf({ source }))).toEqual(["openfea", "gmsh", undefined, undefined, undefined]);
  expect(sources.map((source) => hasCountedMesh({ source }))).toEqual([true, true, true, false, false]);
});

describe("stretchingNotes", () => {
  const long = { factor: 4, across: 1, twist: 0.02, walls: 0.02, panel: 0, neededNodes: null, maxNodes: 166_666 };
  const notes = (change: Partial<typeof long>, type = "static_stress") => stretchingNotes({ ...long, ...change }, { type: type as Study["type"] }, 5);

  it("leaves out the nodes where another note has them", () => {
    expect(stretchingNotes(long, { type: "static_stress" }, undefined)).toEqual(["The elements are up to 4 times longer along the straight pieces of the part. The stress around a load or support in the middle of such a piece is less exact."]);
  });

  it("names what comes out too stiff only from 5% on", () => {
    expect(notes({})).toEqual(["A mesh at 5 mm would need more than the 166,666 nodes that can be solved here, so the elements are up to 4 times longer along the straight pieces of the part. The stress around a load or support in the middle of such a piece is less exact."]);
    expect(notes({ twist: 0.3 })[1]).toMatch(/up to 30% too stiff in twist/);
    expect(notes({ walls: 0.08 })[1]).toMatch(/up to 8% too stiff where they bend across the part/);
    expect(notes({ twist: 0.3, walls: 0.08 })).toHaveLength(3);
  });

  it("warns about the buckling of walls in a buckling study", () => {
    expect(notes({ panel: 0.4 }, "linear_buckling")[1]).toMatch(/11 to 72% too high/);
    expect(notes({ panel: 0.05 }, "linear_buckling")[1]).toMatch(/can give a load that is too high/);
  });

  it("says nothing about stiffness where heat flows", () => {
    expect(notes({ twist: 0.3, walls: 0.3 }, "steady_state_thermal")).toEqual(["A mesh at 5 mm would need more than the 166,666 nodes that can be solved here, so the elements are up to 4 times longer along the straight pieces of the part."]);
  });
});
