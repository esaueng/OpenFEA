import { afterEach, expect, test, vi } from "vitest";
import type { DisplayModel, Study } from "@openfea/schema";
import { solvedBlockDivisions, structuredBlockGrid } from "./index";

afterEach(() => { vi.unstubAllGlobals(); });

const block = (x: number, y: number, z: number, units: "mm" | "m" = "mm"): DisplayModel => ({ id: "block", name: "block", bodyCount: 1, dimensions: { x, y, z, units }, faces: [] });
const study = (targetSizeMm: number | undefined, solverSettings: Record<string, unknown> = {}) =>
  ({ type: "static_stress", materialAssignments: [], loads: [], constraints: [], contacts: [], solverSettings, meshSettings: { preset: "medium", status: "not_started", ...(targetSizeMm === undefined ? {} : { targetSizeMm }) } }) as unknown as Study;

/** With the summary that a mesh made now would leave. */
function meshed(part: DisplayModel, of: Study): Study {
  const { nodes, elements, cellSizeMm } = structuredBlockGrid(part, of);
  const requestedMeshSizeMm = of.meshSettings.targetSizeMm ?? cellSizeMm;
  return { ...of, meshSettings: { ...of.meshSettings, status: "complete", summary: { nodes, elements, warnings: [], density: { requestedMeshSizeMm, actualMeshSizeMm: cellSizeMm } } } };
}

test("the summary of a mesh gives its very cells again, whatever the shape and the size", () => {
  // A small device, where nearly every size below has to be coarsened.
  vi.stubGlobal("navigator", { deviceMemory: 0.25 });
  let coarsened = 0;
  for (const part of [block(100, 100, 100), block(180, 24, 24), block(1000, 1, 1), block(37.3, 11.9, 0.7), block(25.4, 50.8, 3.175), block(0.18, 0.024, 0.031, "m")]) {
    for (let size = 0.11; size < 60; size *= 1.13) {
      const yielding = study(size, { yielding: true });
      const planned = structuredBlockGrid(part, yielding);
      if (planned.coarsened) coarsened += 1;
      expect(solvedBlockDivisions(part, { ...meshed(part, yielding), solverSettings: {} } as Study)).toEqual(planned.divisions);
    }
  }
  expect(coarsened).toBeGreaterThan(50);
});

test("a summary that does not fit the block or its size is not followed", () => {
  vi.stubGlobal("navigator", { deviceMemory: 0.25 });
  const part = block(100, 100, 100);
  const old = meshed(part, study(1, { yielding: true }));
  const now = { ...old, solverSettings: {} } as Study;
  const { divisions } = structuredBlockGrid(part, now);
  expect(solvedBlockDivisions(part, now)).not.toEqual(divisions);
  const { summary } = now.meshSettings;
  for (const meshSettings of [
    { ...now.meshSettings, status: "not_started" as const },
    { ...now.meshSettings, summary: undefined },
    { ...now.meshSettings, summary: { ...summary!, nodes: summary!.nodes + 1 } },
    { ...now.meshSettings, summary: { ...summary!, density: undefined } },
    { ...now.meshSettings, summary: { ...summary!, density: { ...summary!.density, requestedMeshSizeMm: 2 } } },
    // More cells than any study may have.
    { ...now.meshSettings, summary: { ...summary!, nodes: 401 ** 3, density: { requestedMeshSizeMm: 1, actualMeshSizeMm: 0.5 } } }
  ]) expect(solvedBlockDivisions(part, { ...now, meshSettings })).toEqual(divisions);
  // A preset gives the same grid for every study.
  expect(solvedBlockDivisions(part, meshed(part, study(undefined)))).toEqual(structuredBlockGrid(part, study(undefined)).divisions);
});
