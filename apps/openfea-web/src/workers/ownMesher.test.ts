// The faces of supports and loads on a mesh by our own mesher. A project keeps
// them by number, counted by OpenCASCADE, and the mesher counts them as Remus does.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { TET10_EDGE_VERTEX_PAIRS } from "@openfea/core";
import * as intake from "@openfea/mesh-intake";
import { generateBoxWithBoreStep } from "@openfea/mesh-intake/gmsh";
import type { CoreVolumeMeshArtifact, StepAttributionTessellation } from "@openfea/mesh-intake";
import { stepCurvedFaces, stepPartMeasure } from "../meshLocalSizing";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { stepAttributionForRegistry, stepBodyShapeForMesh, stepFaceRegistryFromBase64, type StepFaceRegistry } from "../stepFaces";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { stepParts } from "../testing/stepParts";
import { runMeshOperation } from "./meshOperations";
import type { MeshWorkerPayloads, MeshWorkerResults } from "./meshProtocol";
import { meshWithOwnMesher } from "./ownMesher";

vi.stubGlobal("Worker", class {});
vi.mock("./stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtimportjs } = await import("occt-import-js");
    return readStepFileForDisplay(await occtimportjs(), content);
  }
}));

type Vec3 = [number, number, number];
type Payload = MeshWorkerPayloads["meshStepFile"];

const registryOf = (step: string) => stepFaceRegistryFromBase64(Buffer.from(step, "utf8").toString("base64"));

async function mesh(step: string, attribution: StepAttributionTessellation, options: Omit<Partial<Payload>, "ownMesher"> & { sizeMm: number; ownMesher?: Partial<Payload["ownMesher"]> }, library: typeof intake = intake) {
  const { sizeMm, ...payload } = options;
  const bytes = new TextEncoder().encode(step);
  return meshWithOwnMesher(library, await loadCadReaderFromDisk(), {
    stepContent: bytes.buffer as ArrayBuffer,
    elementOrder: 2,
    attribution,
    ...payload,
    ownMesher: { sizeMm, minSizeMm: sizeMm / 5, maxNodes: 100_000, ...payload.ownMesher }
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
function expectFacesInPlace(artifact: CoreVolumeMeshArtifact, registry: StepFaceRegistry, sizeMm: number, flatWithin = 0.06) {
  const found = facesOf(artifact);
  expect([...found.keys()].sort()).toEqual(registry.faces.map(({ faceId }) => faceId).sort());
  for (const face of registry.faces) {
    const { area, centroid } = found.get(face.faceId)!;
    const isPlane = face.surfaceType === "planar";
    expect(Math.abs(area / face.area - 1), `area of ${face.faceId}`).toBeLessThan(isPlane ? flatWithin : 0.25);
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

const faceCountsOf = ({ meshes, faces }: StepFaceRegistry) => meshes.map((_, body) => faces.filter(({ meshIndex }) => meshIndex === body).length);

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
    const several = registry.meshes.length > 1;
    const making = mesh(step, attribution, { sizeMm: size, curvatureSegments, ...(several ? { ownMesher: { bodies: { faceCounts: faceCountsOf(registry), share: false } } } : {}) }, isFlat ? { ...intake, enforceWasmMeshQualityGate: () => ({}) as never } : intake);
    const { artifact } = await making;
    expect(artifact.metadata.diagnostics).toContain("openfea mesher meshStepFile (faces by number)");
    // The round ends of pins are polygons here, and one with eight sides has 10% less area.
    expectFacesInPlace(artifact, registry, size, several ? 0.1 : 0.06);
    // Where two bodies touch, the vote can not tell their faces apart.
    if (several) return;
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
    const bore = (boreDiameter: number) => generateBoxWithBoreStep({ x: 60, y: 40, z: 20, boreDiameter });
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

describe("several bodies in a mesh by our own mesher", { timeout: 240_000 }, () => {
  const named = (registry: StepFaceRegistry) => registry.meshes.map((_, body) => ({ name: `body:step-object-${body + 1}`, shape: stepBodyShapeForMesh(registry, body)! }));
  /** The volume in mm³ of the elements with each name. */
  const volumes = ({ elements, nodes: { coordinates } }: CoreVolumeMeshArtifact) => {
    const found: Record<string, number> = {};
    for (const { connectivity, physicalName = "none" } of elements) {
      const [o, a, b, c] = [0, 1, 2, 3].map((corner) => coordinates.slice(3 * connectivity[corner]!, 3 * connectivity[corner]! + 3)) as [number[], number[], number[], number[]];
      const [u, v, w] = [a, b, c].map((point) => point.map((value, axis) => value - o[axis]!)) as [number[], number[], number[]];
      found[physicalName] = (found[physicalName] ?? 0) + 1e9 / 6 * (u[0]! * (v[1]! * w[2]! - v[2]! * w[1]!) - u[1]! * (v[0]! * w[2]! - v[2]! * w[0]!) + u[2]! * (v[0]! * w[1]! - v[1]! * w[0]!));
    }
    return found;
  };
  const pieces = ({ artifact }: { artifact: CoreVolumeMeshArtifact }) => artifact.metadata.connectedComponentCount;

  it("have nodes of their own, or are one piece where they touch, all or in groups", async () => {
    const step = await partNamed("ThreeBars");
    const registry = await registryOf(step);
    const attribution = stepAttributionForRegistry(registry);
    const shared = (share: boolean | number[][]) => mesh(step, attribution, { sizeMm: 8, ownMesher: { bodies: { faceCounts: [6, 6, 6], share } } });
    const [apart, all, two, others] = [await shared(false), await shared(true), await shared([[1, 0]]), await shared([[1, 2]])];
    expect([apart, all, two, others].map(pieces)).toEqual([3, 1, 2, 2]);
    expect([apart, all, two, others].map(({ multiBodyFusion }) => multiBodyFusion)).toEqual([undefined, { inputVolumeCount: 3, fusedVolumeCount: 1 }, { inputVolumeCount: 3, fusedVolumeCount: 2 }, { inputVolumeCount: 3, fusedVolumeCount: 2 }]);
    // Only the faces inside a piece are gone. Those of a tie or a contact stay, on both bodies.
    const ends = (x: number) => registry.faces.filter(({ centroid }) => Math.abs(centroid[0] - x) < 1e-6).map(({ faceId }) => faceId);
    expect([ends(30), ends(60)].map((faces) => faces.length)).toEqual([2, 2]);
    const gone = ({ artifact }: { artifact: CoreVolumeMeshArtifact }) => registry.faces.map(({ faceId }) => faceId).filter((faceId) => !facesOf(artifact).has(faceId));
    expect([apart, all, two, others].map(gone)).toEqual([[], [...ends(30), ...ends(60)].sort((left, right) => registry.faces.findIndex(({ faceId }) => faceId === left) - registry.faces.findIndex(({ faceId }) => faceId === right)), ends(30), ends(60)]);
    await expect(shared([[0, 2]])).rejects.toMatchObject({ name: "CadRefusal", code: "unmeshed", message: expect.stringContaining("do not touch") });
  });

  it("keep the part of a face that no other body covers", async () => {
    const step = await partNamed("StripOnPlate");
    const registry = await registryOf(step);
    const { artifact } = await mesh(step, stepAttributionForRegistry(registry), { sizeMm: 8, ownMesher: { bodies: { faceCounts: [6, 6], share: true } } });
    const top = registry.faces.find(({ meshIndex, centroid }) => meshIndex === 0 && centroid[2] === 10)!;
    expect(top.area).toBeCloseTo(4_000, 3);
    expect(facesOf(artifact).get(top.faceId)!.area).toBeCloseTo(3_600, 6);
  });

  it("are called what the project calls them, also where it counts bodies and faces in another order", async () => {
    const step = await partNamed("SeriesBars");
    const registry = await registryOf(step);
    const attribution = stepAttributionForRegistry(registry);
    const options = { sizeMm: 8, bodyIdentities: named(registry) };
    const inOrder = await mesh(step, attribution, { ...options, ownMesher: { bodies: { faceCounts: [6, 6], share: true } } });
    expect(volumes(inOrder.artifact)).toEqual({ "body:step-object-1": expect.closeTo(24_000, 3), "body:step-object-2": expect.closeTo(16_000, 3) });
    expect(pieces(inOrder)).toBe(1);
    // Nobody is told that bodies with materials of their own were joined.
    expect(inOrder.multiBodyFusion).toBeUndefined();
    const reversed = countedInOrder(attribution, attribution.faceIds.map((_, face) => 11 - face));
    const turned = await mesh(step, reversed, { ...options, ownMesher: { bodies: { faceCounts: [6, 6], share: true } } });
    expect(turned.artifact.metadata.diagnostics).toContain("openfea mesher meshStepFile (faces by place)");
    expect(volumes(turned.artifact)).toEqual({ "body:step-object-1": expect.closeTo(16_000, 3), "body:step-object-2": expect.closeTo(24_000, 3) });
    expect(facesOf(turned.artifact)).toEqual(facesOf(inOrder.artifact));
    // The first body of the project is the second of the file, and its faces are where they were.
    const long = Math.max(...registry.faces.map(({ centroid }) => centroid[0]));
    const end = registry.faces.find(({ centroid }) => centroid[0] === long)!;
    const only = await mesh(step, reversed, { ...options, localSizing: [{ id: "end", faceId: end.faceId, size: 2 } as never], ownMesher: { bodies: { faceCounts: [6, 6], only: [0], share: false } } });
    expect(volumes(only.artifact)).toEqual({ "body:step-object-1": expect.closeTo(16_000, 3) });
    expect([...facesOf(only.artifact).keys()].sort()).toEqual(registry.faces.filter(({ meshIndex }) => meshIndex === 1).map(({ faceId }) => faceId).sort());
    expect(only.localSizing).toMatchObject({ applied: [{ targetId: "end", faceId: end.faceId, size: 2 }], unmatched: [] });
    const facets = (faceId: string) => only.artifact.surfaceFacets.filter(({ sourceFaceId }) => sourceFaceId === faceId).length;
    expect(facets(end.faceId)).toBeGreaterThan(4 * facets(registry.faces.find(({ meshIndex, centroid }) => meshIndex === 1 && centroid[0] === 60)!.faceId));
  });

  it("keep the sizes that were used, where bodies with nodes of their own are made coarser each on its own", async () => {
    const step = readFileSync(new URL("../../../../libs/openfea-mesh-intake/fixtures/touching-t-bar.step", import.meta.url), "utf8");
    const registry = await registryOf(step);
    const [inOne, inOther] = [registry.faces[0]!.faceId, registry.faces[8]!.faceId];
    const payload = {
      localSizing: [{ id: "one", faceId: inOne, size: 2 }, { id: "other", faceId: inOther, size: 2 }, { id: "coarser", faceId: inOther, size: 3 }] as never,
      ownMesher: { sizeMm: 5, minSizeMm: 1, maxNodes: 5_000, faceIds: undefined, bodies: { faceCounts: [7, 6], share: false } }
    };
    const { localSizing, mesh: { faceSizes, coarsening } } = await mesh(step, stepAttributionForRegistry(registry), { sizeMm: 5, ...payload });
    expect(coarsening!.factor).toBeGreaterThan(1.4);
    expect(faceSizes.map(({ usedSize }) => usedSize)).toEqual([2, expect.closeTo(2 * coarsening!.factor, 6), null]);
    expect(localSizing!.applied.map(({ targetId, size }) => [targetId, size])).toEqual([["one", 2], ["other", faceSizes[1]!.usedSize], ["coarser", expect.closeTo(3 * coarsening!.factor, 6)]]);
    const asked = { stepContent: new TextEncoder().encode(step).buffer as ArrayBuffer, attribution: stepAttributionForRegistry(registry), ...payload };
    const answer = async (share: boolean) => (await runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload: { ...asked, ownMesher: { ...payload.ownMesher, bodies: { faceCounts: [7, 6], share } } } }, () => {}, loadCadReaderFromDisk) as MeshWorkerResults["meshStepFile"]).budgetCoarsening;
    expect(await answer(false)).toMatchObject({ sizeFactor: coarsening!.factor, perBody: true });
    expect(await answer(true)).not.toHaveProperty("perBody");
  });

  it("are not guessed where two lie in the same place", async () => {
    const step = await partNamed("SeriesBars");
    const attribution = stepAttributionForRegistry(await registryOf(step));
    // The project has the first body twice.
    const first = attribution.indices.length / 2;
    const twice = { ...attribution, indices: Uint32Array.from([...attribution.indices.subarray(0, first), ...attribution.indices.subarray(0, first)]) };
    await expect(mesh(step, twice, { sizeMm: 8, ownMesher: { bodies: { faceCounts: [6, 6], share: true } } })).rejects.toMatchObject({ name: "CadRefusal", code: "unsupported" });
  });

  it.each([false, true])("stay within the node limit together, as one piece: %s", async (share) => {
    const step = await partNamed("SeriesBars");
    const attribution = stepAttributionForRegistry(await registryOf(step));
    for (const elementOrder of [1, 2] as const) {
      const { artifact, mesh: made } = await mesh(step, attribution, { sizeMm: 1.5, elementOrder, ownMesher: { maxNodes: 5_000, bodies: { faceCounts: [6, 6], share } } });
      expect(artifact.metadata.nodeCount).toBeLessThanOrEqual(5_000);
      expect(made.coarsening ?? made.stretching).not.toBeNull();
    }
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
