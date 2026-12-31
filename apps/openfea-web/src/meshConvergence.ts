import { convergenceDisplacements, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, MeshConvergenceRecord, MeshConvergenceRung, Project, ResultField, ResultSummary, RunVariantRef, RunVariantResult, StructuralResultSummary, Study } from "@openfea/schema";
import { displayDirectionToSolverFrame } from "@openfea/core-adapter";
import { columnOfResult, drivenByImposedMotion, isNonlinearStudy, loadColumns, storedColumns } from "@openfea/study-core";
import { boundedStructuralMaxDofs } from "@openfea/solve-pipeline/limits";
import { isRefined } from "./meshConvergenceAnalysis";
import { solverUnitsToMm } from "./peakStressSite";
import { barycentricVector } from "./resultSelection";
import type { SolverSurfaceMesh } from "./projectFile";
import { setupFingerprint } from "./state/runInputs";

export const CONVERGENCE_PRESETS = ["coarse", "medium", "fine"] as const;
export const CONVERGENCE_DISPLACEMENT_THRESHOLD = 0.05;
export const CONVERGENCE_STRESS_THRESHOLD = 0.1;

type StaticStudy = Extract<Study, { type: "static_stress" }>;
type ConvergencePreset = (typeof CONVERGENCE_PRESETS)[number];
type RungStatistics = Pick<MeshConvergenceRung, "requestedPreset" | "actualNodeCount" | "actualElementCount" | "totalDofs" | "freeDofs" | "actualMeshSizeMm"> & {
  actualNodeCount: number;
  actualElementCount: number;
  totalDofs: number;
  freeDofs: number;
  actualMeshSizeMm: number;
};

export type ConvergenceMeshStatistics = {
  nodes: number;
  elements: number;
  totalDofs: number;
  freeDofs: number;
  actualMeshSizeMm: number;
};

export type PreparedConvergenceMesh = {
  study: StaticStudy;
  statistics: ConvergenceMeshStatistics;
};

export type ConvergenceSolveResult = {
  summary: ResultSummary;
  fields: ResultField[];
  variants?: RunVariantResult[];
  surfaceMesh?: unknown;
  artifacts?: Record<string, unknown>;
};

/** An optional extra measuring point, in millimetres in the solver frame. */
export type ConvergenceProbe = {
  point: [number, number, number];
  label?: string;
};

export type MeshConvergenceRunInput = ConvergenceSetup & {
  probe?: ConvergenceProbe;
  prepareMesh: (preset: ConvergencePreset, isolatedStudy: StaticStudy) => Promise<PreparedConvergenceMesh>;
  solve: (study: StaticStudy, preset: ConvergencePreset) => Promise<ConvergenceSolveResult>;
  maxDofs?: number;
  recordId?: string;
  now?: () => string;
  onProgress?: (preset: ConvergencePreset, phase: "mesh" | "solve" | "complete" | "failed" | "skipped") => void;
  /**
   * Cancels the ladder. An abort is not recorded as a failed rung: the run
   * rejects with an AbortError and no record is produced. Callers stop the
   * in-flight mesh or solve worker themselves when the signal fires.
   */
  signal?: AbortSignal;
};

/** True for the rejection `runStaticMeshConvergence` raises when its signal aborts. */
export function isConvergenceCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function throwIfConvergenceCancelled(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const error = new Error("The mesh check was stopped.");
  error.name = "AbortError";
  throw error;
}

export async function runStaticMeshConvergence(input: MeshConvergenceRunInput): Promise<MeshConvergenceRecord> {
  const now = input.now ?? (() => new Date().toISOString());
  const createdAt = now();
  const isolated = convergenceStudyForCase(input.study, input.caseId);
  const rungs: MeshConvergenceRung[] = [];
  const maxDofs = input.maxDofs ?? boundedStructuralMaxDofs(undefined, isNonlinearStudy(input.study) ? "factorization" : "multigrid");

  for (const preset of CONVERGENCE_PRESETS) {
    throwIfConvergenceCancelled(input.signal);
    input.onProgress?.(preset, "mesh");
    let prepared: PreparedConvergenceMesh;
    try {
      prepared = await input.prepareMesh(preset, {
        ...isolated,
        meshSettings: { preset, status: "not_started" }
      });
    } catch (error) {
      throwIfConvergenceCancelled(input.signal);
      rungs.push({ requestedPreset: preset, status: "failed", skipReason: errorMessage(error, "Mesh generation failed.") });
      input.onProgress?.(preset, "failed");
      continue;
    }

    const base = rungStatistics(preset, prepared.statistics);
    if (!base) {
      rungs.push({ requestedPreset: preset, status: "failed", skipReason: "The mesh has no usable counts of nodes and elements." });
      input.onProgress?.(preset, "failed");
      continue;
    }
    if (base.totalDofs > maxDofs) {
      rungs.push({
        ...base,
        status: "skipped",
        skipReason: `The mesh has ${(base.totalDofs / 3).toLocaleString()} nodes, more than the ${Math.floor(maxDofs / 3).toLocaleString()} that can be solved here.`
      });
      input.onProgress?.(preset, "skipped");
      continue;
    }

    throwIfConvergenceCancelled(input.signal);
    input.onProgress?.(preset, "solve");
    try {
      const result = await input.solve(prepared.study, preset);
      rungs.push({ ...base, status: "complete", ...convergenceMetrics(result, input.probe) });
      input.onProgress?.(preset, "complete");
    } catch (error) {
      throwIfConvergenceCancelled(input.signal);
      rungs.push({ ...base, status: "failed", skipReason: errorMessage(error, "The mesh could not be solved.") });
      input.onProgress?.(preset, "failed");
    }
  }

  throwIfConvergenceCancelled(input.signal);
  const classification = classifyConvergenceRungs(rungs);
  return {
    id: input.recordId ?? convergenceRecordId(),
    studyId: input.study.id,
    caseId: input.caseId,
    createdAt,
    completedAt: now(),
    ...(input.probe ? { probe: { ...input.probe, source: "explicit" as const, coordinateSpace: "solver" as const, units: "mm" as const } } : {}),
    setupFingerprint: convergenceSetupFingerprint(input),
    rungs,
    classification: classification.classification,
    ...(classification.lastStepChanges ? { lastStepChanges: classification.lastStepChanges } : {})
  };
}

export function convergenceStudyForCase(study: StaticStudy, caseId: string): StaticStudy {
  const selected = loadColumns(study).find(({ id }) => id === caseId);
  if (!selected) throw new Error(`The load case ${caseId} is not in this study.`);
  const loads = study.loads.filter(({ id }) => selected.factors.has(id));
  if (!loads.length && !drivenByImposedMotion(study)) throw new Error(`${selected.name} has no loads, so there is nothing to check.`);
  return {
    ...study,
    loads,
    ...storedColumns(loads, [{ ...selected, enabled: true }]),
    meshSettings: { preset: "coarse", status: "not_started" },
    runs: []
  };
}

/** One static load case, and the parts of the project its answer depends on. */
export interface ConvergenceSetup {
  project: Pick<Project, "customMaterials" | "geometryFiles" | "studies">;
  study: StaticStudy;
  caseId: string;
  displayModel?: Pick<DisplayModel, "coreCloudGeometry"> | null;
}

/**
 * Digest of what a ladder solved: every input of a run of its load case but the
 * mesh, which the ladder chooses itself. A result with another digest is not
 * covered by the ladder's verdict.
 */
export function convergenceSetupFingerprint({ project, study, caseId, displayModel }: ConvergenceSetup): string {
  // The loads and their factors say it all: neither the name of the case nor how it is stored matters.
  const isolated = convergenceStudyForCase(study, caseId);
  const { factors } = loadColumns(isolated)[0]!;
  const loads = isolated.loads.map((load) => (factors.get(load.id) === 1 ? load : { ...load, parameters: { ...load.parameters, factor: factors.get(load.id) } }));
  return setupFingerprint(project, { ...isolated, loads, loadCases: [], loadCombinations: [] }, displayModel);
}

/**
 * The load case a result answers for. An envelope has none; a result that
 * does not say which it is has the study's own, if there is only one.
 */
export function solvedLoadCaseId(study: StaticStudy, variant: Pick<RunVariantRef, "id" | "caseId" | "combinationId"> | undefined): string | undefined {
  const columns = loadColumns(study);
  if (variant) return columnOfResult(columns, variant)?.id ?? variant.caseId ?? variant.combinationId;
  const enabled = columns.filter((column) => column.enabled);
  return enabled.length === 1 ? enabled[0]!.id : undefined;
}

/** Shown with a ladder that came with a project file. */
export const CHECK_FROM_FILE_NOTE = "This mesh check came with a project file. Run it again to confirm it.";

/**
 * The newest ladder that solved the setup the case has now, or else its newest
 * one. An undo keeps later ladders, so the newest need not be the one that fits.
 */
export function convergenceRecordForCase({ project, study, caseId, displayModel }: ConvergenceSetup & { project: Pick<Project, "convergenceRecords"> }): { record: MeshConvergenceRecord; current: boolean } | null {
  const records = project.convergenceRecords?.filter((candidate) => candidate.studyId === study.id && candidate.caseId === caseId) ?? [];
  const newest = records.at(-1);
  if (!newest) return null;
  try {
    const fingerprint = convergenceSetupFingerprint({ project, study, caseId, displayModel });
    const fitting = records.findLast((record) => record.setupFingerprint === fingerprint);
    return { record: fitting ?? newest, current: fitting !== undefined };
  } catch {
    // The case they solved has since been removed or emptied.
    return { record: newest, current: false };
  }
}

export type SolverFrameExtents = { min: [number, number, number]; max: [number, number, number] };

/**
 * Range of solver-frame coordinates a probe can take, in millimetres. Read from
 * the generated mesh and its declared units, or from a block's own dimensions;
 * null when neither exists yet.
 */
export function solverFrameExtentsMm(study: Study, displayModel: DisplayModel): SolverFrameExtents | null {
  const artifacts = study.meshSettings.summary?.artifacts as { actualCoreModel?: { model?: unknown } } | undefined;
  const model = artifacts?.actualCoreModel?.model as { nodes?: { coordinates?: ArrayLike<number> }; coordinateSystem?: { solverUnits?: "m-N-s-Pa" | "mm-N-s-MPa" } } | undefined;
  const coordinates = model?.nodes?.coordinates;
  const units = model?.coordinateSystem?.solverUnits;
  if (coordinates?.length && units) {
    const toMm = solverUnitsToMm(units);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let index = 0; index < coordinates.length; index += 1) {
      const axis = index % 3;
      min[axis] = Math.min(min[axis]!, coordinates[index]! * toMm);
      max[axis] = Math.max(max[axis]!, coordinates[index]! * toMm);
    }
    return { min, max };
  }
  const { dimensions } = displayModel;
  if (!dimensions || displayModel.coreCloudGeometry?.kind !== "structured_block") return null;
  const toMm = dimensions.units === "m" ? 1000 : 1;
  const extent = displayDirectionToSolverFrame([dimensions.x * toMm, dimensions.y * toMm, dimensions.z * toMm], displayModel);
  return { min: [0, 0, 0], max: [Math.abs(extent[0]), Math.abs(extent[1]), Math.abs(extent[2])] };
}

export function classifyConvergenceRungs(rungs: readonly MeshConvergenceRung[]): Pick<MeshConvergenceRecord, "classification" | "lastStepChanges"> {
  const complete = rungs.filter((rung): rung is MeshConvergenceRung & Required<Pick<MeshConvergenceRung, "totalDofs" | "rawElementPeakVonMises">> =>
    rung.status === "complete"
      && finiteNonnegative(rung.rawElementPeakVonMises)
      && finitePositive(rung.totalDofs)
  );
  const displacements = convergenceDisplacements(complete);
  if (complete.length !== 3 || !displacements || complete.some((rung, index) => index > 0 && rung.totalDofs <= complete[index - 1]!.totalDofs)) {
    return { classification: "inconclusive" };
  }
  const medium = complete[1]!;
  const fine = complete[2]!;
  const lastStepChanges = {
    displacement: symmetricRelativeChange(displacements[1]!, displacements[2]!),
    stress: symmetricRelativeChange(medium.rawElementPeakVonMises, fine.rawElementPeakVonMises)
  };
  return {
    classification: lastStepChanges.displacement <= CONVERGENCE_DISPLACEMENT_THRESHOLD + 1e-12
      && lastStepChanges.stress <= CONVERGENCE_STRESS_THRESHOLD + 1e-12
      ? "apparent_convergence"
      : "unconverged",
    lastStepChanges
  };
}

export type MappedSurfaceProbe = {
  surfaceMeshId: string;
  triangle: [number, number, number];
  barycentric: [number, number, number];
  /** Nearest surface point, distance and tolerance in millimetres. */
  pointMm: [number, number, number];
  distanceMm: number;
  toleranceMm: number;
};

/**
 * A typed coordinate rarely lies exactly on a meshed curved face, so a probe
 * snaps to the surface within this fraction of the part's diagonal.
 */
const PROBE_SNAP_FRACTION = 0.01;

/** Nearest solver-surface point to a probe given in millimetres; `meshUnitMm` is the mesh's declared length unit. */
export function nearestSurfacePoint(
  pointMm: [number, number, number],
  surfaceMesh: SolverSurfaceMesh,
  meshUnitMm: number
): MappedSurfaceProbe | null {
  if (!finiteVec3(pointMm) || !surfaceMesh.nodes.length || !surfaceMesh.triangles.length) return null;
  const diagonal = surfaceDiagonal(surfaceMesh.nodes);
  if (!Number.isFinite(diagonal) || diagonal <= 0) return null;
  const point = scaled(pointMm, 1 / meshUnitMm);
  let best: { triangle: [number, number, number]; barycentric: [number, number, number]; point: [number, number, number]; distanceSquared: number } | undefined;
  for (const triangle of surfaceMesh.triangles) {
    const a = surfaceMesh.nodes[triangle[0]];
    const b = surfaceMesh.nodes[triangle[1]];
    const c = surfaceMesh.nodes[triangle[2]];
    if (!a || !b || !c) continue;
    const closest = closestPointOnTriangle(point, a, b, c);
    if (!closest || (best && closest.distanceSquared >= best.distanceSquared)) continue;
    best = { triangle, ...closest };
  }
  if (!best) return null;
  return {
    surfaceMeshId: surfaceMesh.id,
    triangle: best.triangle,
    barycentric: best.barycentric,
    pointMm: scaled(best.point, meshUnitMm),
    distanceMm: Math.sqrt(best.distanceSquared) * meshUnitMm,
    toleranceMm: diagonal * PROBE_SNAP_FRACTION * meshUnitMm
  };
}

type ConvergenceMetrics = Pick<MeshConvergenceRung, "rawElementPeakVonMises" | "stressUnits" | "maxDisplacement" | "displacementUnits" | "elementType" | "peakStressSite" | "regions" | "probeDisplacement" | "probeSkipReason">;

/** The study that was solved has the one load case. */
function convergenceMetrics(result: ConvergenceSolveResult, probe: ConvergenceProbe | undefined): ConvergenceMetrics {
  const variant = result.variants?.[0];
  const summary = variant?.summary ?? result.summary;
  if (!isStructuralResultSummary(summary)) throw new Error("The run gave no stress results.");
  // The same peaks the result panel and report print, so a ladder always answers
  // the question of whether those numbers can be trusted.
  if (!finiteNonnegative(summary.maxDisplacement) || !finiteNonnegative(summary.maxStress)) {
    throw new Error("The run gave no usable movement or stress.");
  }
  return { ...peakMetrics(summary), ...(probe ? probeMetrics(result, variant?.fields ?? result.fields, summary, probe) : {}) };
}

function peakMetrics({ maxStress, maxStressUnits, maxDisplacement, maxDisplacementUnits, solveRecord }: StructuralResultSummary): ConvergenceMetrics {
  const elementType = solveRecord?.mesh.elementType;
  const { peakSite: peakStressSite, regions } = solveRecord?.stress ?? {};
  return {
    rawElementPeakVonMises: maxStress,
    stressUnits: maxStressUnits,
    maxDisplacement,
    displacementUnits: maxDisplacementUnits,
    ...(elementType === "Tet4" || elementType === "Tet10" ? { elementType } : {}),
    ...(peakStressSite ? { peakStressSite } : {}),
    ...(regions ? { regions } : {})
  };
}

/** The three meshes a trend is read from. A run of the case finer than all of them goes on where the check ended, and takes the place of one that shows no trend beside the next. */
export function comparedMeshes(record: MeshConvergenceRecord, summary: StructuralResultSummary | undefined): MeshConvergenceRecord {
  const run = summary && runAsFinerMesh(record, summary);
  if (!run) return record;
  const [coarse, medium, fine] = record.rungs as [MeshConvergenceRung, MeshConvergenceRung, MeshConvergenceRung];
  return { ...record, rungs: [isRefined(medium, fine) ? medium : coarse, fine, run] };
}

/** A run of the case the check solved, as one more mesh after its finest. Undefined where the run is not finer. */
export function runAsFinerMesh({ rungs }: Pick<MeshConvergenceRecord, "rungs">, summary: StructuralResultSummary): MeshConvergenceRung | undefined {
  const finest = rungs.at(-1)!;
  const mesh = summary.solveRecord?.mesh;
  if (!mesh || finest.status !== "complete" || mesh.elementType !== finest.elementType) return undefined;
  const { nodes, elements, totalDofs, freeDofs } = mesh;
  const run: MeshConvergenceRung = { requestedPreset: finest.requestedPreset, status: "complete", actualNodeCount: nodes, actualElementCount: elements, totalDofs, freeDofs, ...peakMetrics(summary) };
  return isRefined(finest, run) ? run : undefined;
}

/** The probe is an extra: a point off the surface leaves a reason, not a failed rung. */
function probeMetrics(
  result: ConvergenceSolveResult,
  fields: readonly ResultField[],
  summary: StructuralResultSummary,
  probe: ConvergenceProbe
): Pick<MeshConvergenceRung, "probeDisplacement" | "probeSkipReason"> {
  const surfaceMesh = solverSurfaceMesh(result.surfaceMesh);
  const units = result.artifacts?.rawUnits;
  if (!surfaceMesh || (units !== "m-N-s-Pa" && units !== "mm-N-s-MPa")) {
    return { probeSkipReason: "The run did not store its surface and length unit, so the tracked point could not be read." };
  }
  const mapped = nearestSurfacePoint(probe.point, surfaceMesh, solverUnitsToMm(units));
  if (!mapped) return { probeSkipReason: "The surface of the mesh is not usable, so the tracked point could not be read." };
  if (mapped.distanceMm > mapped.toleranceMm) {
    return { probeSkipReason: `The tracked point is ${mapped.distanceMm.toFixed(2)} mm from the surface of the part. Place it within ${mapped.toleranceMm.toFixed(2)} mm.` };
  }
  const displacement = fields.find((field) => field.type === "displacement"
    && field.location === "node"
    && field.surfaceMeshRef === surfaceMesh.id
    && field.vectors?.length === surfaceMesh.nodes.length);
  const vector = displacement?.vectors ? barycentricVector(displacement.vectors, mapped.triangle, mapped.barycentric) : undefined;
  if (!vector || displacement?.units !== summary.maxDisplacementUnits) {
    return { probeSkipReason: "The run gave no movement on the surface, so the tracked point could not be read." };
  }
  return { probeDisplacement: Math.hypot(vector[0], vector[1], vector[2]) };
}

function scaled(point: [number, number, number], factor: number): [number, number, number] {
  return [point[0] * factor, point[1] * factor, point[2] * factor];
}

function rungStatistics(preset: ConvergencePreset, statistics: ConvergenceMeshStatistics): RungStatistics | null {
  if (!finitePositive(statistics.nodes)
    || !finitePositive(statistics.elements)
    || !finitePositive(statistics.totalDofs)
    || !finiteNonnegative(statistics.freeDofs)
    || statistics.freeDofs > statistics.totalDofs
    || !finitePositive(statistics.actualMeshSizeMm)) return null;
  return {
    requestedPreset: preset,
    actualNodeCount: Math.round(statistics.nodes),
    actualElementCount: Math.round(statistics.elements),
    totalDofs: Math.round(statistics.totalDofs),
    freeDofs: Math.round(statistics.freeDofs),
    actualMeshSizeMm: statistics.actualMeshSizeMm
  };
}

function solverSurfaceMesh(value: unknown): SolverSurfaceMesh | null {
  if (!value || typeof value !== "object") return null;
  const mesh = value as Partial<SolverSurfaceMesh>;
  if (typeof mesh.id !== "string" || !Array.isArray(mesh.nodes) || !Array.isArray(mesh.triangles)) return null;
  return mesh as SolverSurfaceMesh;
}

function closestPointOnTriangle(
  point: [number, number, number],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number]
): { barycentric: [number, number, number]; point: [number, number, number]; distanceSquared: number } | null {
  const ab = subtract(b, a);
  const ac = subtract(c, a);
  const bc = subtract(c, b);
  const areaSquared = squaredNorm(cross(ab, ac));
  const edgeScaleSquared = Math.max(squaredNorm(ab), squaredNorm(ac), squaredNorm(bc));
  if (!Number.isFinite(areaSquared) || edgeScaleSquared <= 0 || areaSquared <= edgeScaleSquared * edgeScaleSquared * 1e-24) return null;
  const ap = subtract(point, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  let barycentric: [number, number, number];
  if (d1 <= 0 && d2 <= 0) barycentric = [1, 0, 0];
  else {
    const bp = subtract(point, b);
    const d3 = dot(ab, bp);
    const d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) barycentric = [0, 1, 0];
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        barycentric = [1 - v, v, 0];
      } else {
        const cp = subtract(point, c);
        const d5 = dot(ab, cp);
        const d6 = dot(ac, cp);
        if (d6 >= 0 && d5 <= d6) barycentric = [0, 0, 1];
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const w = d2 / (d2 - d6);
            barycentric = [1 - w, 0, w];
          } else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
              barycentric = [0, 1 - w, w];
            } else {
              const denominator = va + vb + vc;
              if (!Number.isFinite(denominator) || Math.abs(denominator) <= Number.EPSILON * edgeScaleSquared * edgeScaleSquared) return null;
              const inverse = 1 / denominator;
              const v = vb * inverse;
              const w = vc * inverse;
              barycentric = [1 - v - w, v, w];
            }
          }
        }
      }
    }
  }
  const closest: [number, number, number] = [
    a[0] * barycentric[0] + b[0] * barycentric[1] + c[0] * barycentric[2],
    a[1] * barycentric[0] + b[1] * barycentric[1] + c[1] * barycentric[2],
    a[2] * barycentric[0] + b[2] * barycentric[1] + c[2] * barycentric[2]
  ];
  return { barycentric, point: closest, distanceSquared: squaredNorm(subtract(point, closest)) };
}

function surfaceDiagonal(nodes: ArrayLike<[number, number, number]>): number {
  const min = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const max = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const node of Array.from(nodes)) {
    if (!finiteVec3(node)) continue;
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, node[axis]!);
      max[axis] = Math.max(max[axis]!, node[axis]!);
    }
  }
  return Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!);
}

function symmetricRelativeChange(previous: number, current: number): number {
  const scale = Math.max(Math.abs(previous), Math.abs(current));
  return scale <= Number.MIN_VALUE ? 0 : Math.abs(current - previous) / scale;
}

function finiteVec3(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) return null;
  return [value[0] as number, value[1] as number, value[2] as number];
}

function finitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function finiteNonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function subtract(left: [number, number, number], right: [number, number, number]): [number, number, number] {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

function dot(left: [number, number, number], right: [number, number, number]): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function cross(left: [number, number, number], right: [number, number, number]): [number, number, number] {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0]
  ];
}

function squaredNorm(value: [number, number, number]): number {
  return dot(value, value);
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function convergenceRecordId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? `convergence-${crypto.randomUUID()}`
    : `convergence-${Date.now().toString(36)}`;
}
