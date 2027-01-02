// The bracket sample through the app's own path: our mesher meshes it at every
// size that can be asked for. Only the message plumbing of the mesh worker is
// replaced.
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import { geometrySourceForStudy } from "@openfea/core-adapter";
import type { DisplayModel, MeshQuality, Project, Study } from "@openfea/schema";
import { BRACKET_CORE_CLOUD_GEOMETRY, BRACKET_GEOMETRY_MIGRATION_NOTE } from "../bracketGeometryMigration";
import { BRACKET_FACE_IDS, BRACKET_STEP } from "../bracketSolid";
import { createLocalSampleProject, openLocalProjectPayload } from "../localProjectFactory";
import { meshPlanForStudy } from "../meshPlan";
import { buildLocalProjectFile } from "../projectFile";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { stepFaceRegistryFromBase64 } from "../stepFaces";
import { bracketStudyByGmsh } from "../testing/bracketByGmsh";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { meshByGmsh } from "../testing/meshByGmsh";
import { runMeshOperation } from "../workers/meshOperations";
import { unpackCoreVolumeMeshArtifact, type MeshWorkerPayloads } from "../workers/meshProtocol";
import { generateMesh } from "./api";
import { generateWasmMeshForStudy } from "./wasmMeshing";

type Point = [number, number, number];
type Payload = MeshWorkerPayloads["meshStepFile"];
const { asked, program } = vi.hoisted(() => ({ asked: [] as Payload[], program: { isThere: true } }));

vi.stubGlobal("Worker", class {});
vi.mock("../workers/stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtimportjs } = await import("occt-import-js");
    return readStepFileForDisplay(await occtimportjs(), content);
  }
}));
vi.mock("../workers/meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: Payload) => {
    asked.push(payload);
    return runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, () =>
      program.isThere ? loadCadReaderFromDisk() : Promise.reject(new Error("A part of OpenFEA could not be loaded (HTTP 404). Reload the page and try again.")));
  },
  cancelMeshWork: () => {}
}));

const { project, displayModel } = await createLocalSampleProject("bracket", "static_stress");
const [opened] = project.studies as [Study];

beforeEach(() => {
  asked.length = 0;
  program.isThere = true;
});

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

type Model = { nodes: { coordinates: ArrayLike<number> }; surfaceFacets: Array<{ nodes: number[]; sourceFaceId?: string }> };
const modelOf = (study: Study) => (study.meshSettings.summary!.artifacts as { actualCoreModel: { model: Model } }).actualCoreModel.model;

/** Area in mm² and centre in mm of each named face, from the triangles of the mesh. */
function facesOf(model: Model): Record<string, { area: number; centre: Point }> {
  const at = (node: number) => [0, 1, 2].map((axis) => 1000 * model.nodes.coordinates[3 * node + axis]!) as Point;
  const faces: Record<string, { area: number; centre: Point }> = {};
  for (const { nodes, sourceFaceId } of model.surfaceFacets) {
    const [a, b, c] = nodes.slice(0, 3).map(at) as [Point, Point, Point];
    const [u, v] = [b, c].map((p) => p.map((value, axis) => value - a[axis]!)) as [Point, Point];
    const area = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    const face = faces[sourceFaceId!] ??= { area: 0, centre: [0, 0, 0] };
    const total = face.area + area;
    face.centre = face.centre.map((value, axis) => (value * face.area + (a[axis]! + b[axis]! + c[axis]!) / 3 * area) / total) as Point;
    face.area = total;
  }
  return faces;
}

test.each([1, 2].flatMap((order) => ["coarse", "medium", "fine", "ultra", 15, 12, 10, 8, 6, 5, 4, 3].map((size) => [size as MeshQuality | number, order] as const)))("%s with elements of order %i is meshed by our mesher, near the estimate", { timeout: 30_000 }, async (size, order) => {
  const { plan, summary } = await meshed(size, order);
  expect(asked).toHaveLength(1);
  expect(summary.mesher).toEqual({ name: "openfea" });
  expect(summary.density).toMatchObject({ elementOrder: order, actualMeshSizeMm: plan.sizeMm });
  if (typeof size === "number") expect(plan.sizeMm).toBe(size);
  // The estimate is fitted to sizes that fit in the walls; those are 10 mm.
  if (size !== 15) expect(Math.abs(plan.nodes / summary.nodes - 1)).toBeLessThan(0.25);
});

test("a size that needs more nodes than can be solved gets coarser, and that is said", { timeout: 60_000 }, async () => {
  const { plan, summary } = await meshed(0.9);
  expect(asked).toHaveLength(1);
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

  const again = await meshed("medium", 2, saved);
  expect(asked).toHaveLength(1);
  const [before, after] = [facesOf(modelOf(study)), facesOf(modelOf(again.study))];
  for (const face of ["face-base-left", "face-load-top"]) {
    expect(before[face]!.area, face).toBeGreaterThan(100);
    expect(Math.abs(after[face]!.area / before[face]!.area - 1), face).toBeLessThan(0.01);
  }
});

test("has its faces where Gmsh has them", async () => {
  const registry = await stepFaceRegistryFromBase64(btoa(BRACKET_STEP));
  const reference = unpackCoreVolumeMeshArtifact((await meshByGmsh({ stepContent: new TextEncoder().encode(BRACKET_STEP).buffer, elementOrder: 2 }, opened, registry)).packed);
  const nameOf = new Map(registry.faces.map(({ faceId }, at) => [faceId, BRACKET_FACE_IDS[at]!]));
  const byGmsh = facesOf({ nodes: reference.nodes, surfaceFacets: reference.surfaceFacets.map(({ nodes, sourceFaceId }) => ({ nodes, sourceFaceId: nameOf.get(sourceFaceId!) })) });
  const byOurs = facesOf(modelOf((await meshed("medium")).study));
  expect(Object.keys(byGmsh).sort()).toEqual(displayModel.faces.map(({ id }) => id).sort());
  for (const [face, { area, centre }] of Object.entries(byOurs)) {
    expect(Math.abs(byGmsh[face]!.area / area - 1), face).toBeLessThan(0.02);
    centre.forEach((value, axis) => expect(Math.abs(byGmsh[face]!.centre[axis]! - value), `${face} along ${"xyz"[axis]}`).toBeLessThan(0.2));
  }
});

test("says so when the mesher could not be loaded, and the next mesh asks for it again", async () => {
  program.isThere = false;
  const shown = () => generateMesh(opened.id, "medium", opened, displayModel);
  await expect(shown()).rejects.toThrow("A part of OpenFEA could not be loaded (HTTP 404). Reload the page and try again.");
  program.isThere = true;
  expect((await shown()).study.meshSettings.summary!.mesher).toEqual({ name: "openfea" });
});

describe("a bracket of other dimensions", () => {
  const { descriptor } = BRACKET_CORE_CLOUD_GEOMETRY;
  /** A file that does not say that it is the sample, so nothing corrects its shape. */
  const withGeometry = (coreCloudGeometry: object | undefined, dimensions?: DisplayModel["dimensions"]) => ({ ...displayModel, coreCloudGeometry, ...(dimensions ? { dimensions } : {}) }) as DisplayModel;
  const withShape = (change: object, units = "mm") => withGeometry({ ...BRACKET_CORE_CLOUD_GEOMETRY, units, descriptor: { ...descriptor, ...change } });
  const otherHole = (change: object) => ({ holes: [{ ...descriptor.holes[0], ...change }, ...descriptor.holes.slice(1)] });
  const refusal = { name: "StepGeometryError", message: "This bracket has other dimensions than the sample that comes with the app, so it cannot be meshed here. Upload the part as a STEP file." };

  test.each<[string, DisplayModel]>([
    ["a longer base", withShape({ base: { ...descriptor.base, length: 140 } })],
    ["a thicker upright", withShape({ upright: { ...descriptor.upright, width: 20 } })],
    ["another gusset", withShape({ gusset: { ...descriptor.gusset, thickness: 34 } })],
    ["another rib", withShape({ rib: { ...descriptor.rib, height: 58 } })],
    ["a wider hole", withShape(otherHole({ diameter: 14 }))],
    ["a hole elsewhere", withShape(otherHole({ center: [60, 17, 5] }))],
    ["a hole less", withShape({ holes: descriptor.holes.slice(1) })],
    ["no base", withShape({ base: undefined })],
    ["a length in the words of older files", withShape({ baseLength: 140 })],
    ["metres", withShape({}, "m")],
    ["nothing but a size that is not the sample's", withGeometry(undefined, { x: 140, y: 88, z: 34, units: "mm" })]
  ])("with %s is refused, and the panel plans nothing", async (_, other) => {
    expect(geometrySourceForStudy(opened, other)).toMatchObject({ kind: "sample_procedural", sampleId: "bracket" });
    expect(meshPlanForStudy(opened, other, null)).toBeNull();
    // Nor is an estimate shown in place of the mesh.
    await expect(generateMesh(opened.id, "medium", opened, other, undefined, undefined, { allowEstimateFallback: true })).rejects.toMatchObject(refusal);
    expect(asked).toEqual([]);
  });

  test.each<[string, DisplayModel]>([
    ["as it is", displayModel],
    ["with another element size", withShape({ meshSize: 9 })],
    ["with other names", withShape({ ...otherHole({ id: "first" }), surfaces: undefined, supportFaceId: undefined })],
    ["of the first projects, with a size only", withGeometry(undefined, { x: 120, y: 88, z: 34, units: "mm" })]
  ])("is none when it is the sample %s", async (_, same) => {
    expect(meshPlanForStudy(opened, same, null)).toMatchObject({ sizeMm: 6.87 });
    expect((await generateMesh(opened.id, "coarse", opened, same)).study.meshSettings.summary).toMatchObject({ mesher: { name: "openfea" } });
  });

  // The shapes the sample has had: none was stored before May 2026, and then a wedge until July 2026.
  const wedge = {
    ...descriptor,
    gusset: { length: 72, height: 58, thickness: 34 }, rib: { length: 72, height: 58, thickness: 34 },
    holes: [{ ...descriptor.holes[0], center: [32, 17, 5] }, { ...descriptor.holes[1], center: [88, 17, 5] }, descriptor.holes[2]]
  };
  test.each<[string, object | undefined]>([
    ["no stored shape", undefined],
    ["the wedge", { ...BRACKET_CORE_CLOUD_GEOMETRY, descriptor: wedge }],
    ["a changed length", { ...BRACKET_CORE_CLOUD_GEOMETRY, descriptor: { ...descriptor, base: { ...descriptor.base, length: 140 } } }]
  ])("becomes the sample when its project says so and has %s, which is said", async (_, coreCloudGeometry) => {
    const old = { ...project, geometryFiles: project.geometryFiles.map((file) => ({ ...file, metadata: { ...file.metadata, coreCloudGeometry } })) } as Project;
    const file = JSON.parse(JSON.stringify(buildLocalProjectFile(old, withGeometry(coreCloudGeometry)))) as unknown;
    const { project: corrected, displayModel: shown, message } = openLocalProjectPayload(file);
    expect(message).toContain(BRACKET_GEOMETRY_MIGRATION_NOTE);
    const [study] = corrected.studies as [Study];
    expect(meshPlanForStudy(study, shown, null)).toMatchObject({ sizeMm: 6.87 });
    expect((await generateMesh(study.id, "coarse", study, shown)).study.meshSettings.summary).toMatchObject({ mesher: { name: "openfea" } });
  });
});
