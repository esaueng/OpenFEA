import { finiteExtrema } from "@openfea/core";
import { isModeShapeResultSummary, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, ResultField, ResultSummary, RunVariantRef, Study } from "@openfea/schema";
import { meshSettingsWithoutMesh } from "./meshLocalSizing";
import type { LocalResultBundle, SolverSurfaceMesh } from "./projectFile";
import { openingResultFrameIndex, withDerivedSurfaceSafetyFactorFields } from "./resultFields";
import { stressComponentForField } from "./resultSelection";
import { resultDataFromBundle, type ResultData } from "./state/resultSession";
import { setupFingerprint, thermalStudiesRead, withoutFileContents } from "./state/runInputs";

/**
 * What stays of a finished run for comparing it later: its figures with the setup
 * they are judged by, and as long as there is room its picture. The picture is the
 * solved surface with the values drawn on it, without anything inside the part.
 */
export interface RunCopy {
  version: 1;
  runId: string;
  /** Milliseconds since the epoch. */
  savedAt: number;
  /** As it was solved, without its mesh. Later edits do not change what the run is judged by. */
  study: Study;
  /** With the thermal studies whose temperatures the run took. */
  project: Pick<Project, "customMaterials" | "geometryFiles" | "studies">;
  displayModel: DisplayModel;
  setupFingerprint: string;
  solverMeshSummary?: LocalResultBundle["solverMeshSummary"];
  cases: RunCopyCase[];
}

/** A load case, a combination or the envelope. A run without them has one with an empty id and no kind. */
export interface RunCopyCase extends Omit<RunVariantRef, "kind" | "persistedSeparately"> {
  kind?: RunVariantRef["kind"];
  summary: ResultSummary;
}

/**
 * The picture is stored in single precision, about 7 digits. That is more than a
 * color or a drawn point shows, but no figure in words is taken from it.
 */
export interface PackedSurface extends Omit<SolverSurfaceMesh, "nodes" | "triangles" | "nodeMap" | "volumeNodeCount" | "distancesMm"> {
  nodes: Float32Array;
  triangles: Uint32Array;
  distancesMm?: { corner?: Float32Array; held_edge?: Float32Array };
}

export interface PackedCasePicture {
  fields: Array<Omit<ResultField, "values" | "tensorValues" | "vectors" | "samples"> & { values?: Float32Array; vectors?: Float32Array }>;
}

type SolvedCase = Pick<RunCopyCase, "summary"> & { fields: ResultField[] };

export interface RunToCopy {
  runId: string;
  project: Project;
  study: Study;
  displayModel: DisplayModel;
}

export function createRunCopy({ runId, project, study, displayModel }: RunToCopy, cases: RunCopyCase[], solverMeshSummary: RunCopy["solverMeshSummary"]): RunCopy {
  const model = withoutFileContents(project, displayModel);
  return {
    version: 1,
    runId,
    savedAt: Date.now(),
    study: withoutMesh(study),
    project: { customMaterials: project.customMaterials, geometryFiles: model.geometryFiles, studies: thermalStudiesRead(project, study).map(withoutMesh) },
    displayModel: model.displayModel,
    setupFingerprint: setupFingerprint(project, study, displayModel),
    ...(solverMeshSummary ? { solverMeshSummary } : {}),
    cases
  };
}

function withoutMesh(study: Study): Study {
  return { ...study, runs: [], meshSettings: meshSettingsWithoutMesh(study.meshSettings) };
}

export function packSurface({ nodes, triangles, distancesMm, nodeMap: _nodeMap, volumeNodeCount: _volumeNodeCount, ...surface }: SolverSurfaceMesh): PackedSurface {
  return {
    ...surface,
    nodes: flat(nodes, Float32Array),
    triangles: flat(triangles, Uint32Array),
    ...(distancesMm ? { distancesMm: Object.fromEntries(Object.entries(distancesMm).map(([place, values]) => [place, Float32Array.from(values)])) } : {})
  };
}

/** Null where the case has nothing to draw on this surface. */
export function packCasePicture(solved: SolvedCase, surfaceMesh: SolverSurfaceMesh): PackedCasePicture | null {
  const fields = drawnFields(solved, surfaceMesh);
  if (!fields.length) return null;
  return {
    fields: fields.map(({ values, vectors, tensorValues: _tensorValues, samples: _samples, frameIndex, ...field }) => ({
      ...field,
      // One of a run over time can hold the range of the whole run.
      ...(frameIndex === undefined ? {} : finiteExtrema(values)),
      ...(vectors ? { vectors: flat(vectors, Float32Array) } : { values: Float32Array.from(values) })
    }))
  };
}

/** The values of a run over time are those of its highest stress, and of the shapes of a mode analysis only the first is kept. */
function drawnFields({ summary, fields }: SolvedCase, { id, nodes }: SolverSurfaceMesh): ResultField[] {
  const frameIndex = isStructuralResultSummary(summary) && summary.transient ? openingResultFrameIndex(summary, fields) : undefined;
  const modeIndex = isModeShapeResultSummary(summary) ? summary.modes[0]?.modeIndex : undefined;
  const onSurface = fields.filter((field) => field.location === "node" && field.surfaceMeshRef === id && field.values.length === nodes.length
    && (frameIndex === undefined || field.frameIndex === frameIndex) && field.modeIndex === modeIndex);
  const drawn = onSurface.filter((field) => field.type === "displacement" || field.type === "mode_shape" || field.type === "temperature" || (field.type === "stress" && stressComponentForField(field) === "von_mises"));
  const factors = onSurface.filter(({ type }) => type === "safety_factor");
  return followsFromStress(factors, summary, drawn) ? drawn : [...drawn, ...factors];
}

/** The safety factor of a part of one material is its strength over the stress, which reading a result works out by itself. */
function followsFromStress([factor]: ResultField[], summary: ResultSummary, drawn: ResultField[]): boolean {
  if (!factor) return true;
  const derived = withDerivedSurfaceSafetyFactorFields({ summary, fields: drawn }).find(({ type }) => type === "safety_factor");
  return derived !== undefined && factor.values.every((value, index) => Math.abs(value - derived.values[index]!) <= 1e-6 * Math.abs(value));
}

/** Bytes a picture takes in storage. The little beside its arrays does not count. */
export function pictureBytes(picture: PackedSurface | PackedCasePicture): number {
  const arrays = "fields" in picture
    ? picture.fields.flatMap(({ values, vectors }) => [values, vectors])
    : [picture.nodes, picture.triangles, picture.distancesMm?.corner, picture.distancesMm?.held_edge];
  return arrays.reduce((sum, array) => sum + (array?.byteLength ?? 0), 0);
}

/** A kept case as the viewer takes results. */
export function resultDataOfPicture({ solverMeshSummary }: RunCopy, { id, summary }: RunCopyCase, surface: PackedSurface, { fields }: PackedCasePicture): ResultData {
  const { nodes, triangles, distancesMm, ...mesh } = surface;
  return resultDataFromBundle({
    summary,
    solverMeshSummary,
    activeVariantId: id,
    surfaceMesh: {
      ...mesh,
      nodes: triples(nodes),
      triangles: triples(triangles),
      ...(distancesMm ? { distancesMm: Object.fromEntries(Object.entries(distancesMm).map(([place, values]) => [place, Array.from(values)])) } : {})
    },
    fields: fields.map(({ values, vectors, ...field }): ResultField => {
      const directions = vectors && triples(vectors);
      return { ...field, values: directions ? directions.map((vector) => Math.hypot(...vector)) : Array.from(values!), ...(directions ? { vectors: directions } : {}) };
    })
  });
}

type Triple = [number, number, number];

function flat<Packed extends Float32Array | Uint32Array>(items: readonly Triple[], Packed: new (length: number) => Packed): Packed {
  const packed = new Packed(items.length * 3);
  items.forEach((item, index) => packed.set(item, index * 3));
  return packed;
}

function triples(packed: Float32Array | Uint32Array): Triple[] {
  return Array.from({ length: packed.length / 3 }, (_, index) => [packed[index * 3]!, packed[index * 3 + 1]!, packed[index * 3 + 2]!]);
}
