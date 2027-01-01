// Whoever changes nothing gets a mesh by our own mesher that is about as exact
// as the one by Gmsh was. Two thin parts, held on their largest face and pushed
// on the face furthest from it, against the value that both meshers settle on.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { geometrySourceForStudy } from "@openfea/core-adapter";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import * as intake from "@openfea/mesh-intake";
import { StudySchema, type DisplayModel, type MeshQuality, type ResultField, type Study } from "@openfea/schema";
import type { SolverSurfaceMesh } from "@openfea/core";
import { generateLongBarStep } from "../../../../libs/openfea-mesh-intake/src/stepFixtures";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { stepFaceRegistryFromBase64 } from "../stepFaces";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { runMeshOperation } from "../workers/meshOperations";
import type { MeshWorkerPayloads } from "../workers/meshProtocol";
import { generateWasmMeshForStudy } from "./wasmMeshing";

const { asked } = vi.hoisted(() => ({ asked: { own: true } }));

vi.stubGlobal("Worker", class {});
vi.mock("../workers/meshWorkerClient", () => ({
  // Without the file of our mesher it refuses, and Gmsh is asked as in the app.
  meshStepFileInWorker: (payload: MeshWorkerPayloads["meshStepFile"]) =>
    runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, asked.own ? loadCadReaderFromDisk : undefined),
  cancelMeshWork: () => {}
}));
vi.mock("../workers/stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtimportjs } = await import("occt-import-js");
    return readStepFileForDisplay(await occtimportjs(), content);
  }
}));

const DIRECTION = [0.48, 0.6, -0.64];

async function partOf(step: string) {
  const contentBase64 = Buffer.from(step, "utf8").toString("base64");
  const registry = await stepFaceRegistryFromBase64(contentBase64);
  const [x, y, z] = registry.bounds.max.map((value, axis) => value - registry.bounds.min[axis]!) as [number, number, number];
  const displayModel = { id: "display-uploaded", name: "part.step", bodyCount: 1, dimensions: { x, y, z, units: "mm" }, faces: registry.displayFaces, nativeCad: { format: "step", filename: "part.step", contentBase64 } } as DisplayModel;
  const held = registry.faces.filter(({ surfaceType }) => surfaceType === "planar").sort((left, right) => right.area - left.area)[0]!;
  const away = ({ centroid }: typeof held) => Math.hypot(...centroid.map((value, axis) => value - held.centroid[axis]!));
  const pushed = registry.faces.filter((face) => face !== held && face.area > 0.001 * held.area).sort((left, right) => away(right) - away(left))[0]!;
  const study = (preset: MeshQuality): Study => StudySchema.parse({
    id: "study-1", projectId: "project-1", name: "Static", type: "static_stress", geometryScope: [], contacts: [], solverSettings: {},
    materialAssignments: [{ id: "steel", materialId: "mat-steel", selectionRef: "body", parameters: {}, status: "complete" }],
    namedSelections: [held, pushed].map(({ faceId }) => ({ id: faceId, name: faceId, entityType: "face", fingerprint: faceId, geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: faceId, label: faceId }] })),
    constraints: [{ id: "fixed", type: "fixed", selectionRef: held.faceId, parameters: {}, status: "complete" }],
    loads: [{ id: "force", type: "force", selectionRef: pushed.faceId, parameters: { value: 100, units: "N", direction: DIRECTION }, status: "complete" }],
    meshSettings: { preset, status: "not_started" }
  });
  return { study, displayModel, pushed };
}

/** How far the loaded face moves along the load, in mm: twice the work of the load over the load. */
async function movedAt({ study, displayModel, pushed }: Awaited<ReturnType<typeof partOf>>, preset: MeshQuality, mesher: "wasm_openfea" | "wasm_gmsh") {
  asked.own = mesher === "wasm_openfea";
  const asking = study(preset);
  const { study: meshed } = (await generateWasmMeshForStudy({ study: asking, displayModel, geometry: geometrySourceForStudy(asking, displayModel) }))!;
  expect(meshed.meshSettings.summary!.source).toBe(mesher);
  const outcome = trySolveOpenFeaCoreStudy({ study: meshed, runId: "run-1", displayModel });
  if (!outcome.ok) throw new Error(outcome.reason);
  const { nodeMap } = outcome.result.surfaceMesh as SolverSurfaceMesh;
  const placeOf = new Map(nodeMap.map((node, place) => [node, place]));
  const { vectors } = (outcome.result.fields as ResultField[]).find(({ type, vectors }) => type === "displacement" && vectors?.length)!;
  const { actualCoreModel } = meshed.meshSettings.summary!.artifacts as { actualCoreModel: { model: { surfaceFacets: { nodes: number[]; area: number; sourceFaceId: string }[] } } };
  let [area, moved] = [0, 0];
  for (const facet of actualCoreModel.model.surfaceFacets.filter(({ sourceFaceId }) => sourceFaceId === pushed.faceId)) {
    area += facet.area;
    // The middle nodes alone carry a quadratic triangle.
    for (const node of facet.nodes.slice(3)) moved += facet.area / 3 * vectors![placeOf.get(node)!]!.reduce((sum, value, axis) => sum + value * DIRECTION[axis]!, 0);
  }
  return moved / area;
}

beforeEach(() => { asked.own = true; });

/** In mm, on meshes of 49,000 to 115,000 nodes. Those by ours and by Gmsh agree within 0.2%. */
const CONVERGED = { bar: 0.0003611, plate: 0.00000834 };

describe("the size asked of our own mesher", { timeout: 180_000 }, () => {
  it.each<[string, () => Promise<string>, keyof typeof CONVERGED, MeshQuality]>([
    ["a bar of 300x3x3 mm", generateLongBarStep, "bar", "coarse"],
    ["a bar of 300x3x3 mm", generateLongBarStep, "bar", "medium"],
    ["a plate of 120x60x6 mm with a hole", () => intake.generateBoxWithBoreStep({ x: 120, y: 60, z: 6, boreDiameter: 20 }), "plate", "coarse"],
    ["a plate of 120x60x6 mm with a hole", () => intake.generateBoxWithBoreStep({ x: 120, y: 60, z: 6, boreDiameter: 20 }), "plate", "medium"]
  ])("makes %s as exact as Gmsh does", async (_, make, name, preset) => {
    const part = await partOf(await make());
    const errorOf = async (mesher: "wasm_openfea" | "wasm_gmsh") => Math.abs(await movedAt(part, preset, mesher) / CONVERGED[name] - 1);
    const [ours, gmsh] = [await errorOf("wasm_openfea"), await errorOf("wasm_gmsh")];
    expect(ours).toBeLessThan(gmsh + 0.02);
  });
});
