// The bracket sample through the app's own path: our mesher meshes it at every
// size that can be asked for, and Gmsh is never asked. Only the message
// plumbing of the mesh worker is replaced.
import { beforeEach, expect, test, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import { geometrySourceForStudy } from "@openfea/core-adapter";
import type { MeshQuality, Study } from "@openfea/schema";
import { createLocalSampleProject, openLocalProjectPayload } from "../localProjectFactory";
import { meshPlanForStudy } from "../meshPlan";
import { buildLocalProjectFile } from "../projectFile";
import { bracketStudyByGmsh } from "../testing/bracketByGmsh";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { runMeshOperation } from "../workers/meshOperations";
import type { MeshWorkerPayloads } from "../workers/meshProtocol";
import { generateWasmMeshForStudy } from "./wasmMeshing";

type Point = [number, number, number];
type Payload = MeshWorkerPayloads["meshStepFile"];
const { asked } = vi.hoisted(() => ({ asked: [] as string[] }));

vi.stubGlobal("Worker", class {});
vi.mock("../workers/meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: Payload) => {
    asked.push(payload.ownMesher ? "openfea" : "gmsh");
    return runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk);
  },
  cancelMeshWork: () => {}
}));

const { project, displayModel } = await createLocalSampleProject("bracket", "static_stress");
const [opened] = project.studies as [Study];

beforeEach(() => { asked.length = 0; });

async function meshed(size: MeshQuality | number, elementOrder = 2, from = opened) {
  const study = {
    ...from,
    solverSettings: { ...from.solverSettings, elementOrder },
    meshSettings: typeof size === "number" ? { preset: "medium", status: "not_started", targetSizeMm: size } : { preset: size, status: "not_started" }
  } as Study;
  const plan = meshPlanForStudy(study, displayModel, null)!;
  const result = await generateWasmMeshForStudy({ study, displayModel, geometry: geometrySourceForStudy(study, displayModel) });
  return { plan, study: result!.study, summary: result!.study.meshSettings.summary! };
}

test.each([1, 2].flatMap((order) => ["coarse", "medium", "fine", "ultra", 15, 12, 10, 8, 6, 5, 4, 3].map((size) => [size as MeshQuality | number, order] as const)))("%s with elements of order %i is meshed by our mesher, near the estimate", { timeout: 30_000 }, async (size, order) => {
  const { plan, summary } = await meshed(size, order);
  expect(asked).toEqual(["openfea"]);
  expect(summary.mesher).toEqual({ name: "openfea" });
  expect(summary.density).toMatchObject({ elementOrder: order, actualMeshSizeMm: plan.sizeMm });
  if (typeof size === "number") expect(plan.sizeMm).toBe(size);
  // The estimate is fitted to sizes that fit in the walls; those are 10 mm.
  if (size !== 15) expect(Math.abs(plan.nodes / summary.nodes - 1)).toBeLessThan(0.25);
});

test("a size that needs more nodes than can be solved gets coarser, and that is said", { timeout: 60_000 }, async () => {
  const { plan, summary } = await meshed(0.9);
  expect(asked).toEqual(["openfea"]);
  expect(plan.coarser).toMatchObject({ maxNodes: 333_333 });
  expect(summary.nodes).toBeLessThanOrEqual(333_333);
  expect(summary.warnings).toContainEqual(expect.stringMatching(/^A mesh at 0\.9 mm would need more than the 333,333 nodes that can be solved here, so the elements were made 1\.\d+ mm large\./));
});

test("a bracket saved with a mesh by Gmsh opens with its supports and loads, and they reach the same faces on the new mesh", async () => {
  const study = await bracketStudyByGmsh(opened, "medium");
  const file = JSON.parse(JSON.stringify(buildLocalProjectFile({ ...project, studies: [study] }, displayModel))) as unknown;
  const saved = openLocalProjectPayload(file).project.studies[0]!;
  // No mesh is read from a file.
  expect(saved.meshSettings).toEqual({ preset: "medium", status: "not_started" });
  expect([saved.constraints, saved.loads, saved.namedSelections]).toEqual([opened.constraints, opened.loads, opened.namedSelections]);

  const areas = (of: Study) => {
    const { model } = (of.meshSettings.summary!.artifacts as { actualCoreModel: { model: { nodes: { coordinates: number[] }; surfaceFacets: Array<{ nodes: number[]; sourceFaceId?: string }> } } }).actualCoreModel;
    const at = (node: number) => [0, 1, 2].map((axis) => 1000 * model.nodes.coordinates[3 * node + axis]!) as Point;
    const total: Record<string, number> = {};
    for (const { nodes, sourceFaceId } of model.surfaceFacets) {
      const [a, b, c] = nodes.slice(0, 3).map(at) as [Point, Point, Point];
      const [u, v] = [b, c].map((p) => p.map((value, axis) => value - a[axis]!)) as [Point, Point];
      total[sourceFaceId!] = (total[sourceFaceId!] ?? 0) + Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    }
    return total;
  };
  const again = await meshed("medium", 2, saved);
  expect(asked).toEqual(["openfea"]);
  const [before, after] = [areas(study), areas(again.study)];
  for (const face of ["face-base-left", "face-load-top"]) {
    expect(before[face], face).toBeGreaterThan(100);
    expect(Math.abs(after[face]! / before[face]! - 1), face).toBeLessThan(0.01);
  }
});
