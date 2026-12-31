// The faces of supports and loads on a mesh by our own mesher. A project keeps
// them by number, counted by OpenCASCADE, and the mesher counts them as Remus does.
import { describe, expect, it, vi } from "vitest";
import { TET10_EDGE_VERTEX_PAIRS } from "@openfea/core";
import * as intake from "@openfea/mesh-intake";
import type { CoreVolumeMeshArtifact, StepAttributionTessellation } from "@openfea/mesh-intake";
import { stepCurvedFaces, stepPartMeasure } from "../meshLocalSizing";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { stepAttributionForRegistry, stepFaceRegistryFromBase64, type StepFaceRegistry } from "../stepFaces";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { stepParts } from "../testing/stepParts";
import type { MeshWorkerPayloads } from "./meshProtocol";
import { meshWithOwnMesher } from "./ownMesher";

vi.stubGlobal("Worker", class {});
vi.mock("./stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtimportjs } = await import("occt-import-js");
    return readStepFileForDisplay(await occtimportjs(), content);
  }
}));

type Vec3 = [number, number, number];

const registryOf = (step: string) => stepFaceRegistryFromBase64(Buffer.from(step, "utf8").toString("base64"));

async function mesh(step: string, attribution: StepAttributionTessellation, options: Partial<MeshWorkerPayloads["meshStepFile"]> & { sizeMm: number }, library: typeof intake = intake) {
  const { sizeMm, ...payload } = options;
  const bytes = new TextEncoder().encode(step);
  return meshWithOwnMesher(library, await loadCadReaderFromDisk(), {
    stepContent: bytes.buffer as ArrayBuffer,
    elementOrder: 2,
    meshSizeMm: sizeMm,
    attribution,
    ownMesher: { sizeMm, minSizeMm: sizeMm / 5, maxNodes: 100_000 },
    ...payload
  }, () => {});
}

/** Area (mm²) and centre (mm) of the facets that carry each face id. */
function facesOf({ surfaceFacets }: CoreVolumeMeshArtifact): Map<string, { area: number; centroid: Vec3 }> {
  const faces = new Map<string, { area: number; centroid: Vec3 }>();
  for (const { sourceFaceId, area, center } of surfaceFacets) {
    const face = faces.get(sourceFaceId!) ?? { area: 0, centroid: [0, 0, 0] };
    face.area += area! * 1e6;
    for (let axis = 0; axis < 3; axis += 1) face.centroid[axis]! += center![axis]! * 1e3 * area! * 1e6;
    faces.set(sourceFaceId!, face);
  }
  for (const face of faces.values()) face.centroid = face.centroid.map((value) => value / face.area) as Vec3;
  return faces;
}

/** Each face id of the mesh is on the face that has it in the project. The facets are flat, so round faces differ a little. */
function expectFacesInPlace(artifact: CoreVolumeMeshArtifact, registry: StepFaceRegistry, sizeMm: number) {
  const found = facesOf(artifact);
  expect([...found.keys()].sort()).toEqual(registry.faces.map(({ faceId }) => faceId).sort());
  for (const face of registry.faces) {
    const { area, centroid } = found.get(face.faceId)!;
    const isPlane = face.surfaceType === "planar";
    expect(Math.abs(area / face.area - 1), `area of ${face.faceId}`).toBeLessThan(isPlane ? 0.06 : 0.25);
    expect(Math.hypot(...centroid.map((value, axis) => value - face.centroid[axis]!)), `centre of ${face.faceId}`).toBeLessThan(0.35 * sizeMm);
  }
}

/** The same part with its faces counted in another order: face `at` gets the place `order[at]`. */
function countedInOrder(part: StepAttributionTessellation, order: readonly number[]): StepAttributionTessellation {
  const triangles = [...part.triangleFaceIndex].map((face, triangle) => ({ triangle, face: order[face]! })).sort((left, right) => left.face - right.face || left.triangle - right.triangle);
  return {
    ...part,
    indices: Uint32Array.from(triangles.flatMap(({ triangle }) => [...part.indices.subarray(3 * triangle, 3 * triangle + 3)])),
    triangleFaceIndex: Uint32Array.from(triangles.map(({ face }) => face)),
    faceIds: part.faceIds.map((_, place) => part.faceIds[order.indexOf(place)]!)
  };
}

const partNamed = (name: string) => stepParts.find(([candidate]) => candidate === name)![1]();

describe("faces of a mesh by our own mesher", { timeout: 240_000 }, () => {
  it.each(stepParts)("are those of the project on %s", async (name, content) => {
    const step = await content();
    const registry = await registryOf(step);
    const part = stepPartMeasure(registry);
    const { size, curvatureSegments } = intake.meshSizingForPart({ part, solver: "multigrid", preset: "coarse", curvedFaces: stepCurvedFaces(registry) });
    const attribution = stepAttributionForRegistry(registry);
    // Its worst element is refused, but its faces count too.
    const isFlat = name === "SlottedBlock";
    const making = mesh(step, attribution, { sizeMm: size, curvatureSegments }, isFlat ? { ...intake, enforceWasmMeshQualityGate: () => ({}) as never } : intake);
    if (registry.meshes.length > 1) {
      await expect(making).rejects.toMatchObject({ name: "CadRefusal" });
      return;
    }
    const { artifact } = await making;
    expect(artifact.metadata.diagnostics).toContain("openfea mesher meshStepFile (faces by number)");
    expectFacesInPlace(artifact, registry, size);
    // The vote by place, which Gmsh's meshes go by, gives every face the same id.
    const byNumber = artifact.surfaceFacets.map(({ sourceFaceId }) => sourceFaceId);
    const { sets } = intake.attributeFacetsToStepFaces(artifact, attribution);
    expect(sets.every(({ faceId }) => faceId !== null)).toBe(true);
    expect(artifact.surfaceFacets.map(({ sourceFaceId }) => sourceFaceId)).toEqual(byNumber);
  });

  it("are not used when an element is almost flat, as in a slot 0.01 mm wide", async () => {
    const step = await partNamed("SlottedBlock");
    await expect(mesh(step, stepAttributionForRegistry(await registryOf(step)), { sizeMm: 6 })).rejects.toMatchObject({ name: "MeshQualityError" });
  });

  it.each([["box-with-bore.step", 5], ["multi-hole-plate.step", 5], ["filleted-block.step", 2.5]] as const)("are found by their place when %s counts them in another order", async (name, sizeMm) => {
    const step = await partNamed(name);
    const registry = await registryOf(step);
    const attribution = stepAttributionForRegistry(registry);
    const reversed = attribution.faceIds.map((_, face) => attribution.faceIds.length - 1 - face);
    const { artifact } = await mesh(step, countedInOrder(attribution, reversed), { sizeMm });
    expect(artifact.metadata.diagnostics).toContain("openfea mesher meshStepFile (faces by place)");
    expectFacesInPlace(artifact, registry, sizeMm);
  });

  it("are not guessed when a face of the project is not on the part", async () => {
    const bore = (boreDiameter: number) => intake.generateBoxWithBoreStep({ x: 60, y: 40, z: 20, boreDiameter });
    const other = stepAttributionForRegistry(await registryOf(await bore(13)));
    await expect(mesh(await bore(12), other, { sizeMm: 5 })).rejects.toMatchObject({ name: "CadRefusal", code: "unsupported", message: expect.stringMatching(/^its faces could not be told apart/) });
  });

  it("are not guessed when the project counts two faces as one", async () => {
    const step = await partNamed("box-with-bore.step");
    const attribution = stepAttributionForRegistry(await registryOf(step));
    const joined = { ...attribution, faceIds: attribution.faceIds.slice(0, -1), triangleFaceIndex: attribution.triangleFaceIndex.map((face) => Math.min(face, attribution.faceIds.length - 2)) };
    await expect(mesh(step, joined, { sizeMm: 5 })).rejects.toMatchObject({ name: "CadRefusal", code: "unsupported" });
  });
});

describe("elements of a mesh by our own mesher", { timeout: 240_000 }, () => {
  it("are linear or quadratic, on the same corners", async () => {
    const step = await partNamed("box-with-bore.step");
    const attribution = stepAttributionForRegistry(await registryOf(step));
    const [linear, quadratic] = [await mesh(step, attribution, { sizeMm: 6, elementOrder: 1 }), await mesh(step, attribution, { sizeMm: 6 })];
    expect(new Set(linear.artifact.elements.map(({ type, connectivity }) => `${type} ${connectivity.length}`))).toEqual(new Set(["Tet4 4"]));
    expect(new Set(quadratic.artifact.elements.map(({ type, connectivity }) => `${type} ${connectivity.length}`))).toEqual(new Set(["Tet10 10"]));
    expect(linear.artifact.elements).toHaveLength(quadratic.artifact.elements.length);
    expect(linear.artifact.metadata.nodeCount).toBeLessThan(quadratic.artifact.metadata.nodeCount / 4);
    expect(linear.artifact.metadata.meshQuality.invertedElementCount).toBe(0);
    expect(quadratic.artifact.metadata.meshQuality.invertedElementCount).toBe(0);
  });

  it("have their middle nodes where the solver looks for them", async () => {
    // All faces are flat, so each middle node is halfway between the ends of its edge.
    const step = await partNamed("l-bracket-gusset.step");
    const { artifact } = await mesh(step, stepAttributionForRegistry(await registryOf(step)), { sizeMm: 12 });
    const at = (node: number) => artifact.nodes.coordinates.slice(3 * node, 3 * node + 3);
    let furthest = 0;
    for (const { connectivity } of artifact.elements) {
      TET10_EDGE_VERTEX_PAIRS.forEach(([from, to], edge) => {
        const [start, end, middle] = [at(connectivity[from]!), at(connectivity[to]!), at(connectivity[4 + edge]!)];
        furthest = Math.max(furthest, Math.hypot(...middle.map((value, axis) => value - (start[axis]! + end[axis]!) / 2)));
      });
    }
    expect(furthest).toBeLessThan(1e-9);
  });

  it.each([1, 2] as const)("of order %s stay within the node limit", async (elementOrder) => {
    const step = await partNamed("box-with-bore.step");
    const attribution = stepAttributionForRegistry(await registryOf(step));
    const { artifact, mesh: made } = await mesh(step, attribution, { sizeMm: 1, elementOrder, ownMesher: { sizeMm: 1, minSizeMm: 0.2, maxNodes: 4_000 } });
    expect(artifact.metadata.nodeCount).toBeLessThanOrEqual(4_000);
    expect(made.coarsening ?? made.stretching).not.toBeNull();
  });
});
