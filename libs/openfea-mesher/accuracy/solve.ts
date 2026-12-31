/** From a mesh to a result, through the packages the app uses and with its quality gate. */
import { readFileSync } from "node:fs";
import { integrateFacet, type SolverSurfaceMesh } from "@openfea/core";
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

/**
 * The mesh as the app keeps it, after its quality gate. The nodes are turned
 * into mm here, because the mesher leaves them in the unit of the part.
 */
export function intake(mesh: BodyMesh, unitInMm: number): CoreVolumeMeshArtifact {
  const faceNumbers = [...new Set(mesh.faces)].sort((left, right) => left - right);
  const artifact = parseGmshMeshToCoreVolumeMesh({
    nodeTags: Uint32Array.from({ length: mesh.coordinates.length / 3 }, (_value, node) => node),
    coordinates: mesh.coordinates.map((value) => value * unitInMm),
    physicalNames: faceNumbers.map((face) => ({ dimension: 2, tag: face, name: faceId(face) })),
    blocks: [
      { typeCode: 11, nodes: inGmshOrder(mesh.tets) },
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
 * part, so a load can not sit on another face than the one it names. Triangles
 * for display give the centres, and the areas of some faces, so neither is
 * exact on a curved face.
 */
export function requireFaces(artifact: CoreVolumeMeshArtifact, faces: readonly Face[], unitInMm: number): void {
  const sums = faces.map(() => ({ area: 0, moment: [0, 0, 0] as Point }));
  for (const facet of artifact.surfaceFacets) {
    const sum = sums[faces.findIndex((_face, number) => faceId(number) === facet.sourceFaceId)];
    if (!sum) throw new Error(`The part has no face ${facet.sourceFaceId}.`);
    const { area, centroid } = integrateFacet(artifact.nodes.coordinates, facet.nodes);
    sum.area += area;
    centroid.forEach((value, axis) => (sum.moment[axis]! += value * area));
  }
  const unitInM = unitInMm / 1000;
  sums.forEach(({ area, moment }, number) => {
    const { area: exact, center } = faces[number]!;
    const off = Math.hypot(...moment.map((value, axis) => value / area - center[axis]! * unitInM));
    if (!(Math.abs(area / (exact * unitInM ** 2) - 1) < FACE_TOLERANCE && off < FACE_TOLERANCE * Math.sqrt(area))) {
      throw new Error(`Face ${number} of the mesh is not that of the part: ${area * 1e6} mm², its centre ${off * 1000} mm away.`);
    }
  });
}

const FACE_TOLERANCE = 0.005;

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

export function solve(study: Study, displayModel: DisplayModel, artifact: CoreVolumeMeshArtifact): Solved {
  const outcome = trySolveOpenFeaCoreStudy({ study: studyWithWasmMeshSummary({ study, artifact }), runId: "run-accuracy", displayModel });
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
