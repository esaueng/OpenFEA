import { computeTetMeshQuality, type OpenFEAModelJson, type SolverSurfaceMesh } from "@openfea/core";
import { isModalResultSummary, isStructuralResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { CustomMaterial, DisplayModel, ResultField, ResultSummary, RunVariantResult, SolveRecord, Study } from "@openfea/schema";
import { locatePeakStress, peakStressNode } from "./peakStressSite";
import { buildOpenFeaCoreModelForStudy } from "./workers/openfeaCoreSolve";
import type { LocalSolveResult } from "./workers/performanceProtocol";

export interface SolveRecordInput {
  study: Study;
  displayModel?: DisplayModel;
  customMaterials?: readonly CustomMaterial[];
}

type SolverEntry = Record<string, unknown>;

export interface SolveRecorder {
  /** Stamps a case that is saved on its own while the solve proceeds. */
  variant(variant: RunVariantResult, surfaceMesh: unknown, diagnostics: readonly unknown[] | undefined): RunVariantResult;
  /** Stamps every summary of the finished solve. */
  result(result: LocalSolveResult, timing: { solvedAt: string; solveMs: number }): LocalSolveResult;
}

/**
 * Attaches to each summary what the solve measured about itself. The Core model
 * is rebuilt once, from the same inputs the adapter solved, because the result
 * does not carry it.
 */
export function createSolveRecorder(input: SolveRecordInput): SolveRecorder {
  let model: OpenFEAModelJson | undefined;
  const context = (surfaceMesh: unknown, diagnostics: readonly unknown[] | undefined): RecordContext => ({
    model: model ??= buildOpenFeaCoreModelForStudy(input.study, input.displayModel, input.customMaterials).model,
    surfaceMesh: surfaceMesh as SolverSurfaceMesh | undefined,
    entries: (diagnostics ?? []).filter((entry): entry is SolverEntry => Boolean(entry) && typeof entry === "object"),
    study: input.study
  });
  return {
    variant: (variant, surfaceMesh, diagnostics) => stampVariant(variant, context(surfaceMesh, diagnostics)),
    result: (result, timing) => {
      const shared = { ...context(result.surfaceMesh, result.diagnostics), timing };
      return {
        ...result,
        summary: stampSummary(result.summary, result.fields, shared),
        ...(result.variants ? { variants: result.variants.map((variant) => stampVariant(variant, shared)) } : {})
      };
    }
  };
}

type RecordContext = {
  model: OpenFEAModelJson;
  surfaceMesh?: SolverSurfaceMesh;
  entries: SolverEntry[];
  study: Study;
  timing?: { solvedAt: string; solveMs: number };
};

function stampVariant(variant: RunVariantResult, context: RecordContext): RunVariantResult {
  return { ...variant, summary: stampSummary(variant.summary, variant.fields, context) };
}

function stampSummary(summary: ResultSummary, fields: readonly ResultField[], context: RecordContext): ResultSummary {
  const { entries, timing } = context;
  const stress = isStructuralResultSummary(summary) ? stressRecord(summary, fields, context) : undefined;
  const fundamentalFrequencyHz = firstPositive(entries.map((entry) => numberAt(entry.rayleighCalibration, "fundamentalFrequencyHz")));
  const solveRecord: SolveRecord = {
    version: 1,
    ...(timing ? { solvedAt: timing.solvedAt, solveMs: timing.solveMs } : {}),
    mesh: meshRecord(context, summary),
    equations: equationRecord(summary, entries),
    ...(stress ? { stress } : {}),
    ...(fundamentalFrequencyHz !== undefined ? { fundamentalFrequencyHz } : {})
  };
  return { ...summary, solveRecord };
}

function meshRecord({ model, entries, study }: RecordContext, summary: ResultSummary): SolveRecord["mesh"] {
  const types = new Set(model.elementBlocks.map((block) => block.type));
  const only = types.size === 1 ? [...types][0]! : "mixed" as const;
  const sourceNodes = model.nodes.coordinates.length / 3;
  const elements = model.elementBlocks.reduce((total, block) => total + block.connectivity.length / (block.type === "Tet10" ? 10 : 4), 0);
  const elementSizeMm = finiteAtLeast(study.meshSettings.summary?.density?.actualMeshSizeMm, Number.MIN_VALUE);
  // Counts and order of the mesh that was solved: large quadratic modal models are
  // solved on their corner nodes, and heat conduction has one unknown per node.
  const projection = summary.diagnostics?.find((diagnostic) => diagnostic.meshProjection)?.meshProjection;
  const solved = entries.find((entry) => typeof entry.dofs === "number" && typeof entry.freeDofs === "number");
  const totalDofs = projection?.solveDofs
    ?? finiteAtLeast(solved?.dofs, 1)
    ?? (isThermalResultSummary(summary) ? sourceNodes : sourceNodes * 3);
  const freeDofs = finiteAtLeast(solved?.freeDofs, 0) ?? totalDofs;
  const flaggedElements = flaggedElementCount(model, study);
  return {
    elementType: projection ? projection.solveElementOrder : only,
    nodes: projection ? totalDofs / 3 : sourceNodes,
    elements,
    totalDofs,
    freeDofs: Math.min(freeDofs, totalDofs),
    ...(elementSizeMm !== undefined ? { elementSizeMm } : {}),
    preset: study.meshSettings.preset,
    ...(flaggedElements !== undefined ? { flaggedElements } : {})
  };
}

function flaggedElementCount(model: OpenFEAModelJson, study: Study): number | undefined {
  const measured = study.meshSettings.summary?.qualityMetrics;
  if (measured) return measured.flagged.any;
  let flagged = 0;
  for (const block of model.elementBlocks) {
    const quality = computeTetMeshQuality({ coordinates: model.nodes.coordinates, connectivity: block.connectivity, elementType: block.type });
    if (!quality) return undefined;
    flagged += quality.flagged.any;
  }
  return flagged;
}

const BACKWARD_ERROR_KEYS = ["backwardError", "relativeBackwardError"] as const;
const RESIDUAL_KEYS = ["trueRelativeResidual", "relativeResidual"] as const;

function equationRecord(summary: ResultSummary, entries: readonly SolverEntry[]): SolveRecord["equations"] {
  if (isModalResultSummary(summary)) {
    return summary.modes.length ? { residual: Math.max(...summary.modes.map((mode) => mode.scaledResidual)), residualKind: "relative_residual" } : {};
  }
  const worst = (keys: readonly string[]) => largest(entries.map((entry) => firstFinite(keys.map((key) => entry[key]))));
  const backwardError = worst(BACKWARD_ERROR_KEYS);
  const residual = backwardError ?? largest([worst(RESIDUAL_KEYS), ...entries.flatMap((entry) => rows(entry.convergence).map((row) => finiteAtLeast(row.relativeResidual, 0)))]);
  const equilibriumError = isThermalResultSummary(summary)
    ? summary.energyBalanceRelativeError
    : largest(entries.flatMap((entry) => Array.isArray(entry.reactionBalance)
      ? rows(entry.reactionBalance).map((row) => finiteAtLeast(row.relativeImbalance, 0))
      : [numberAt(entry.reactionBalance, "relativeError")]));
  return {
    ...(residual !== undefined ? { residual, residualKind: backwardError !== undefined ? "backward_error" as const : "relative_residual" as const } : {}),
    ...(equilibriumError !== undefined ? { equilibriumError } : {})
  };
}

function stressRecord(
  summary: Extract<ResultSummary, { maxStress: number }>,
  fields: readonly ResultField[],
  { model, surfaceMesh, entries }: RecordContext
): SolveRecord["stress"] {
  // Transient peaks are over time, so the surface field to compare with is the
  // frame that reaches the highest recovered stress.
  const nodal = fields
    .filter((field) => field.type === "stress" && field.location === "node" && (field.component === undefined || field.component === "von_mises"))
    .reduce<ResultField | undefined>((best, field) => (!best || field.max > best.max ? field : best), undefined);
  // A solver that reports peak locations omits one that is inside the part. One
  // that never reports them gets the node with the highest recovered stress.
  const peakIndex = summary.peakLocations ? peakStressNode(model, surfaceMesh, summary.peakLocations.stress, nodal?.values) : indexOfLargest(nodal?.values);
  const located = surfaceMesh && peakIndex !== undefined ? locatePeakStress(model, surfaceMesh, peakIndex) : null;
  const nodalAverageAtPeak = peakIndex !== undefined ? finiteAtLeast(nodal?.values[peakIndex], 0) : undefined;
  const energyNormError = energyNormErrorOf(summary, entries);
  return {
    elementPeak: Math.abs(summary.maxStress),
    ...(nodalAverageAtPeak !== undefined ? { nodalAverageAtPeak } : {}),
    ...(energyNormError !== undefined ? { energyNormError } : {}),
    ...(located ? {
      peakPointMm: located.pointMm,
      peakSite: located.site,
      ...(located.distanceToSupportMm !== undefined ? { distanceToSupportMm: located.distanceToSupportMm } : {})
    } : {})
  };
}

/**
 * The energy-norm error estimate is an optional solver diagnostic. It is taken
 * only from a field that names both the energy norm and that it is relative.
 */
function energyNormErrorOf(summary: ResultSummary, entries: readonly SolverEntry[]): number | undefined {
  const sources: unknown[] = [summary, ...entries];
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    const record = source as SolverEntry;
    for (const holder of [record, record.errorEstimate, record.discretizationError]) {
      const value = firstFinite([
        numberAt(holder, "relativeEnergyNormError"),
        numberAt(holder, "energyNormRelativeError"),
        numberAt(holder, "relativeEnergyError")
      ]);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

function indexOfLargest(values: ArrayLike<number> | undefined): number | undefined {
  let best: number | undefined;
  for (let index = 0; index < (values?.length ?? 0); index += 1) {
    if (best === undefined || values![index]! > values![best]!) best = index;
  }
  return best;
}

function rows(value: unknown): SolverEntry[] {
  return Array.isArray(value) ? value.filter((row): row is SolverEntry => Boolean(row) && typeof row === "object") : [];
}

function numberAt(value: unknown, key: string): number | undefined {
  return value && typeof value === "object" ? finiteAtLeast((value as SolverEntry)[key], 0) : undefined;
}

function finiteAtLeast(value: unknown, minimum: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum ? value : undefined;
}

function firstFinite(values: readonly unknown[]): number | undefined {
  for (const value of values) {
    const finite = finiteAtLeast(value, 0);
    if (finite !== undefined) return finite;
  }
  return undefined;
}

function firstPositive(values: readonly (number | undefined)[]): number | undefined {
  return values.find((value) => value !== undefined && value > 0);
}

function largest(values: readonly (number | undefined)[]): number | undefined {
  const finite = values.filter((value): value is number => value !== undefined);
  return finite.length ? Math.max(...finite) : undefined;
}
