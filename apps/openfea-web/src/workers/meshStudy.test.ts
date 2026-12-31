// The app's own mesh-then-solve path on real STEP parts: face registry ->
// generateWasmMeshForStudy -> stored mesh -> adapter solve. Only the worker
// message plumbing is replaced; every request runs in this process.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import { generateBoxWithBoreStep } from "@openfea/mesh-intake";
import { generateDiagonalWedgesStep, generateSmallBossStep, generateStripOnPlateStep } from "../../../../libs/openfea-mesh-intake/src/stepFixtures";
import { buildOpenFeaCoreModelForStudy, hasActualCoreVolumeMesh } from "@openfea/core-adapter";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import { isStructuralResultSummary, StudySchema, type DisplayModel, type Load, type Study } from "@openfea/schema";
import { generateWasmMeshForStudy } from "../lib/wasmMeshing";
import { deriveStudyForType } from "../state/studyCommands";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { stepBodyShapeForMesh, stepFaceRegistryFromBase64, type StepFaceRecord, type StepFaceRegistry } from "../stepFaces";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { runMeshOperation } from "./meshOperations";
import type { MeshWorkerPayloads } from "./meshProtocol";
import { geometrySourceForStudy } from "@openfea/core-adapter";

/** Whether our own mesher is there. Without it every mesh comes from Gmsh. */
const own = vi.hoisted(() => ({ isThere: true }));
vi.stubGlobal("Worker", class {});
vi.mock("./meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: MeshWorkerPayloads["meshStepFile"]) => runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, own.isThere ? loadCadReaderFromDisk : undefined),
  cancelMeshWork: () => {}
}));
vi.mock("./stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtimportjs } = await import("occt-import-js");
    return readStepFileForDisplay(await occtimportjs(), content);
  }
}));

type Vec3 = [number, number, number];
type Part = { registry: StepFaceRegistry; displayModel: DisplayModel };

describe("a load on a face the mesh splits", { timeout: 240_000 }, () => {
  let part: Part;
  beforeAll(async () => { part = await stepPart(await generateStripOnPlateStep()); }, 240_000);

  it("carries the whole pressure of the plate's top face, on both sides of the strip", async () => {
    const top = faceAt(part, [0, 0, 1], [undefined, undefined, 10]);
    const pressure = { id: "p", type: "pressure", selectionRef: top.faceId, parameters: { value: 0.5, units: "MPa", direction: inward(top), directionMode: "Opposite normal" }, status: "complete" };
    const meshed = await mesh(part, study(part, faceAt(part, [0, 0, -1], [undefined, undefined, 0]), [pressure]), 10);
    expect(meshed.meshSettings).toMatchObject({ preset: "medium", targetSizeMm: 10, summary: { density: { requestedMeshSizeMm: 10, sizeBasis: "requested", elementOrder: 2 } } });
    // 0.5 MPa on two exposed 45 x 40 mm halves.
    expect(solve(part, meshed).reactionForce).toBeCloseTo(0.5 * 2 * 45 * 40, 3);
  });

  it("refuses a load on the face the strip covers, at meshing and when it is added later", async () => {
    const bottom = faceAt(part, [0, 0, -1], [undefined, undefined, 0]);
    const covered = faceAt(part, [0, 0, -1], [undefined, undefined, 10]);
    const label = part.displayModel.faces.find((face) => face.id === covered.faceId)!.label;
    const message = `Load Push: the mesh has no surface for "${label}"`;
    await expect(mesh(part, study(part, bottom, [force(covered, 100, "Push")]), 10)).rejects.toThrow(message);

    const top = faceAt(part, [0, 0, 1], [undefined, undefined, 10]);
    const meshed = await mesh(part, study(part, bottom, [force(top, 100)]), 10);
    const outcome = trySolveOpenFeaCoreStudy({ study: { ...meshed, loads: [force(covered, 100, "Push")] }, runId: "run", displayModel: part.displayModel });
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? "" : outcome.reason).toContain(message);
  });
});

describe("a load added after meshing", { timeout: 240_000 }, () => {
  afterEach(() => { own.isThere = true; });

  it.each([
    // Gmsh covers the side of the boss with a few triangles, and ours makes smaller ones there.
    ["Gmsh", 4],
    ["our own mesher", 40]
  ])("lands on the small face it names on a mesh by %s, even when two triangles cover it", async (mesher, mostTriangles) => {
    own.isThere = mesher !== "Gmsh";
    const part = await stepPart(await generateSmallBossStep());
    const bottom = faceAt(part, [0, 0, -1], [undefined, undefined, 0]);
    const meshed = await mesh(part, study(part, bottom, [force(faceAt(part, [1, 0, 0], [100, undefined, undefined]), 100)]), 12);
    const bossSide = faceAt(part, [1, 0, 0], [54, undefined, undefined]);
    expect(bossSide.area).toBeCloseTo(16, 6);
    const later = { ...meshed, loads: [force(bossSide, 100)] };

    const { model } = buildOpenFeaCoreModelForStudy(later, part.displayModel);
    const [load] = model.loads;
    if (load?.type !== "surfaceForce") throw new Error("Expected a surface force.");
    const facets = new Set(model.surfaceSets!.find((set) => set.name === load.surfaceSet)!.facets);
    const loaded = model.surfaceFacets!.filter((facet) => facets.has(facet.id));
    expect(later.meshSettings.summary!.source).toBe(own.isThere ? "wasm_openfea" : "wasm_gmsh");
    expect(loaded.length).toBeLessThanOrEqual(mostTriangles);
    expect(loaded.reduce((total, facet) => total + facet.area! * 1e6, 0)).toBeCloseTo(16, 6);
    for (const facet of loaded) expect(facet.center![0]).toBeCloseTo(0.054, 9);
  });
});

describe("a modal study made from a static one that carries a body", { timeout: 240_000 }, () => {
  it("is not solved on the mesh without that body, but on one with it", async () => {
    const part = await stepPart(await generateStripOnPlateStep());
    const strip = faceAt(part, [0, 0, 1], [undefined, undefined, 20]);
    const payload = { id: "payload", type: "gravity", selectionRef: strip.faceId, parameters: { value: 5, units: "kg", direction: [0, 0, -1], payloadObject: { id: `step-object-${strip.meshIndex + 1}`, label: "Strip", center: [50, 20, 15] } }, status: "complete" };
    const source = await mesh(part, study(part, faceAt(part, [-1, 0, 0], [0, undefined, undefined]), [payload]), 10);
    expect(heightMm(source)).toBeCloseTo(10, 6);

    const modal = deriveStudyForType(source, "modal_analysis", { id: "study-2", name: "Modal" });
    // A run builds a mesh only for a study that has none.
    expect(hasActualCoreVolumeMesh(modal, part.displayModel)).toBe(false);
    expect(heightMm(await mesh(part, modal, 10))).toBeCloseTo(20, 6);

    // The same loads and supports leave the same body out, so this one starts with a mesh.
    expect(deriveStudyForType(source, "dynamic_structural", { id: "study-3", name: "Dynamic" }).meshSettings).toBe(source.meshSettings);
  });

  function heightMm(meshed: Study): number {
    const { model } = (meshed.meshSettings.summary!.artifacts as { actualCoreModel: { model: { nodes: { coordinates: number[] } } } }).actualCoreModel;
    return 1000 * Math.max(...model.nodes.coordinates.filter((_value, index) => index % 3 === 2));
  }
});

describe("materials of bodies with the same bounding box", { timeout: 240_000 }, () => {
  it("follow each body into the mesh", async () => {
    const part = await stepPart(await generateDiagonalWedgesStep());
    const materials = part.registry.meshes.map((_mesh, index) => {
      const [x, y] = stepBodyShapeForMesh(part.registry, index)!.centroid!;
      return { bodyId: `step-object-${index + 1}`, materialId: x > y ? "mat-steel" : "mat-aluminum-6061" };
    });
    expect(new Set(materials.map((entry) => entry.materialId)).size).toBe(2);
    const unmeshed = {
      ...study(part, faceAt(part, [-1, 0, 0], [0, undefined, undefined]), [force(faceAt(part, [1, 0, 0], [40, undefined, undefined]), 100)]),
      materialAssignments: materials.map((entry) => ({ id: entry.bodyId, ...entry, selectionRef: "body", parameters: {}, status: "complete" as const }))
    };
    const { model } = buildOpenFeaCoreModelForStudy(await mesh(part, unmeshed, 10), part.displayModel);
    expect(model.elementBlocks).toHaveLength(2);
    for (const block of model.elementBlocks) {
      const corners = block.type === "Tet10" ? 10 : 4;
      for (let element = 0; element < block.connectivity.length; element += corners) {
        const [x, y] = [0, 1].map((axis) => block.connectivity.slice(element, element + 4).reduce((total, node) => total + model.nodes.coordinates[node * 3 + axis]!, 0));
        expect(block.material).toBe(x! > y! ? "mat-steel" : "mat-aluminum-6061");
      }
    }
  });
});

describe("pressure and remote forces on a bored block", { timeout: 240_000 }, () => {
  let part: Part;
  let bottom: StepFaceRecord;
  let bore: StepFaceRecord;
  beforeAll(async () => {
    part = await stepPart(await generateBoxWithBoreStep({ x: 60, y: 40, z: 20, boreDiameter: 12 }));
    bottom = faceAt(part, [0, 0, -1], [undefined, undefined, 0]);
    bore = part.registry.faces.find((face) => face.cylinder?.interior)!;
  }, 240_000);

  it("presses a full bore outward although its average normal is zero", async () => {
    expect(bore.avgNormal.map((value) => Math.abs(value) < 1e-6)).toEqual([true, true, true]);
    const pressure = { id: "p", type: "pressure", selectionRef: bore.faceId, parameters: { value: 10, units: "MPa", direction: [0, 0, 0], directionMode: "Opposite normal" }, status: "complete" };
    const meshed = await mesh(part, study(part, bottom, [pressure]), 6);
    const { model, diagnosticsByLoadId } = buildOpenFeaCoreModelForStudy(meshed, part.displayModel);
    // No direction: the solver presses on every facet along its own normal.
    expect(model.loads).toEqual([{ name: "pressure0", type: "pressure", surfaceSet: expect.any(String), pressure: 10e6 }]);
    expect(diagnosticsByLoadId.size).toBe(0);
    const summary = solve(part, meshed);
    expect(summary.maxStress).toBeGreaterThan(1);
    // The pressure on a closed bore balances itself.
    expect(summary.reactionForce).toBeLessThan(0.01 * 10 * Math.PI * 12 * 20);
  });

  it("keeps an axis-directed pressure on the bore as a traction and says so", async () => {
    const pressure = { id: "p", type: "pressure", selectionRef: bore.faceId, parameters: { value: 1, units: "MPa", direction: [1, 0, 0], directionMode: "+X" }, status: "complete" };
    const meshed = await mesh(part, study(part, bottom, [pressure]), 6);
    const { model, diagnosticsByLoadId } = buildOpenFeaCoreModelForStudy(meshed, part.displayModel);
    expect(model.loads).toMatchObject([{ type: "surfaceTraction", traction: [1e6, 0, 0] }]);
    expect(diagnosticsByLoadId.get("p")).toEqual([expect.objectContaining({ message: expect.stringContaining("applied as a traction") })]);
  });

  it("applies a remote force at its point on the part, not at the viewer's coordinates", async () => {
    const pointMm: Vec3 = [90, 25, 40];
    const top = faceAt(part, [0, 0, 1], [undefined, undefined, 20]);
    const remote = {
      id: "r", type: "remote_force", selectionRef: top.faceId, status: "complete",
      parameters: { value: 50, units: "N", direction: [0, 0, -1], remotePoint: inViewer(part, pointMm) }
    };
    const meshed = await mesh(part, study(part, bottom, [remote]), 8);
    const [load] = buildOpenFeaCoreModelForStudy(meshed, part.displayModel).model.loads;
    if (load?.type !== "remoteForce") throw new Error("Expected a remote force.");
    load.remotePoint.forEach((value, axis) => expect(value * 1000).toBeCloseTo(pointMm[axis]!, 6));
  });

  it("resolves a pick made before the faces were read, and returns it resolved", async () => {
    const top = part.displayModel.faces.find((face) => face.id === faceAt(part, [0, 0, 1], [undefined, undefined, 20]).faceId)!;
    const placeholder = { ...top, id: "face-upload-picked-1", label: "Picked face", center: inViewer(part, [10, 10, 20]) };
    const picked = { ...part, displayModel: { ...part.displayModel, faces: [...part.displayModel.faces, placeholder] } };
    const pending = study(part, bottom, [{ ...force(bottom, 100), selectionRef: "picked" }]);
    pending.namedSelections.push({
      id: "picked", name: "Picked face", entityType: "face", fingerprint: "face-upload-picked-1",
      geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: "face-upload-picked-1", label: "Picked face" }]
    });
    const meshed = await mesh(picked, pending, 8);
    const selection = meshed.namedSelections.find((candidate) => candidate.id === "picked")!;
    expect(selection.geometryRefs[0]!.entityId).toBe(top.id);
    expect(selection.fingerprint).toContain(top.id);
    expect(solve(picked, meshed).reactionForce).toBeCloseTo(100, 3);
  });
});

async function stepPart(step: string): Promise<Part> {
  const contentBase64 = Buffer.from(step, "utf8").toString("base64");
  const registry = await stepFaceRegistryFromBase64(contentBase64);
  const size = registry.bounds.max.map((value, axis) => value - registry.bounds.min[axis]!);
  return {
    registry,
    displayModel: {
      id: "display-uploaded",
      name: "part.step",
      bodyCount: registry.meshes.length,
      dimensions: { x: size[0]!, y: size[1]!, z: size[2]!, units: "mm" },
      faces: registry.displayFaces,
      nativeCad: { format: "step", filename: "part.step", contentBase64 }
    }
  };
}

/** The face with this outward normal and these known centroid coordinates (mm). */
function faceAt({ registry }: Part, normal: Vec3, centroid: Array<number | undefined>): StepFaceRecord {
  const found = registry.faces.filter((face) =>
    face.avgNormal.reduce((total, value, axis) => total + value * normal[axis]!, 0) > 0.999
    && centroid.every((value, axis) => value === undefined || Math.abs(face.centroid[axis]! - value) < 0.01));
  if (found.length !== 1) throw new Error(`Expected one face, found ${found.length}.`);
  return found[0]!;
}

function inViewer({ registry: { normalization } }: Part, pointMm: Vec3): Vec3 {
  return pointMm.map((value, axis) => value * normalization.scale + normalization.offset[axis]!) as Vec3;
}

const inward = (face: StepFaceRecord): Vec3 => face.avgNormal.map((value) => -value) as Vec3;

function force(face: StepFaceRecord, value: number, label?: string): Load {
  return { id: "force", type: "force", selectionRef: face.faceId, parameters: { value, units: "N", direction: [0, 0, -1], ...(label ? { label } : {}) }, status: "complete" };
}

/** One selection per face, named by its id, with the bottom held. */
function study({ displayModel }: Part, held: StepFaceRecord, loads: unknown[]): Study {
  return StudySchema.parse({
    id: "study-1",
    projectId: "project-1",
    name: "Static",
    type: "static_stress",
    geometryScope: [],
    materialAssignments: [{ id: "steel", materialId: "mat-steel", selectionRef: "body", parameters: {}, status: "complete" }],
    namedSelections: displayModel.faces.map((face) => ({
      id: face.id, name: face.label, entityType: "face", fingerprint: face.id,
      geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: face.id, label: face.label }]
    })),
    contacts: [],
    constraints: [{ id: "fixed", type: "fixed", selectionRef: held.faceId, parameters: {}, status: "complete" }],
    loads,
    meshSettings: { preset: "medium", status: "not_started" },
    solverSettings: {}
  });
}

async function mesh({ displayModel }: Part, unmeshed: Study, meshSizeMm: number): Promise<Study> {
  const sized: Study = { ...unmeshed, meshSettings: { ...unmeshed.meshSettings, targetSizeMm: meshSizeMm } };
  const result = await generateWasmMeshForStudy({ study: sized, displayModel, geometry: geometrySourceForStudy(sized, displayModel) });
  if (!result) throw new Error("The part was not meshed.");
  return result.study;
}

function solve({ displayModel }: Part, meshed: Study) {
  const outcome = trySolveOpenFeaCoreStudy({ study: meshed, runId: "run", displayModel });
  if (!outcome.ok) throw new Error(outcome.reason);
  if (!isStructuralResultSummary(outcome.result.summary)) throw new Error("Expected structural results.");
  return outcome.result.summary;
}
