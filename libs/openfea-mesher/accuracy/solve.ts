/** From a mesh to a result, through the packages the app uses and with its quality gate. */
import { readFileSync } from "node:fs";
import { assembleNodalLoadVectorWithDiagnostics, integrateFacet, type OpenFEAModelJson, type SolverSurfaceMesh, type SurfaceFacetJson } from "@openfea/core";
import { buildOpenFeaCoreModelForStudy } from "@openfea/core-adapter";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import { enforceWasmMeshQualityGate, parseGmshMeshToCoreVolumeMesh, type CoreVolumeMeshArtifact } from "@openfea/mesh-intake";
import { isStructuralResultSummary, StudySchema, type DisplayModel, type ResultField, type StructuralResultSummary, type Study } from "@openfea/schema";
import { studyWithWasmMeshSummary } from "../../../apps/openfea-web/src/workers/stepProofScenario";
import { repositoryFile, type BodyMesh } from "./mesher";

export type Point = [number, number, number];

/** A face as the part has it, in the unit of the part. */
export type Face = { area: number; center: Point };

export type Body = {
  name: string;
  units: string;
  box: [number, number, number, number, number, number];
  volume: number;
  faces: (Face & { type: string; name: string })[];
};

const bodies = JSON.parse(readFileSync(repositoryFile("libs/openfea-mesher/qualification/bodies/bodies.json"), "utf8")) as Body[];

export function bodyNamed(name: string): Body {
  const body = bodies.find((candidate) => candidate.name === name);
  if (!body) throw new Error(`bodies.json has no ${name}.`);
  return body;
}

const MM_PER_UNIT: Record<string, number> = { mm: 1, cm: 10, inch: 25.4, m: 1000 };

export function mmPerUnit(units: string): number {
  const factor = MM_PER_UNIT[units];
  if (!factor) throw new Error(`Unknown unit ${units}.`);
  return factor;
}

/** The name that the app gives face `number` of a part. */
export const faceId = (number: number) => `step-face-${number}`;

/** The name that the app gives body `number` of a file, and its elements. */
const bodyId = (number: number) => `step-object-${number + 1}`;

/**
 * The mesh as the app keeps it, after its quality gate. The nodes are turned
 * into mm here, because the mesher leaves them in the unit of the part. With
 * `byBody` the elements of each body are apart, as for bodies of other materials.
 */
export function intake(mesh: BodyMesh, unitInMm: number, byBody = false): CoreVolumeMeshArtifact {
  const bodies = byBody ? mesh.bodies!.map(({ bodies: [first] }) => first!) : [];
  const faceNumbers = [...new Set(mesh.faces)].sort((left, right) => left - right);
  const artifact = parseGmshMeshToCoreVolumeMesh({
    nodeTags: Uint32Array.from({ length: mesh.coordinates.length / 3 }, (_value, node) => node),
    coordinates: mesh.coordinates.map((value) => value * unitInMm),
    physicalNames: [
      ...faceNumbers.map((face) => ({ dimension: 2 as const, tag: face, name: faceId(face) })),
      ...bodies.map((body) => ({ dimension: 3 as const, tag: body, name: `body:${bodyId(body)}` }))
    ],
    blocks: [
      ...(byBody
        ? bodies.map((body) => ({ typeCode: 11, physicalTag: body, nodes: inGmshOrder(mesh.tets.filter((_node, at) => mesh.tetBodies![Math.floor(at / 10)] === body)) }))
        : [{ typeCode: 11, nodes: inGmshOrder(mesh.tets) }]),
      ...faceNumbers.map((face) => ({ typeCode: 9, physicalTag: face, nodes: trianglesOf(mesh, face) }))
    ]
  }, { units: "mm", sourceSelectionRefs: Object.fromEntries(faceNumbers.map((face) => [faceId(face), { sourceFaceId: faceId(face) }])) });
  // The intake passes over a triangle that is not the outside of an element.
  if (artifact.surfaceFacets.length !== mesh.faces.length) throw new Error("Some boundary triangles belong to no element.");
  enforceWasmMeshQualityGate(artifact, mesh.minSicn);
  return artifact;
}

/** The intake reads the node order of Gmsh, where the last two middle nodes are the other way round. */
function inGmshOrder(tets: Uint32Array): Uint32Array {
  const turned = tets.slice();
  for (let start = 0; start < tets.length; start += 10) {
    turned[start + 8] = tets[start + 9]!;
    turned[start + 9] = tets[start + 8]!;
  }
  return turned;
}

function trianglesOf(mesh: BodyMesh, face: number): Uint32Array {
  const nodes: number[] = [];
  mesh.faces.forEach((tag, triangle) => {
    if (tag === face) nodes.push(...mesh.triangles.subarray(triangle * 6, triangle * 6 + 6));
  });
  return Uint32Array.from(nodes);
}

/**
 * Compares the size and the place of every face of the mesh with those of the
 * part. Triangles for display give the centres, and the areas of some faces,
 * so neither is exact on a curved face.
 */
export function requireFaces(artifact: CoreVolumeMeshArtifact, faces: readonly Face[], unitInMm: number): void {
  const facets = faces.map((): SurfaceFacetJson[] => []);
  for (const facet of artifact.surfaceFacets) {
    const face = facets[faces.findIndex((_face, number) => faceId(number) === facet.sourceFaceId)];
    if (!face) throw new Error(`The part has no face ${facet.sourceFaceId}.`);
    face.push(facet);
  }
  faces.forEach(({ area, center }, number) => {
    requirePlace(`Face ${number} of the mesh`, artifact.nodes.coordinates, facets[number]!, {
      area: area * unitInMm ** 2,
      center: center.map((value) => value * unitInMm) as Point
    });
  });
}

function requirePlace(what: string, coordinates: ArrayLike<number>, facets: readonly SurfaceFacetJson[], place: Face): void {
  const wrong = notAt(coordinates, facets, place);
  if (wrong) throw new Error(`${what} is not where it should be: ${wrong}.`);
}

/** What is wrong with the place of the facets, if anything. `place` in mm, the coordinates in m. */
function notAt(coordinates: ArrayLike<number>, facets: readonly SurfaceFacetJson[], place: Face): string | undefined {
  let area = 0;
  const moment: Point = [0, 0, 0];
  for (const { nodes } of facets) {
    const facet = integrateFacet(coordinates, nodes);
    area += facet.area * 1e6;
    facet.centroid.forEach((value, axis) => (moment[axis]! += value * 1000 * facet.area * 1e6));
  }
  const off = Math.hypot(...moment.map((value, axis) => value / area - place.center[axis]!));
  if (Math.abs(area / place.area - 1) < PLACE_TOLERANCE && off < PLACE_TOLERANCE * Math.sqrt(area)) return undefined;
  return `${area} mm² instead of ${place.area} mm², its centre ${off} mm away`;
}

const PLACE_TOLERANCE = 0.005;

/** Both lists hold the same, each as often as the other. */
export function requireSame(what: string, found: readonly (number | string)[], expected: readonly (number | string)[]): void {
  const left = new Map<number | string, number>();
  for (const one of expected) left.set(one, (left.get(one) ?? 0) + 1);
  for (const one of found) left.set(one, (left.get(one) ?? 0) - 1);
  const counts = [...left.values()];
  const missing = counts.reduce((sum, count) => sum + Math.max(count, 0), 0);
  const extra = counts.reduce((sum, count) => sum + Math.max(-count, 0), 0);
  if (missing || extra) throw new Error(`${what}: ${missing} missing, ${extra} too many.`);
}

/** Where a case is loaded and held, in mm and N, written down apart from the study and its face numbers. */
export type Acting = {
  load: Face & { force: Readonly<Point> };
  /** In the order of the constraints. Without components the face rests on a bed. */
  supports: (Face & { components?: readonly ("x" | "y" | "z")[] })[];
};

/**
 * Looks at the model that the adapter makes of the study, which is what is
 * solved: whether the facets it loads, the nodes it holds and the force it
 * applies are those of the case. The reaction alone can not tell, because it
 * is the applied force wherever that acts. The place finds the face without
 * its name, but does not notice a single facet, so the facets and the nodes
 * are also compared one by one with those of the face at that place.
 */
export function requireActing(model: OpenFEAModelJson, { load, supports }: Acting): void {
  const { coordinates } = model.nodes;
  const facets = model.surfaceFacets ?? [];
  const faces = [...new Set(facets.map(({ sourceFaceId }) => sourceFaceId))].map((name) => facets.filter(({ sourceFaceId }) => sourceFaceId === name));
  const requireWholeFace = (what: string, ids: readonly number[], place: Face) => {
    const found = new Set(ids);
    requirePlace(what, coordinates, facets.filter(({ id }) => found.has(id)), place);
    const [face, ...others] = faces.filter((candidate) => !notAt(coordinates, candidate, place));
    if (!face || others.length) throw new Error(`${what} should be one face, but ${others.length + (face ? 1 : 0)} are there.`);
    requireSame(`${what} is not the whole face, in facets`, ids, face.map(({ id }) => id));
    return face;
  };
  const facetsIn = (name: string) => model.surfaceSets?.find((set) => set.name === name)?.facets ?? [];
  const [applied, ...others] = model.loads;
  if (!applied || others.length || !("surfaceSet" in applied)) throw new Error("The model does not have one load on a face.");
  requireWholeFace("The loaded surface", facetsIn(applied.surfaceSet), load);
  const { totalAppliedForce } = assembleNodalLoadVectorWithDiagnostics(model, [applied.name]).diagnostics;
  // A pressure all around has no resultant, so the error is held against it over the whole face.
  const scale = Math.hypot(...load.force) || ("pressure" in applied ? applied.pressure * load.area * 1e-6 : 0);
  const off = Math.hypot(...totalAppliedForce.map((value, axis) => value - load.force[axis]!));
  if (!(off < 1e-6 * scale)) throw new Error(`The applied force is ${totalAppliedForce.join(", ")} N instead of ${load.force.join(", ")} N.`);

  if (model.boundaryConditions.length !== supports.length) throw new Error(`The model has ${model.boundaryConditions.length} supports instead of ${supports.length}.`);
  supports.forEach(({ components, ...place }, index) => {
    const condition = model.boundaryConditions[index]!;
    if (condition.type === "elasticSupport" && !components) {
      requireWholeFace("The bed", facetsIn(condition.surfaceSet), place);
      return;
    }
    if (condition.type !== "fixed" || condition.components.join() !== components?.join()) throw new Error(`Support ${index + 1} is not of the kind it should be.`);
    const nodesHeld = model.nodeSets.find((set) => set.name === condition.nodeSet)?.nodes ?? [];
    const held = new Set(nodesHeld);
    const between = facets.filter(({ nodes }) => nodes.every((node) => held.has(node)));
    const face = requireWholeFace(`Support ${index + 1}`, between.map(({ id }) => id), place);
    requireSame(`Support ${index + 1} does not hold the nodes of the face`, nodesHeld, [...new Set(face.flatMap(({ nodes }) => nodes))]);
  });
}

/** The study with a material for each body of its file. */
export const withMaterials = (study: Study, materials: readonly string[]): Study => StudySchema.parse({
  ...study,
  materialAssignments: materials.map((materialId, body) => ({ ...study.materialAssignments[0]!, id: `material-${body}`, materialId, bodyId: bodyId(body) }))
});

/** A study of a steel part whose supports and loads name faces by number. */
export function steelStudy(constraints: { type: Study["constraints"][number]["type"]; face: number; parameters?: object }[], load: { type: "force" | "pressure"; face: number; parameters: object }): Study {
  const faces = [...constraints.map(({ face }) => face), load.face];
  const body = { bodyId: "body-uploaded", entityType: "body", entityId: "body-uploaded", label: "Body" };
  return StudySchema.parse({
    id: "study-accuracy",
    projectId: "project-accuracy",
    name: "Accuracy",
    type: "static_stress",
    geometryScope: [body],
    materialAssignments: [{ id: "material", materialId: "mat-steel", selectionRef: "selection-body", parameters: {}, status: "complete" }],
    namedSelections: [
      { id: "selection-body", name: "Body", entityType: "body", geometryRefs: [body], fingerprint: "body" },
      ...[...new Set(faces)].map((face) => ({
        id: `selection-${face}`,
        name: faceId(face),
        entityType: "face",
        geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: faceId(face), label: faceId(face) }],
        fingerprint: faceId(face)
      }))
    ],
    contacts: [],
    constraints: constraints.map(({ type, face, parameters }, index) => ({ id: `constraint-${index}`, type, selectionRef: `selection-${face}`, parameters: parameters ?? {}, status: "complete" })),
    loads: [{ id: "load", type: load.type, selectionRef: `selection-${load.face}`, parameters: load.parameters, status: "complete" }],
    meshSettings: { preset: "medium", status: "complete" },
    solverSettings: {},
    validation: [],
    runs: []
  });
}

/** An uploaded part, so that its axes stay as they are. */
export function uploadedPart([x, y, z]: Readonly<Point>): DisplayModel {
  return { id: "display-uploaded", name: "Part", bodyCount: 1, dimensions: { x, y, z, units: "mm" }, faces: [] };
}

export type Solved = {
  summary: StructuralResultSummary;
  /** Lengths in m, as the solver has them. */
  surface: SolverSurfaceMesh;
  /** xx, yy, zz, xy, yz and xz in MPa at a node of the surface. */
  stressAt: (node: number) => readonly number[];
  /** Displacement in mm at a node of the surface. */
  displacementAt: (node: number) => Readonly<Point>;
};

/** `spoil` puts a fault in the model that is checked, for `faults.accuracy.ts`. */
export function solve(study: Study, displayModel: DisplayModel, artifact: CoreVolumeMeshArtifact, acting: Acting, spoil = (model: OpenFEAModelJson) => model): Solved {
  const meshed = studyWithWasmMeshSummary({ study, artifact });
  // The solve below builds the same model again and does not give it out.
  requireActing(spoil(buildOpenFeaCoreModelForStudy(meshed, displayModel).model), acting);
  const outcome = trySolveOpenFeaCoreStudy({ study: meshed, runId: "run-accuracy", displayModel });
  if (!outcome.ok) throw new Error(outcome.reason);
  const { summary, fields, surfaceMesh } = outcome.result;
  if (!isStructuralResultSummary(summary)) throw new Error("The result is not a structural one.");
  const stress = (fields as ResultField[]).find((field) => field.tensorValues?.length);
  const displacement = (fields as ResultField[]).find((field) => field.type === "displacement" && field.vectors?.length);
  if (!stress?.tensorValues || stress.units !== "MPa") throw new Error("The result has no stress on the surface in MPa.");
  if (!displacement?.vectors || displacement.units !== "mm") throw new Error("The result has no displacement on the surface in mm.");
  const { tensorValues } = stress;
  const { vectors } = displacement;
  return {
    summary,
    surface: surfaceMesh as SolverSurfaceMesh,
    stressAt: (node) => tensorValues.slice(node * 6, node * 6 + 6),
    displacementAt: (node) => vectors[node]!
  };
}
