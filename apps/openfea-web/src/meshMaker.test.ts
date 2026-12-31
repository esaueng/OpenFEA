import { describe, expect, it } from "vitest";
import type { Study } from "@openfea/schema";
import { hasCountedMesh, mesherOf, refusalOf, stretchingNotes, wasStopped, whyNotOurMesher } from "./meshMaker";

const oneBody = { meshes: [{ positions: [0, 0, 0] }] } as never;
const study = (change: Partial<Study> = {}) => ({ contacts: [], meshSettings: {}, ...change }) as unknown as Study;

describe("whyNotOurMesher", () => {
  it("finds nothing against one body in millimetres", () => {
    expect(whyNotOurMesher(study(), oneBody, "mm")).toBeNull();
  });

  it.each<[string, Parameters<typeof whyNotOurMesher>]>([
    ["several-bodies", [study(), { meshes: [{ positions: [0, 0, 0] }, { positions: [0, 0, 0] }] } as never, "mm"]],
    ["several-bodies", [study(), { meshes: [] }, "mm"]],
    ["local-sizes", [study({ meshSettings: { localSizing: [{}] } } as never), oneBody, "mm"]],
    ["connections", [study({ contacts: [{}] } as never), oneBody, "mm"]],
    ["units", [study(), oneBody, "m"]]
  ])("says %s", (code, given) => {
    expect(whyNotOurMesher(...given)?.code).toBe(code);
  });
});

it("knows a mesh from an estimate, whichever mesher made it", () => {
  const sources = ["wasm_openfea", "wasm_gmsh", "core_solver", "preset_estimate", undefined];
  expect(sources.map((source) => mesherOf({ source }))).toEqual(["openfea", "gmsh", undefined, undefined, undefined]);
  expect(sources.map((source) => hasCountedMesh({ source }))).toEqual([true, true, true, false, false]);
});

it("tells a stop by the user from one for time", () => {
  const stopped = (code?: string) => Object.assign(new Error("Stopped."), { name: "AbortError", code });
  expect(wasStopped(stopped())).toBe(true);
  expect(wasStopped(stopped("timeout"))).toBe(false);
  expect(refusalOf(stopped("timeout"))).toEqual({ code: "timeout", message: "ours gave none: Stopped" });
  expect(refusalOf(undefined)).toEqual({ code: "stopped", message: "ours gave none: no reason given" });
});

describe("stretchingNotes", () => {
  const long = { factor: 4, across: 1, twist: 0.02, walls: 0.02, panel: 0, neededNodes: null, maxNodes: 166_666 };
  const notes = (change: Partial<typeof long>, type = "static_stress") => stretchingNotes({ ...long, ...change }, { type: type as Study["type"] }, 5);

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
