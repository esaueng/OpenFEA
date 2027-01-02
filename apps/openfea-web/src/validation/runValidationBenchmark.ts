import type { SolverSurfaceMesh } from "@openfea/core";
import { loadKernel } from "@openfea/kernel";
import type { CadReader } from "@openfea/cad";
import * as intake from "@openfea/mesh-intake";
import { BROWSER_SOLVE_LIMITS, solveStudyModelWithCorePipeline } from "@openfea/solve-pipeline";
import { isStructuralResultSummary, StudySchema, type DisplayModel, type ResultField, type StructuralResultSummary } from "@openfea/schema";
import { solverUnitsToMm } from "../peakStressSite";
import { buildOpenFeaCoreModelForStudy } from "@openfea/core-adapter";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import { buildStepFaceRegistry, stepAttributionForRegistry } from "../stepFaces";
import type { MeshWorkerPayloads } from "../workers/meshProtocol";
import { meshWithOwnMesher } from "../workers/ownMesher";
import { STEP_PROOF_LOAD_NEWTONS, stepProofScenario, studyWithWasmMeshSummary } from "../workers/stepProofScenario";
import boxWithBoreStep from "../../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step?raw";
import type { ValidationBenchmarkId, ValidationBenchmarkResult, ValidationMetric } from "./benchmarkRegistry";
import { sectionAverage } from "./surfaceSection";
import { PLATE_FACE_IDS, PLATE_STEP } from "./plateWithHole";
import { validationOcctImportOptions } from "./validationWasmRuntime";
import { loadModule } from "../lib/loadModule";

const FORCE_N = 500;
const YOUNG_PA = 200e9;
const POISSON = 0.29;
const CANTILEVER_LENGTH_M = 0.18;
const CANTILEVER_SIDE_M = 0.024;
const CANTILEVER_INERTIA_M4 = (CANTILEVER_SIDE_M * CANTILEVER_SIDE_M ** 3) / 12;
const CANTILEVER_AREA_M2 = CANTILEVER_SIDE_M ** 2;
const CANTILEVER_TIP_MM = 1000 * (
  (FORCE_N * CANTILEVER_LENGTH_M ** 3) / (3 * YOUNG_PA * CANTILEVER_INERTIA_M4)
  + (FORCE_N * CANTILEVER_LENGTH_M) / ((5 / 6) * (YOUNG_PA / (2 * (1 + POISSON))) * CANTILEVER_AREA_M2)
);
/** Mid-span: far enough from the clamp and the loaded end for beam theory to be exact. */
const CANTILEVER_STATION_M = CANTILEVER_LENGTH_M / 2;
const CANTILEVER_BENDING_MPA = (FORCE_N * (CANTILEVER_LENGTH_M - CANTILEVER_STATION_M) * (CANTILEVER_SIDE_M / 2) / CANTILEVER_INERTIA_M4) / 1e6;

const CANTILEVER_DETAIL = "Steel, 180 × 24 × 24 mm, 500 N transverse tip load, medium preset";

const cantileverDisplayModel: DisplayModel = {
  id: "display-validation-cantilever",
  name: "Validation cantilever",
  bodyCount: 1,
  dimensions: { x: 180, y: 24, z: 24, units: "mm" },
  faces: [
    { id: "face-fixed", label: "Fixed", color: "#94a3b8", center: [0, 12, 12], normal: [-1, 0, 0], stressValue: 0 },
    { id: "face-load", label: "Load", color: "#94a3b8", center: [180, 12, 12], normal: [1, 0, 0], stressValue: 0 }
  ]
};

const WIDTH_MM = 60;
const LENGTH_MM = 120;
const THICKNESS_MM = 6;
const HOLE_DIAMETER_MM = 15;
const PLATE_FORCE_N = 1000;
const HOLE_RADIUS_MM = HOLE_DIAMETER_MM / 2;
const D_OVER_W = HOLE_DIAMETER_MM / WIDTH_MM;
const KT_NET_ORACLE = 2 + (1 - D_OVER_W) ** 3;
const SIGMA_NET_MPA = PLATE_FORCE_N / ((WIDTH_MM - HOLE_DIAMETER_MM) * THICKNESS_MM);
const PLATE_MAX_DOFS = 200_000;
/** 1.5 mm on the wall of the hole, growing to 6 mm. */
const PLATE_SIZES = { curvatureSegments: (Math.PI * HOLE_DIAMETER_MM) / 1.5, sizeMm: 6, minSizeMm: 1.2 };
/** Gives the box with a bore 100,503 unknowns. */
const SCALE_MESH_SIZE_MM = 2.54;

/** `loadCadReader` loads our mesher. Nothing else makes a mesh here, so a part that it refuses fails the check. */
export async function runValidationBenchmark(id: ValidationBenchmarkId, loadCadReader: () => Promise<CadReader>): Promise<ValidationBenchmarkResult> {
  const startedAt = performance.now();
  const measuredAt = new Date().toISOString();
  await loadKernel();
  if (id === "cantilever-static") return runCantilever(startedAt, measuredAt);
  if (id === "plate-with-hole") return runPlateWithHole(startedAt, measuredAt, await loadCadReader());
  return runScale100k(startedAt, measuredAt, await loadCadReader());
}

function runCantilever(startedAt: number, measuredAt: string): ValidationBenchmarkResult {
  const study = StudySchema.parse({
    id: "study-validation-cantilever",
    projectId: "project-validation",
    name: "Cantilever validation",
    type: "static_stress",
    geometryScope: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Body" }],
    materialAssignments: [{ id: "mat-assignment", materialId: "mat-steel", selectionRef: "selection-body", parameters: {}, status: "complete" }],
    namedSelections: [
      { id: "selection-body", name: "Body", entityType: "body", geometryRefs: [{ bodyId: "body-1", entityType: "body", entityId: "body-1", label: "Body" }], fingerprint: "body" },
      { id: "selection-fixed", name: "Fixed", entityType: "face", geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: "face-fixed", label: "Fixed" }], fingerprint: "fixed" },
      { id: "selection-load", name: "Load", entityType: "face", geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: "face-load", label: "Load" }], fingerprint: "load" }
    ],
    contacts: [],
    constraints: [{ id: "constraint-fixed", type: "fixed", selectionRef: "selection-fixed", parameters: {}, status: "complete" }],
    loads: [{ id: "load-force", type: "force", selectionRef: "selection-load", parameters: { value: FORCE_N, units: "N", direction: [0, -1, 0] }, status: "complete" }],
    meshSettings: { preset: "medium", status: "complete", meshRef: "validation/mesh.json" },
    solverSettings: { backend: "opencae_core_local", fidelity: "standard" },
    validation: [],
    runs: []
  });
  const outcome = trySolveOpenFeaCoreStudy({ study, runId: "run-validation-cantilever", displayModel: cantileverDisplayModel });
  if (!outcome.ok) throw new Error(outcome.reason);
  if (!isStructuralResultSummary(outcome.result.summary)) throw new Error("Cantilever validation returned non-structural results.");
  const summary = outcome.result.summary;
  const { surface, axialStress } = surfaceStress(outcome.result.surfaceMesh, outcome.result.fields);
  // The solver frame is Z up: the display's downward load bends the beam about Y.
  const top = sectionAverage(surface, axialStress, CANTILEVER_STATION_M, ([, , z]) => Math.abs(z - CANTILEVER_SIDE_M) < ON_FACE * CANTILEVER_SIDE_M);
  requireFullSection(top.length, CANTILEVER_SIDE_M);
  const metrics: ValidationMetric[] = [
    { id: "tip-displacement", label: "Tip displacement", value: summary.maxDisplacement, units: summary.maxDisplacementUnits, reference: CANTILEVER_TIP_MM, tolerancePercent: 1 },
    { id: "bending-stress", label: "Bending stress at mid-span", value: top.average, units: "MPa", reference: CANTILEVER_BENDING_MPA, tolerancePercent: 2 },
    { id: "reaction", label: "Reaction", value: summary.reactionForce, units: summary.reactionForceUnits, reference: FORCE_N, tolerancePercent: 0.1 }
  ];
  return result("cantilever-static", measuredAt, startedAt, metrics, [
    CANTILEVER_DETAIL,
    "Stress is averaged across the top face at mid-span.",
    `Peak stress at the clamped root is ${summary.maxStress.toFixed(1)} MPa. It rises with every refinement, so it has no reference and is not judged.`
  ]);
}

function meshOf(reader: CadReader, step: string, payload: Omit<MeshWorkerPayloads["meshStepFile"], "stepContent">): intake.CoreVolumeMeshArtifact {
  return meshWithOwnMesher(intake, reader, { ...payload, stepContent: new TextEncoder().encode(step).buffer }, () => {}).artifact;
}

function runPlateWithHole(startedAt: number, measuredAt: string, reader: CadReader): ValidationBenchmarkResult {
  const { curvatureSegments, sizeMm, minSizeMm } = PLATE_SIZES;
  const artifact = meshOf(reader, PLATE_STEP, { curvatureSegments, ownMesher: { sizeMm, minSizeMm, maxNodes: PLATE_MAX_DOFS / 3, faceIds: PLATE_FACE_IDS } });
  const { model } = buildOpenFeaCoreModelForStudy(studyWithWasmMeshSummary({ study: plateStudy, artifact }), plateDisplayModel);
  const outcome = solveStudyModelWithCorePipeline({
    model,
    analysisType: "static_stress",
    solverSettings: { elementOrder: 2 },
    limits: { ...BROWSER_SOLVE_LIMITS, maxDofs: PLATE_MAX_DOFS }
  });
  if (!outcome.ok) throw new Error(outcome.error.message);
  const summary = structuralSummary(outcome.result.summary);
  const { surface, axialStress } = surfaceStress(outcome.result.surfaceMesh, outcome.result.fields);
  const scale = solverUnitsToMm(model.coordinateSystem?.solverUnits ?? "m-N-s-Pa");
  // Both ends of the diameter across the load, averaged through the thickness.
  const holeEdge = sectionAverage(surface, axialStress, LENGTH_MM / 2 / scale, ([x, y]) =>
    Math.abs(Math.hypot(x * scale - LENGTH_MM / 2, y * scale - WIDTH_MM / 2) - HOLE_RADIUS_MM) < HOLE_WALL_BAND * HOLE_RADIUS_MM);
  requireFullSection(holeEdge.length * scale, 2 * THICKNESS_MM);
  const metrics: ValidationMetric[] = [
    { id: "kt", label: "Net-section Kt", value: holeEdge.average / SIGMA_NET_MPA, units: "", reference: KT_NET_ORACLE, tolerancePercent: 3 },
    { id: "reaction", label: "Reaction", value: summary.reactionForce, units: summary.reactionForceUnits, reference: PLATE_FORCE_N, tolerancePercent: 0.1 },
    { id: "quality", label: "Minimum SICN", value: artifact.metadata.meshQuality.minSICN ?? 0, units: "" }
  ];
  return result("plate-with-hole", measuredAt, startedAt, metrics, [
    `${artifact.metadata.nodeCount.toLocaleString()} nodes`,
    `${artifact.metadata.elementCount.toLocaleString()} Tet10 elements, refined at the hole edge`,
    "Kt is the hoop stress at the hole edge averaged through the thickness, which is what the plane-stress reference describes."
  ]);
}

async function runScale100k(startedAt: number, measuredAt: string, reader: CadReader): Promise<ValidationBenchmarkResult> {
  const { default: occtimportjs } = await loadModule(() => import("occt-import-js"));
  const occt = await occtimportjs(validationOcctImportOptions());
  const imported = occt.ReadStepFile(new TextEncoder().encode(boxWithBoreStep), null);
  if (!imported.success) throw new Error("The 100k validation STEP fixture could not be inspected.");
  const registry = buildStepFaceRegistry(imported.meshes ?? []);
  const contentBase64 = bytesToBase64(new TextEncoder().encode(boxWithBoreStep));
  const scenario = stepProofScenario(registry, { filename: "box-with-bore.step", contentBase64 });
  const artifact = meshOf(reader, boxWithBoreStep, {
    attribution: stepAttributionForRegistry(registry),
    ownMesher: { sizeMm: SCALE_MESH_SIZE_MM, minSizeMm: 0, maxNodes: BROWSER_SOLVE_LIMITS.maxDofs / 3 }
  });
  const dofs = artifact.nodes.coordinates.length;
  if (dofs < 90_000 || dofs > BROWSER_SOLVE_LIMITS.maxDofs) throw new Error(`Scale validation generated ${dofs} DOF outside the production band.`);
  const study = studyWithWasmMeshSummary({ study: scenario.study, artifact });
  const solveStartedAt = performance.now();
  const outcome = trySolveOpenFeaCoreStudy({ study, runId: "run-validation-100k", displayModel: scenario.displayModel });
  const solveMs = performance.now() - solveStartedAt;
  if (!outcome.ok) throw new Error(outcome.reason);
  const summary = structuralSummary(outcome.result.summary);
  const metrics: ValidationMetric[] = [
    { id: "dofs", label: "Degrees of freedom", value: dofs, units: "DOF" },
    { id: "reaction", label: "Reaction", value: summary.reactionForce, units: summary.reactionForceUnits, reference: STEP_PROOF_LOAD_NEWTONS, tolerancePercent: 0.1 },
    { id: "solve-time", label: "Solve time", value: solveMs / 1000, units: "s" }
  ];
  return result("scale-100k", measuredAt, startedAt, metrics, [
    `${artifact.metadata.nodeCount.toLocaleString()} Tet10 nodes`,
    `${artifact.metadata.elementCount.toLocaleString()} elements`,
    `Below the ${BROWSER_SOLVE_LIMITS.maxDofs.toLocaleString()} DOF limit`
  ]);
}

/** Fraction of the section size within which a node counts as on a flat face. */
const ON_FACE = 1e-6;
/** Fraction of the radius within which a node counts as on the wall of the hole. */
const HOLE_WALL_BAND = 0.02;
/** A sampled line shorter than this share of the section has missed part of the face. */
const FULL_SECTION = 0.95;

function requireFullSection(length: number, expected: number): void {
  if (!(length >= FULL_SECTION * expected)) throw new Error("The solved surface does not cover the section the reference stress is defined on.");
}

/** Axial stress (MPa) at each node of the solver surface. */
function surfaceStress(surfaceMesh: unknown, fields: readonly Pick<ResultField, "id" | "units">[]): { surface: SolverSurfaceMesh; axialStress: (node: number) => number } {
  const field = (fields as ReadonlyArray<Pick<ResultField, "id" | "units" | "tensorValues">>).find((candidate) => candidate.tensorValues?.length);
  if (!field?.tensorValues || field.units !== "MPa") throw new Error("The solve returned no surface stress tensor in MPa.");
  const tensor = field.tensorValues;
  return { surface: surfaceMesh as SolverSurfaceMesh, axialStress: (node) => tensor[node * 6]! };
}

const plateStudy = StudySchema.parse({
  id: "study-validation-plate",
  projectId: "project-validation",
  name: "Plate with hole validation",
  type: "static_stress",
  geometryScope: [],
  materialAssignments: [{ id: "mat-assignment", materialId: "mat-steel", selectionRef: "body", parameters: {}, status: "complete" }],
  namedSelections: [faceSelection("FS1", "face-fixed"), faceSelection("L1", "face-load")],
  contacts: [],
  constraints: [{ id: "constraint-fixed", type: "fixed", selectionRef: "FS1", parameters: {}, status: "complete" }],
  loads: [{ id: "load-tension", type: "force", selectionRef: "L1", parameters: { value: PLATE_FORCE_N, units: "N", direction: [1, 0, 0] }, status: "complete" }],
  meshSettings: { preset: "medium", status: "complete" },
  solverSettings: {}
});

const plateDisplayModel: DisplayModel = {
  id: "display-uploaded",
  name: "Validation plate with hole",
  bodyCount: 1,
  dimensions: { x: LENGTH_MM, y: WIDTH_MM, z: THICKNESS_MM, units: "mm" },
  faces: []
};

function faceSelection(id: string, faceId: string) {
  return { id, name: faceId, entityType: "face", geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: faceId, label: faceId }], fingerprint: faceId };
}

function result(
  benchmarkId: ValidationBenchmarkId,
  measuredAt: string,
  startedAt: number,
  metrics: ValidationMetric[],
  details: string[]
): ValidationBenchmarkResult {
  const passed = metrics.every((metric) => {
    if (metric.reference === undefined || metric.tolerancePercent === undefined) return Number.isFinite(metric.value);
    if (Math.abs(metric.reference) <= Number.EPSILON) return Math.abs(metric.value) <= Number.EPSILON;
    return (Math.abs(metric.value - metric.reference) / Math.abs(metric.reference)) * 100 <= metric.tolerancePercent;
  });
  return { benchmarkId, passed, measuredAt, durationMs: Math.round(performance.now() - startedAt), metrics, details };
}

function structuralSummary(summary: unknown): StructuralResultSummary {
  if (!summary || typeof summary !== "object" || typeof (summary as { maxStress?: unknown }).maxStress !== "number") {
    throw new Error("Expected structural validation results.");
  }
  return summary as StructuralResultSummary;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}
