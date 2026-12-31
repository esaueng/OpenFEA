import { computeTetMeshQuality, type CoreElementPeaks, type OpenFEAModelJson, type SolverSurfaceMesh } from "@openfea/core";
import { bodyIdFromElementBlockName, bodyLabelForId, materialAssignmentForBody, resolveMaterial } from "@openfea/materials";
import { isModeShapeResultSummary, isStructuralResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { CustomMaterial, DisplayModel, PlasticStrainRegions, ResultField, ResultSummary, RunVariantResult, SolveRecord, StressRegions, Study } from "@openfea/schema";
import { moreLoaded, peakStressNode } from "./peakStressSite";
import { worstSavedMoment } from "./resultFields";
import { distancesOnSurface, locatePeakStress, mapStressRegions, regionPeaks, strainPeaks, type StressRegionMap } from "./stressRegions";
import { buildOpenFeaCoreModelForStudy } from "@openfea/core-adapter";
import type { LocalSolveResult } from "./workers/performanceProtocol";

export interface SolveRecordInput {
  study: Study;
  displayModel?: DisplayModel;
  customMaterials?: readonly CustomMaterial[];
}

type SolverEntry = Record<string, unknown>;

/** What a solve hands over next to its summaries and fields. */
type SolvedExtras = { surfaceMesh?: unknown; diagnostics?: readonly unknown[] };

export interface SolveRecorder {
  /** Stamps a case that is saved on its own while the solve proceeds. */
  variant(variant: RunVariantResult, solved: SolvedExtras & { elementPeaks?: CoreElementPeaks }): RunVariantResult;
  /** Stamps every summary of the finished solve. The element values stop here: they are only needed to tell places apart. */
  result(result: LocalSolveResult & SolvedExtras & { elementPeaks?: Record<string, CoreElementPeaks> }, timing: { solvedAt: string; solveMs: number }): LocalSolveResult;
}

/**
 * Attaches to each summary what the solve measured about itself. The Core model
 * is rebuilt once, from the same inputs the adapter solved, because the result
 * does not carry it.
 */
export function createSolveRecorder(input: SolveRecordInput): SolveRecorder {
  let model: OpenFEAModelJson | undefined;
  let regions: StressRegionMap | undefined;
  const modelOf = () => model ??= buildOpenFeaCoreModelForStudy(input.study, input.displayModel, input.customMaterials).model;
  const context = ({ surfaceMesh, diagnostics }: SolvedExtras, elementPeaks?: CoreElementPeaks): RecordContext => ({
    model: modelOf(),
    regions: () => regions ??= mapStressRegions(modelOf()),
    surfaceMesh: surfaceMesh as SolverSurfaceMesh | undefined,
    entries: (diagnostics ?? []).filter((entry): entry is SolverEntry => Boolean(entry) && typeof entry === "object"),
    elementPeaks,
    study: input.study,
    customMaterials: input.customMaterials
  });
  return {
    variant: (variant, solved) => stampVariant(variant, context(solved, solved.elementPeaks)),
    result: ({ elementPeaks = {}, ...result }, timing) => {
      const shared = { ...context(result, elementPeaks[result.activeVariantId ?? ""]), timing };
      return {
        ...result,
        ...(input.study.type === "static_stress" && shared.surfaceMesh ? { surfaceMesh: { ...shared.surfaceMesh, distancesMm: distancesOnSurface(shared.surfaceMesh, modelOf(), shared.regions()) } } : {}),
        summary: stampSummary(result.summary, result.fields, shared),
        ...(result.variants ? { variants: withEnvelopeOfCases(result.variants.map((variant) => stampVariant(variant, { ...shared, elementPeaks: elementPeaks[variant.id] }))) } : {})
      };
    }
  };
}

type RecordContext = {
  model: OpenFEAModelJson;
  regions: () => StressRegionMap;
  surfaceMesh?: SolverSurfaceMesh;
  entries: SolverEntry[];
  elementPeaks?: CoreElementPeaks;
  study: Study;
  customMaterials?: readonly CustomMaterial[];
  timing?: { solvedAt: string; solveMs: number };
};

function stampVariant(variant: RunVariantResult, context: RecordContext): RunVariantResult {
  return { ...variant, summary: stampSummary(variant.summary, variant.fields, context) };
}

function stampSummary(summary: ResultSummary, fields: readonly ResultField[], context: RecordContext): ResultSummary {
  const { entries, timing } = context;
  const stress = isStructuralResultSummary(summary) ? stressRecord(summary, fields, context) : undefined;
  const body = governingBody(fields, context);
  const strains = context.elementPeaks?.plasticStrain;
  const fundamentalFrequencyHz = firstPositive(entries.map((entry) => numberAt(entry.rayleighCalibration, "fundamentalFrequencyHz")));
  const solveRecord: SolveRecord = {
    version: 1,
    ...(timing ? { solvedAt: timing.solvedAt, solveMs: timing.solveMs } : {}),
    mesh: meshRecord(context, summary),
    equations: equationRecord(summary, entries),
    ...(stress ? { stress } : {}),
    ...(body ? { governingBody: body } : {}),
    ...(strains ? { plasticStrain: strainPeaks(context.model, context.regions(), strains, { surfaceMesh: context.surfaceMesh, averaged: fields.find(({ type, location }) => type === "plastic_strain" && location === "node")?.values }) } : {}),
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
    ...(flaggedElements !== undefined ? { flaggedElements } : {}),
    ...(study.meshSettings.summary?.mesher ? { mesher: study.meshSettings.summary.mesher } : {})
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
  if (isModeShapeResultSummary(summary)) {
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
  { model, regions, surfaceMesh, entries, elementPeaks }: RecordContext
): SolveRecord["stress"] {
  // Transient peaks are over time, so the surface field to compare with is the
  // frame that reaches the highest recovered stress.
  const nodal = fields
    .filter((field) => field.type === "stress" && field.location === "node" && (field.component === undefined || field.component === "von_mises"))
    .reduce<ResultField | undefined>((best, field) => (!best || field.max > best.max ? field : best), undefined);
  // A solver that reports peak locations omits one that is inside the part. One
  // that never reports them gets the node with the highest recovered stress.
  const peakIndex = summary.peakLocations ? peakStressNode(model, surfaceMesh, summary.peakLocations.stress, nodal?.values) : indexOfLargest(nodal?.values);
  const located = surfaceMesh && peakIndex !== undefined
    ? locatePeakStress(model, regions(), surfaceMesh, { surfaceNodeIndex: peakIndex, elementIndex: summary.peakLocations?.stress?.elementIndex })
    : null;
  const nodalAverageAtPeak = peakIndex !== undefined ? finiteAtLeast(nodal?.values[peakIndex], 0) : undefined;
  const energyNormError = energyNormErrorOf(entries);
  const worstMomentSeconds = worstSavedMoment(summary, fields);
  // The elements of a run over time are held at their highest over every step, not at one moment.
  const elementStress = elementPeaks?.vonMises ?? fields.find((field) => field.id === "stress-von-mises-element")?.values;
  return {
    elementPeak: Math.abs(summary.maxStress),
    ...(nodalAverageAtPeak !== undefined ? { nodalAverageAtPeak } : {}),
    ...(energyNormError !== undefined ? { energyNormError } : {}),
    ...(worstMomentSeconds !== undefined ? { worstMomentSeconds } : {}),
    ...(located ? {
      peakPointMm: located.pointMm,
      peakSite: located.site,
      ...(located.distanceToSupportMm !== undefined ? { distanceToSupportMm: located.distanceToSupportMm } : {})
    } : {}),
    ...(elementStress ? {
      regions: regionPeaks(model, regions(), {
        stress: elementStress,
        safetyFactor: elementPeaks?.vonMises ? elementPeaks.safetyFactor : fields.find((field) => field.type === "safety_factor" && field.location === "element")?.values,
        timeSeconds: elementPeaks?.timeSeconds,
        surfaceMesh,
        averaged: nodal?.values
      })
    } : {})
  };
}

/**
 * The body with the lowest safety factor of the run. Only recorded where bodies
 * differ in strength: with one strength it is where the stress is highest.
 */
function governingBody(fields: readonly ResultField[], { model, study, customMaterials }: RecordContext): SolveRecord["governingBody"] {
  const strengthOf = new Map(model.materials.map((material) => [material.name, material.yieldStrength]));
  if (new Set(model.elementBlocks.map((block) => strengthOf.get(block.material))).size < 2) return undefined;
  let lowest = Number.POSITIVE_INFINITY;
  let element = -1;
  for (const field of fields) {
    if (field.type !== "safety_factor" || field.location !== "element") continue;
    field.values.forEach((value, index) => {
      if (value > 0 && value < lowest) [lowest, element] = [value, index];
    });
  }
  if (element < 0) return undefined;
  let end = 0;
  const block = model.elementBlocks.find(({ connectivity, type }) => element < (end += connectivity.length / (type === "Tet10" ? 10 : 4)));
  const bodyId = block && bodyIdFromElementBlockName(block.name);
  const assignment = bodyId ? materialAssignmentForBody(study.materialAssignments, bodyId) : undefined;
  return bodyId && assignment ? { body: bodyLabelForId(bodyId), material: resolveMaterial(assignment.materialId, customMaterials).name } : undefined;
}

/** A curve is about one load case. */
function withoutCurve(peak: StressRegions["corner"]): StressRegions["corner"] {
  if (!peak) return undefined;
  const { curve: _ofCase, ...rest } = peak;
  return rest;
}

const moreStrained = (sofar: PlasticStrainRegions["rest"], next: PlasticStrainRegions["rest"]) => (sofar && sofar.strain >= (next?.strain ?? 0) ? sofar : next);

/** The envelope has no element values of its own: each of its extremes is the one of the case that sets it. */
function withEnvelopeOfCases(variants: RunVariantResult[]): RunVariantResult[] {
  const factorOf = ({ summary }: RunVariantResult) => isStructuralResultSummary(summary) && summary.safetyFactor > 0 ? summary.safetyFactor : Number.POSITIVE_INFINITY;
  const cases = variants.filter((variant) => variant.kind !== "envelope");
  const governing = cases.reduce<RunVariantResult | undefined>((worst, variant) => !worst || factorOf(variant) < factorOf(worst) ? variant : worst, undefined);
  const body = governing?.summary.solveRecord?.governingBody;
  const regions = cases.reduce<StressRegions | undefined>((worst, { summary }) => {
    const next = summary.solveRecord?.stress?.regions;
    return next && {
      corner: moreLoaded(worst?.corner, withoutCurve(next.corner)),
      held_edge: moreLoaded(worst?.held_edge, withoutCurve(next.held_edge)),
      rest: moreLoaded(worst?.rest, next.rest)
    };
  }, undefined);
  const strains = cases.reduce<PlasticStrainRegions | undefined>((worst, { summary }) => {
    const next = summary.solveRecord?.plasticStrain;
    return next && {
      corner: moreStrained(worst?.corner, next.corner),
      held_edge: moreStrained(worst?.held_edge, next.held_edge),
      rest: moreStrained(worst?.rest, next.rest)
    };
  }, undefined);
  return variants.map((variant) => {
    const record = variant.summary.solveRecord;
    if (variant.kind !== "envelope" || !record) return variant;
    const solveRecord = { ...record, ...(record.stress && regions ? { stress: { ...record.stress, regions } } : {}), ...(strains ? { plasticStrain: strains } : {}), ...(body ? { governingBody: body } : {}) };
    return { ...variant, summary: { ...variant.summary, solveRecord } };
  });
}

/**
 * The solver's estimate of the stress error the mesh leaves, as a share of the
 * whole stress field. Several cases report one each; the largest stands for all.
 */
function energyNormErrorOf(entries: readonly SolverEntry[]): number | undefined {
  const percent = largest(entries.map((entry) => numberAt(entry.stressErrorEstimate, "relativeErrorPercent")));
  return percent === undefined ? undefined : percent / 100;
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
