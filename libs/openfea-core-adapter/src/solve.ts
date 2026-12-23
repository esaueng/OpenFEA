/** Solves a study. Kept apart from `studyModel.ts`, so the page can describe a study without loading the solvers. */
import { assembleNodalLoadVectorWithDiagnostics, finiteExtrema, solverSurfaceMeshFromModel, solverVolumeWithOwners, type CoreElementPeaks, type CoreVolumeResult, type OpenFEAModelJson, type CoreStructuralSolveResult } from "@openfea/core";
import { outOfMemoryError, solveSteadyStateThermal, type CpuSolverOptions, type DynamicLoadProfile, type LinearSolverDiagnostics } from "@openfea/solver-cpu";
import { SMALLER_MESH } from "@openfea/solver-cpu/limits";
import { CPU_TET_DOF_THRESHOLD, MAX_WEBGPU_TET4_DOFS, WEBGPU_TET4_AUTOMATIC_ENABLED, solveStaticTet4ModelWebGpu } from "@openfea/solver-webgpu";
import {
  BROWSER_SOLVE_LIMITS,
  solveDynamicVariantsWithCorePipeline,
  solveStaticVariantsWithCorePipeline,
  solveStudyModelWithCorePipeline,
  type SolverHooks
} from "@openfea/solve-pipeline";
import {
  SIGNIFICANT_RELATIVE_RESIDUAL,
  type CustomMaterial,
  type Diagnostic,
  type DisplayModel,
  type DynamicSolverSettings,
  type ResultField,
  type ResultSummary,
  type ResultVolumeMesh,
  type ResultVolumeState,
  type LoadCase,
  type NonlinearSummary,
  type RunVariantResult,
  type RunVariantRef,
  type Study,
  type SupportedStudyType
} from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
import { loadLabel } from "./entryLabels";
import { type Vec3 } from "./frames";
import { LOAD_DIAGNOSTIC_IDS, thermalSourceOf } from "./studyConditions";
import { type OpenFeaCoreSolveOutcome } from "./backend";
import {
  buildOpenFeaCoreModelForStudy,
  dynamicSettingsForStudy,
  meshStatisticsForCoreModel,
  modalSettingsForStudy,
  openFeaCoreEligibility,
  structuralLoadCases,
  structuralLoadCombinations,
  type CoreMeshStatistics,
  type CoreStudyModel
} from "./studyModel";

export { outOfMemoryError };

export type LocalSolveResult = {
  summary: ResultSummary;
  fields: ResultField[];
  variants?: RunVariantResult[];
  variantRefs?: RunVariantRef[];
  activeVariantId?: string;
  /** Solver-space render surface mesh returned by the local Core worker. */
  surfaceMesh?: unknown;
  /** The solid mesh, when the result has values inside the part. */
  volumeMesh?: ResultVolumeMesh;
  /** Values inside the part for the fields of `fields`; each variant has its own. */
  volumeStates?: ResultVolumeState[];
  /** Solver diagnostics entries (core-solve-diagnostics, phase diagnostics, ...). */
  diagnostics?: unknown[];
  /** By variant: what the solve passes on of each element, for whoever tells places apart. Not to be saved. */
  elementPeaks?: Record<string, CoreElementPeaks>;
  artifacts?: Record<string, unknown> & {
    meshConnectivity?: {
      connectedComponents: number;
    };
    meshStatistics?: CoreMeshStatistics;
  };
};

/**
 * Browser-local solve using the high-fidelity model builder (surface sets,
 * surfaceForce/pressure loads, and solver-frame rotation) and the local
 * pipeline in @openfea/solve-pipeline under BROWSER_SOLVE_LIMITS.
 */
export function trySolveOpenFeaCoreStudy({ study, sourceStudies = [], runId, displayModel, customMaterials = [], hooks, kernel, onVariantComplete }: {
  study: Study;
  /** The thermal studies that temperature loads of `study` read; each is solved on the mesh of `study`. */
  sourceStudies?: readonly Study[];
  runId: string;
  displayModel?: DisplayModel;
  customMaterials?: readonly CustomMaterial[];
  hooks?: SolverHooks;
  /** Numerical kernel to solve with, for example one with helper threads. */
  kernel?: CpuSolverOptions["kernel"];
  onVariantComplete?: (variant: RunVariantResult, result: Pick<CoreStructuralSolveResult, "surfaceMesh" | "diagnostics" | "elementPeaks">) => void;
}): OpenFeaCoreSolveOutcome {
  const eligibility = openFeaCoreEligibility(study, displayModel, undefined, customMaterials);
  if (!eligibility.ok) return eligibility;

  try {
    const kernelOptions = { hooks, kernel };
    if (study.type === "steady_state_thermal") {
      const coreBuild = buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials);
      const solved = solveThermalModel(coreBuild.model, kernelOptions);
      return solved.ok ? thermalOutcome(coreBuild, solved, runId) : solveFailure(solved.error, "OpenFEA Core thermal solve failed");
    }
    const sources = temperaturesFromThermalStudies(study, sourceStudies, displayModel, customMaterials, kernelOptions);
    if (!sources.ok) return sources;
    const coreBuild = buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials, sources.nodalTemperatures);
    if (study.type === "static_stress") {
      const loadCases = structuralLoadCases(study);
      const enabledCombinations = structuralLoadCombinations(study).filter((combination) => combination.enabled);
      const requiredCaseIds = new Set([
        ...loadCases.filter((loadCase) => loadCase.enabled).map((loadCase) => loadCase.id),
        ...enabledCombinations.flatMap((combination) => combination.factors.map((factor) => factor.caseId))
      ]);
      const solveCases = loadCases.filter((loadCase) => requiredCaseIds.has(loadCase.id));
      const solved = solveStaticVariantsWithCorePipeline({
        model: coreBuild.model,
        cases: solveCases.map((loadCase) => ({ id: loadCase.id, stepIndex: coreStepIndexForLoadCase(coreBuild.model, loadCase.id), isPart: !loadCase.enabled })),
        combinations: enabledCombinations.map((combination) => ({ id: combination.id, factors: combination.factors })),
        solverSettings: pipelineSolverSettingsForStudy(study),
        limits: BROWSER_SOLVE_LIMITS,
        hooks,
        kernel
      });
      if (!solved.ok) return solveFailure(solved.error);
      const caseById = new Map(loadCases.map((loadCase) => [loadCase.id, loadCase]));
      const combinationById = new Map(enabledCombinations.map((combination) => [combination.id, combination]));
      const variants: RunVariantResult[] = [
        ...solved.cases.map((entry) => runVariantFromCoreResult({
          id: `case:${entry.id}`,
          name: caseById.get(entry.id)?.name ?? entry.id,
          kind: "case",
          caseId: entry.id,
          result: entry.result,
          runId,
          loadDiagnostics: loadDiagnosticsForCases(coreBuild, caseById.get(entry.id)),
          appliedForce: appliedForceMagnitude(coreBuild.model, [{ caseId: entry.id, factor: 1 }])
        })),
        ...solved.combinations.map((entry) => runVariantFromCoreResult({
          id: `combination:${entry.id}`,
          name: combinationById.get(entry.id)?.name ?? entry.id,
          kind: "combination",
          combinationId: entry.id,
          result: entry.result,
          runId,
          loadDiagnostics: loadDiagnosticsForCases(coreBuild, ...(combinationById.get(entry.id)?.factors ?? [])
            .map(({ caseId, factor }) => factor !== 0 ? caseById.get(caseId) : undefined)),
          appliedForce: appliedForceMagnitude(coreBuild.model, combinationById.get(entry.id)?.factors ?? [])
        }))
      ];
      if (variants.length > 1) variants.push(staticEnvelopeVariant(variants, runId));
      const active = variants[0];
      if (!active) return { ok: false, code: "missing-load-cases", reason: "OpenFEA Core requires at least one enabled load case or combination." };
      const results = [...solved.cases, ...solved.combinations].map(({ result }) => result);
      return {
        ok: true,
        solverBackend: solverOf(active.summary, study),
        result: {
          summary: active.summary,
          fields: active.fields,
          variants,
          activeVariantId: active.id,
          surfaceMesh: results[0]?.surfaceMesh,
          ...volumeOf(results[0]?.volume, active),
          diagnostics: results.flatMap(({ diagnostics }) => diagnostics),
          ...elementPeaksOf(results.map((result, index) => [variants[index]!.id, result])),
          artifacts: {
            ...(results[0]?.artifacts ?? {}),
            ...(coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}),
            meshStatistics: meshStatisticsForCoreModel(coreBuild)
          }
        }
      };
    }
    if (study.type === "dynamic_structural") {
      const loadCases = structuralLoadCases(study).filter((loadCase) => loadCase.enabled);
      let firstCompleted: RunVariantResult | undefined;
      const solved = solveDynamicVariantsWithCorePipeline({
        model: coreBuild.model,
        cases: loadCases.map((loadCase) => ({ id: loadCase.id, stepIndex: coreStepIndexForLoadCase(coreBuild.model, loadCase.id) })),
        solverSettings: pipelineSolverSettingsForStudy(study),
        limits: BROWSER_SOLVE_LIMITS,
        hooks,
        kernel,
        onCaseComplete: (entry) => {
          const loadCase = loadCases.find((candidate) => candidate.id === entry.id)!;
          const variant = runVariantFromCoreResult({
            id: `case:${entry.id}`,
            name: loadCase.name,
            kind: "case",
            caseId: entry.id,
            result: entry.result,
            runId,
            loadDiagnostics: loadDiagnosticsForCases(coreBuild, loadCase)
          });
          if (!firstCompleted) firstCompleted = variant;
          onVariantComplete?.(variant, entry.result);
        }
      });
      if (!solved.ok) return solveFailure(solved.error);
      const active = firstCompleted;
      const firstCore = solved.cases[0]?.result;
      if (!active || !firstCore) return { ok: false, code: "missing-load-cases", reason: "OpenFEA Core requires at least one enabled dynamic load case." };
      return {
        ok: true,
        solverBackend: "opencae-core-mdof-tet",
        result: {
          summary: active.summary,
          fields: active.fields,
          variants: [active],
          variantRefs: loadCases.map((loadCase) => ({
            id: `case:${loadCase.id}`,
            name: loadCase.name,
            kind: "case",
            caseId: loadCase.id,
            persistedSeparately: true
          })),
          activeVariantId: active.id,
          surfaceMesh: firstCore.surfaceMesh,
          ...volumeOf(firstCore.volume, active),
          diagnostics: firstCore.diagnostics,
          ...elementPeaksOf([[active.id, firstCore]]),
          artifacts: {
            ...(firstCore.artifacts ?? {}),
            ...(coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}),
            meshStatistics: meshStatisticsForCoreModel(coreBuild)
          }
        }
      };
    }
    const solved = solveStudyModelWithCorePipeline({
      model: coreBuild.model,
      analysisType: study.type as Exclude<SupportedStudyType, "steady_state_thermal">,
      solverSettings: pipelineSolverSettingsForStudy(study),
      limits: BROWSER_SOLVE_LIMITS,
      hooks,
      kernel
    });
    if (!solved.ok) return solveFailure(solved.error);
    // The local pipeline returns the stable mm-N-s-MPa summary, surface-aligned
    // fields, and solver-surface mesh contract.
    const { volume, ...result } = solved.result as unknown as Omit<LocalSolveResult, "artifacts"> & { artifacts?: Record<string, unknown>; volume?: CoreVolumeResult };
    return {
      ok: true,
      solverBackend: solverOf(result.summary, study),
      result: {
        ...result,
        ...(volume ? { volumeMesh: volume.mesh, volumeStates: volume.states } : {}),
        summary: { ...result.summary, diagnostics: [...solverWarnings(result.diagnostics ?? []), ...coreBuild.diagnosticsByLoadId.values()] },
        artifacts: {
          ...(result.artifacts ?? {}),
          ...(coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}),
          meshStatistics: meshStatisticsForCoreModel(coreBuild)
        }
      }
    };
  } catch (error) {
    const outOfMemory = outOfMemoryError(error);
    if (outOfMemory) return solveFailure(outOfMemory);
    return { ok: false, reason: error instanceof Error ? error.message : "OpenFEA Core solve failed." };
  }
}

function solveFailure(error: { code: string; message: string }, prefix = "OpenFEA Core solve failed"): { ok: false; code: string; reason: string } {
  return { ok: false, code: error.code, reason: error.code === "cancelled" ? "OpenFEA Core solve cancelled." : `${prefix}: ${error.message}` };
}

function elementPeaksOf(results: ReadonlyArray<[variantId: string, result: CoreStructuralSolveResult]>): Pick<LocalSolveResult, "elementPeaks"> {
  const known = results.flatMap(([id, { elementPeaks }]) => (elementPeaks ? [[id, elementPeaks] as const] : []));
  return known.length ? { elementPeaks: Object.fromEntries(known) } : {};
}

/** The solid mesh that all variants share, with the values of the one shown first. */
function volumeOf(volume: CoreVolumeResult | undefined, active: RunVariantResult): Pick<LocalSolveResult, "volumeMesh" | "volumeStates"> {
  return volume && active.volumeStates ? { volumeMesh: volume.mesh, volumeStates: active.volumeStates } : {};
}

/** The Core solver that made a result; the study type's usual one when the result does not say. */
function solverOf(summary: ResultSummary, study: Study): string {
  return summary.provenance?.solver ?? STUDY_TYPES[study.type].solver?.id ?? "opencae-core-sparse-tet";
}

function solveThermalModel(model: OpenFEAModelJson, options: Pick<CpuSolverOptions, "hooks" | "kernel">) {
  const { maxDofs, maxIterations, tolerance } = BROWSER_SOLVE_LIMITS;
  return solveSteadyStateThermal(model, { maxDofs, maxIterations, tolerance, ...options });
}

/**
 * Solves the thermal studies that the study's temperature loads name, on the
 * study's own mesh, so their temperatures need no transfer between meshes.
 */
function temperaturesFromThermalStudies(
  study: Study,
  sourceStudies: readonly Study[],
  displayModel: DisplayModel | undefined,
  customMaterials: readonly CustomMaterial[],
  options: Pick<CpuSolverOptions, "hooks" | "kernel">
): { ok: true; nodalTemperatures: Map<string, readonly number[]> } | { ok: false; code?: string; reason: string } {
  const nodalTemperatures = new Map<string, readonly number[]>();
  for (const load of study.loads) {
    const sourceId = thermalSourceOf(load);
    if (sourceId === undefined || nodalTemperatures.has(sourceId)) continue;
    const source = sourceStudies.find((candidate) => candidate.id === sourceId);
    if (source?.type !== "steady_state_thermal") {
      return { ok: false, reason: `${loadLabel(study, load)}: the heat study it takes its temperatures from no longer exists. Choose another one or enter a temperature.` };
    }
    const onThisMesh: Study = { ...source, meshSettings: study.meshSettings };
    const eligibility = openFeaCoreEligibility(onThisMesh, displayModel, undefined, customMaterials);
    if (!eligibility.ok) return { ok: false, reason: `${loadLabel(study, load)}: ${source.name} cannot be solved. ${eligibility.reason}` };
    const solved = solveThermalModel(buildOpenFeaCoreModelForStudy(onThisMesh, displayModel, customMaterials).model, options);
    if (!solved.ok) return solveFailure(solved.error, `OpenFEA Core could not solve ${source.name}`);
    nodalTemperatures.set(sourceId, Array.from(solved.result.temperature));
  }
  return { ok: true, nodalTemperatures };
}

function thermalOutcome(coreBuild: CoreStudyModel, { result, diagnostics }: Extract<ReturnType<typeof solveSteadyStateThermal>, { ok: true }>, runId: string): OpenFeaCoreSolveOutcome {
  const surfaceMesh = solverSurfaceMeshFromModel(coreBuild.model, `${runId}-surface`);
  const nodeMap = surfaceMesh.nodeMap ?? [];
  const temperature = nodeMap.map((node) => result.temperature[node] ?? 0);
  const heatFlux = nodeMap.map((node) => result.heatFluxMagnitude[node] ?? 0);
  const heatFluxVectors = nodeMap.map((node) => [result.heatFlux[node * 3] ?? 0, result.heatFlux[node * 3 + 1] ?? 0, result.heatFlux[node * 3 + 2] ?? 0] as Vec3);
  const { min: minTemperature, max: maxTemperature } = finiteExtrema(temperature) ?? { min: 0, max: 0 };
  const { min: minHeatFlux, max: maxHeatFlux } = finiteExtrema(heatFlux) ?? { min: 0, max: 0 };
  const warnings = solverWarnings([diagnostics]);
  const { convectionExchange } = diagnostics;
  const solver = "opencae-core-steady-thermal";
  const provenance = { kind: "opencae_core_fea" as const, solver, meshSource: coreBuild.meshSource, resultSource: "computed" as const, units: coreBuild.model.coordinateSystem?.solverUnits ?? "m-N-s-Pa" };
  const field = { runId, location: "node" as const, surfaceMeshRef: surfaceMesh.id, provenance };
  return {
    ok: true,
    solverBackend: solver,
    result: {
      summary: {
        analysisType: "steady_state_thermal",
        minTemperature,
        maxTemperature,
        temperatureUnits: "°C",
        maxHeatFlux,
        heatFluxUnits: result.units.heatFlux,
        appliedHeat: diagnostics.appliedSurfaceHeatW,
        generatedHeat: diagnostics.generatedHeatW,
        reactionHeat: diagnostics.reactionHeatW,
        ...(convectionExchange ? { convectedHeat: { gained: convectionExchange.gainedW, lost: convectionExchange.lostW, share: convectionExchange.share } } : {}),
        heatRateUnits: "W",
        energyBalanceRelativeError: diagnostics.energyBalanceRelativeError,
        ...(warnings.length ? { diagnostics: warnings } : {}),
        provenance
      },
      fields: [
        { ...field, id: `${runId}-temperature`, type: "temperature", values: temperature, min: minTemperature, max: maxTemperature, units: "°C" },
        { ...field, id: `${runId}-heat-flux`, type: "heat_flux", values: heatFlux, vectors: heatFluxVectors, min: minHeatFlux, max: maxHeatFlux, units: result.units.heatFlux }
      ],
      surfaceMesh,
      ...thermalVolume(coreBuild.model, result),
      diagnostics: [diagnostics],
      artifacts: { ...(coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}), meshStatistics: meshStatisticsForCoreModel(coreBuild) }
    }
  };
}

function thermalVolume(
  model: OpenFEAModelJson,
  { temperature, heatFluxMagnitude, units }: Extract<ReturnType<typeof solveSteadyStateThermal>, { ok: true }>["result"]
): Pick<LocalSolveResult, "volumeMesh" | "volumeStates"> {
  const volume = solverVolumeWithOwners(model);
  if (!volume) return {};
  const inside = (values: ArrayLike<number>) => Float32Array.from(volume.nodeMap, (node) => values[node] ?? 0);
  return {
    volumeMesh: volume.volumeMesh,
    volumeStates: [{
      fields: [
        { type: "temperature", units: "°C", values: inside(temperature) },
        { type: "heat_flux", units: units.heatFlux, values: inside(heatFluxMagnitude) }
      ]
    }]
  };
}

/** Automatic browser route: the CPU solver. The experimental WebGPU
 * matrix-free operator is gated until its CG loop is GPU-resident and the
 * end-to-end large-model route has a benchmark-derived release ceiling. */
export async function trySolveOpenFeaCoreStudyAutomatic(args: {
  study: Study;
  sourceStudies?: readonly Study[];
  runId: string;
  displayModel?: DisplayModel;
  customMaterials?: readonly CustomMaterial[];
  hooks?: SolverHooks;
  /** Numerical kernel to solve with, for example one with helper threads. */
  kernel?: CpuSolverOptions["kernel"];
  onVariantComplete?: (variant: RunVariantResult, result: Pick<CoreStructuralSolveResult, "surfaceMesh" | "diagnostics" | "elementPeaks">) => void;
}): Promise<OpenFeaCoreSolveOutcome> {
  const { study, runId, displayModel, customMaterials = [], hooks, onVariantComplete } = args;
  if (study.type !== "static_stress" || !WEBGPU_TET4_AUTOMATIC_ENABLED) return trySolveOpenFeaCoreStudy(args);
  const eligibility = openFeaCoreEligibility(study, displayModel, undefined, customMaterials);
  if (!eligibility.ok) return eligibility;
  try {
    const coreBuild = buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials);
    const dofs = coreBuild.model.nodes.coordinates.length;
    if (dofs <= CPU_TET_DOF_THRESHOLD) return trySolveOpenFeaCoreStudy(args);
    if (dofs > MAX_WEBGPU_TET4_DOFS) {
      return { ok: false, code: "max-dofs-exceeded", reason: `Model has ${dofs.toLocaleString()} DOFs, above the WebGPU Tet4 ceiling of ${MAX_WEBGPU_TET4_DOFS.toLocaleString()}.` };
    }
    if (coreBuild.model.elementBlocks.some((block) => block.type !== "Tet4")) {
      return { ok: false, code: "webgpu-tet4-required", reason: `Models above ${CPU_TET_DOF_THRESHOLD.toLocaleString()} DOFs require an all-Tet4 mesh for automatic WebGPU execution.` };
    }
    if ((coreBuild.model.meshConnections?.length ?? 0) > 0) {
      return { ok: false, code: "webgpu-connections-unsupported", reason: "Large tie/contact assembly models currently require the CPU penalty-operator route; the WebGPU matrix-free operator does not omit connection stiffness." };
    }
    const enabledCombinations = structuralLoadCombinations(study).filter((combination) => combination.enabled);
    if (enabledCombinations.length) {
      return { ok: false, code: "webgpu-combinations-unsupported", reason: "WebGPU matrix-free execution currently supports independent static load cases, not load combinations." };
    }
    const loadCases = structuralLoadCases(study).filter((loadCase) => loadCase.enabled);
    if (!loadCases.length) return { ok: false, code: "missing-load-cases", reason: "OpenFEA Core requires at least one enabled static load case." };
    const variants: RunVariantResult[] = [];
    let firstCore: CoreStructuralSolveResult | undefined;
    for (const loadCase of loadCases) {
      if (hooks?.shouldCancel?.()) return { ok: false, code: "cancelled", reason: "OpenFEA Core solve cancelled." };
      const stepIndex = coreStepIndexForLoadCase(coreBuild.model, loadCase.id);
      const solved = await solveStaticTet4ModelWebGpu(coreBuild.model, stepIndex, {
        tolerance: Math.max(BROWSER_SOLVE_LIMITS.tolerance, 1e-6),
        maxIterations: BROWSER_SOLVE_LIMITS.maxIterations,
        hooks
      });
      if (!solved.ok) return { ok: false, code: solved.error.code, reason: `OpenFEA Core WebGPU solve failed: ${solved.error.message}` };
      firstCore ??= solved.result;
      const variant = runVariantFromCoreResult({ id: `case:${loadCase.id}`, name: loadCase.name, kind: "case", caseId: loadCase.id, result: solved.result, runId, loadDiagnostics: loadDiagnosticsForCases(coreBuild, loadCase) });
      variants.push(variant);
      onVariantComplete?.(variant, solved.result);
    }
    const active = variants[0];
    if (!active || !firstCore) return { ok: false, code: "missing-load-cases", reason: "WebGPU solve returned no completed load case." };
    return {
      ok: true,
      solverBackend: "opencae-core-webgpu-matrix-free-tet4",
      result: {
        summary: active.summary,
        fields: active.fields,
        variants,
        activeVariantId: active.id,
        surfaceMesh: firstCore.surfaceMesh,
        ...volumeOf(firstCore.volume, active),
        diagnostics: firstCore.diagnostics,
        artifacts: {
          ...(firstCore.artifacts ?? {}),
          ...(coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}),
          meshStatistics: meshStatisticsForCoreModel(coreBuild)
        }
      }
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "OpenFEA Core automatic solve failed." };
  }
}

/**
 * Solver settings handed to the local browser pipeline. Static studies pass
 * their study settings through (bounded by the pipeline); dynamic studies pass
 * the same clamped transient settings that were written into the model's
 * dynamicLinear step, so the run matches both the step and the UI's frame
 * estimates.
 */
function pipelineSolverSettingsForStudy(study: Study): Record<string, unknown> {
  if (study.type === "modal_analysis") {
    return { ...study.solverSettings, modeCount: modalSettingsForStudy(study).modeCount };
  }
  if (study.type !== "dynamic_structural") return { ...study.solverSettings };
  const settings = dynamicSettingsForStudy(study);
  return {
    ...study.solverSettings,
    startTime: settings.startTime,
    endTime: settings.endTime,
    timeStep: settings.timeStep,
    outputInterval: settings.outputInterval,
    dampingRatio: settings.dampingRatio,
    loadProfile: dynamicLoadProfileForCore(settings.loadProfile)
  };
}

function coreStepIndexForLoadCase(model: OpenFEAModelJson, caseId: string): number {
  const index = model.steps.findIndex((step) => step.name === `loadCase:${caseId}`);
  if (index < 0) throw new Error(`OpenFEA Core model is missing the step for load case ${caseId}.`);
  return index;
}

/**
 * Solver warnings a user should see with the result. A partial-convergence
 * warning counts only when the residual can matter: a solve that stopped at
 * 1.2e-10 against a 1e-10 target is converged for every engineering purpose.
 * The measured value always stays in the solver diagnostics.
 */
export function solverWarnings(entries: readonly unknown[]): Diagnostic[] {
  const warnings = new Map<string, Diagnostic>();
  const add = (id: string, message: unknown): void => {
    if (typeof message === "string" && message) warnings.set(message, solverWarning(id, message));
  };
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const { id, partialConvergenceWarning, trueRelativeResidual, precisionLimitWarning, unconstrainedMotionWarning, linearSolver } = entry as {
      id?: unknown;
      partialConvergenceWarning?: unknown;
      trueRelativeResidual?: unknown;
      precisionLimitWarning?: unknown;
      unconstrainedMotionWarning?: unknown;
      linearSolver?: Partial<LinearSolverDiagnostics>;
    };
    const negligible = typeof trueRelativeResidual === "number" && trueRelativeResidual <= SIGNIFICANT_RELATIVE_RESIDUAL;
    // A modal summary already states missing modes in its own warning.
    if (id !== "modal-solve-diagnostics" && !negligible) add("partial-convergence", partialConvergenceWarning);
    add("modal-precision-limit", precisionLimitWarning);
    add("unconstrained-motion", unconstrainedMotionWarning ?? linearSolver?.unconstrainedMotionWarning);
    if (linearSolver?.fallbackReason === "factor-exceeds-memory") {
      add("iterative-solver", `${directSolverShortage(linearSolver)} An iterative solver was used instead. It is slower and less accurate on slender parts. To avoid it, use ${SMALLER_MESH}.`);
    }
  }
  return [...warnings.values()];
}

function directSolverShortage({ requiredBytes, availableBytes }: Partial<LinearSolverDiagnostics>): string {
  return requiredBytes && availableBytes
    ? `The direct solver needs about ${(requiredBytes / 1e9).toFixed(1)} GB of memory for this mesh, and this browser can use ${(availableBytes / 1e9).toFixed(1)} GB for it.`
    : "The browser did not give the direct solver the memory it needs for this mesh.";
}

function solverWarning(id: string, message: string): Diagnostic {
  return { id, severity: "warning", source: "solver", message, suggestedActions: [] };
}

function loadDiagnosticsForCases(coreBuild: CoreStudyModel, ...loadCases: Array<LoadCase | undefined>): Diagnostic[] {
  const loadIds = new Set(loadCases.flatMap((loadCase) => loadCase?.loadIds ?? []));
  return [...loadIds].flatMap((loadId) => coreBuild.diagnosticsByLoadId.get(loadId) ?? []);
}

/**
 * The magnitudes of the applied forces added up, each case times its factor. The
 * reaction equals it only where all of them push the same way. Undefined when a
 * temperature, a bolt preload or an imposed displacement stresses the part too:
 * no force stands for those.
 */
function appliedForceMagnitude(model: OpenFEAModelJson, factors: readonly { caseId: string; factor: number }[]): number | undefined {
  let total = 0;
  for (const { caseId, factor } of factors) {
    if (factor === 0) continue;
    const step = model.steps[coreStepIndexForLoadCase(model, caseId)]!;
    const moved = model.boundaryConditions.some((condition) => condition.type === "prescribedDisplacement" && condition.value !== 0 && step.boundaryConditions.includes(condition.name));
    const applied = assembleNodalLoadVectorWithDiagnostics(model, "loads" in step ? step.loads : []).diagnostics.perLoad;
    if (moved || applied.some((load) => load.type === "temperature" || load.type === "equivalentBoltPreload")) return undefined;
    for (const load of applied) {
      const source = model.loads.find(({ name }) => name === load.name);
      // Pressure on a curved face partly cancels in its resultant, so it counts with the area it acts on.
      const force = source?.type === "pressure" ? Math.abs(source.pressure) * (load.surfaceArea ?? 0) : load.totalAppliedForceMagnitude;
      total += Math.abs(factor) * force;
    }
  }
  return total;
}

function runVariantFromCoreResult({ id, name, kind, caseId, combinationId, result, runId, loadDiagnostics, appliedForce }: {
  id: string;
  name: string;
  kind: "case" | "combination";
  caseId?: string;
  combinationId?: string;
  result: CoreStructuralSolveResult;
  runId: string;
  loadDiagnostics: readonly Diagnostic[];
  appliedForce?: number;
}): RunVariantResult {
  const diagnostics = [...solverWarnings(result.diagnostics), ...loadDiagnostics];
  return {
    id,
    name,
    kind,
    ...(caseId ? { caseId } : {}),
    ...(combinationId ? { combinationId } : {}),
    summary: {
      ...result.summary,
      // Loads that cancel leave no factor, and a project takes no result without the number.
      safetyFactor: result.summary.safetyFactor ?? 0,
      ...(appliedForce !== undefined ? { loadSummary: { appliedLoadMagnitude: appliedForce } } : {}),
      ...(diagnostics.length ? { diagnostics } : {})
    } as unknown as ResultSummary,
    fields: result.fields.map((field) => ({ ...field, runId, variantId: id })) as unknown as ResultField[],
    ...(result.volume ? { volumeStates: result.volume.states } : {})
  };
}

/** Pointwise static envelope; governing arrays index the compact variantIds table. */
export function staticEnvelopeVariant(variants: RunVariantResult[], runId: string): RunVariantResult {
  if (!variants.length) throw new Error("A static envelope requires at least one case or combination.");
  const stressFields = variants.map((variant) => variant.fields.find((field) =>
    field.type === "stress" && field.location === "node" && (field.component === undefined || field.component === "von_mises")
  ));
  const displacementFields = variants.map((variant) => variant.fields.find((field) => field.type === "displacement" && field.location === "node"));
  const stressLength = stressFields[0]?.values.length ?? 0;
  const displacementLength = displacementFields[0]?.values.length ?? 0;
  if (!stressLength || !displacementLength || stressFields.some((field) => field?.values.length !== stressLength) || displacementFields.some((field) => field?.values.length !== displacementLength)) {
    throw new Error("Static envelope fields must share aligned surface stress and displacement arrays.");
  }
  const stress = new Array<number>(stressLength).fill(Number.NEGATIVE_INFINITY);
  const stressGoverning = new Array<number>(stressLength).fill(0);
  for (let variantIndex = 0; variantIndex < stressFields.length; variantIndex += 1) {
    const values = stressFields[variantIndex]!.values;
    for (let node = 0; node < values.length; node += 1) {
      if (values[node]! > stress[node]!) {
        stress[node] = values[node]!;
        stressGoverning[node] = variantIndex;
      }
    }
  }
  const displacement = new Array<number>(displacementLength).fill(0);
  const displacementVectors = new Array<[number, number, number]>(displacementLength).fill([0, 0, 0]);
  const displacementGoverning = new Array<number>(displacementLength).fill(0);
  for (let variantIndex = 0; variantIndex < displacementFields.length; variantIndex += 1) {
    const field = displacementFields[variantIndex]!;
    for (let node = 0; node < field.values.length; node += 1) {
      const vector = field.vectors?.[node] ?? [0, 0, 0];
      const magnitude = Math.hypot(vector[0], vector[1], vector[2]);
      if (magnitude > displacement[node]!) {
        displacement[node] = magnitude;
        displacementVectors[node] = [...vector];
        displacementGoverning[node] = variantIndex;
      }
    }
  }
  const referenceStress = stressFields[0]!;
  const referenceDisplacement = displacementFields[0]!;
  const structuralSummaries = variants.map((variant) => variant.summary).filter((summary): summary is Extract<ResultSummary, { maxStress: number }> => "maxStress" in summary);
  const stressExtent = finiteExtrema(stress) ?? { min: 0, max: 0 };
  const displacementExtent = finiteExtrema(displacement) ?? { min: 0, max: 0 };
  const safetyFactor = finiteExtrema(structuralSummaries, (summary) => {
    const value = summary.safetyFactor;
    return Number.isFinite(value) && value > 0 ? value : Number.NaN;
  })?.min ?? Number.POSITIVE_INFINITY;
  const reactionForce = finiteExtrema(structuralSummaries, (summary) => summary.reactionForce)?.max ?? 0;
  // The surface field is nodally averaged; the reported peak and the safety factor
  // beside it are the unaveraged element values of the governing variant.
  const governing = structuralSummaries.reduce((worst, summary) => summary.maxStress > worst.maxStress ? summary : worst, structuralSummaries[0]!);
  const maxFieldStress = Math.max(stressExtent.max, 0);
  const maxStress = Math.max(maxFieldStress, governing?.maxStress ?? 0);
  const maxDisplacement = Math.max(displacementExtent.max, 0);
  const peakLocations = envelopePeakLocations(referenceStress, stress, maxFieldStress, referenceDisplacement, displacement, maxDisplacement);
  const governingPeak = governing && governing.maxStress >= maxFieldStress ? governing.peakLocations?.stress : undefined;
  const nonlinear = envelopeNonlinear(variants);
  return {
    id: "envelope",
    name: "Envelope",
    kind: "envelope",
    summary: {
      maxStress,
      maxStressUnits: referenceStress.units,
      maxDisplacement,
      maxDisplacementUnits: referenceDisplacement.units,
      safetyFactor: Number.isFinite(safetyFactor) ? safetyFactor : 0,
      reactionForce: Math.max(reactionForce, 0),
      reactionForceUnits: structuralSummaries[0]?.reactionForceUnits ?? "N",
      provenance: structuralSummaries[0]?.provenance,
      ...(nonlinear ? { nonlinear } : {}),
      diagnostics: [...new Map(structuralSummaries.flatMap((summary) => (summary.diagnostics ?? [])
        .filter((diagnostic) => diagnostic.id === "partial-convergence" || LOAD_DIAGNOSTIC_IDS.has(diagnostic.id))
        .map((diagnostic) => [diagnostic.message, diagnostic] as const))).values()],
      ...(governingPeak ? { peakLocations: { ...peakLocations.peakLocations, stress: governingPeak } } : peakLocations)
    },
    fields: [
      {
        ...referenceStress,
        id: "envelope-stress-surface",
        runId,
        variantId: "envelope",
        component: "von_mises",
        // Each node comes from its own case, so no case's stress tensor belongs to the envelope.
        tensorValues: undefined,
        values: stress,
        min: stressExtent.min,
        max: maxFieldStress
      },
      {
        ...referenceDisplacement,
        id: "envelope-displacement-surface",
        runId,
        variantId: "envelope",
        values: displacement,
        vectors: displacementVectors,
        min: displacementExtent.min,
        max: maxDisplacement
      },
      ...envelopeSurfaceFields(variants, runId)
    ],
    ...envelopeVolume(variants),
    governingVariantIndices: {
      variantIds: variants.map((variant) => variant.id),
      stress: stressGoverning,
      displacement: displacementGoverning
    }
  };
}

/** As much as a result summary holds. */
const MAX_WARNING_LENGTH = 2_048;

/** What limits the envelope: the variant that carried the least of its load, the most yielding in any of them, and what the solver says about each that carried it all. */
export function envelopeNonlinear(variants: RunVariantResult[]): NonlinearSummary | undefined {
  const solves = variants.flatMap(({ name, summary }) => "nonlinear" in summary && summary.nonlinear ? [{ name, ...summary.nonlinear }] : []);
  if (!solves.length) return undefined;
  const weakest = solves.reduce((worst, solve) => solve.loadFraction < worst.loadFraction ? solve : worst);
  const yielding = solves.flatMap(({ plasticity }) => plasticity ?? []).sort((left, right) => right.maxPlasticStrain - left.maxPlasticStrain);
  const others = solves.filter(({ loadFraction }) => loadFraction < 1).length - 1;
  const warnings = [
    ...(weakest.loadFraction < 1 ? [`${weakest.name} gives way at ${Math.round(weakest.loadFraction * 1000) / 10}% of its load${others ? `, and ${others} more before the full load` : ""}. The envelope shows the last state that held.`] : []),
    ...solves.flatMap(({ name, loadFraction, warning }) => loadFraction >= 1 && warning ? [`${name}: ${warning}`] : [])
  ];
  return {
    loadSteps: Math.max(...solves.map(({ loadSteps }) => loadSteps)),
    loadFraction: weakest.loadFraction,
    // No pair is listed: the force between two parts belongs to one variant.
    ...(solves.some(({ contacts }) => contacts) ? { contacts: [] } : {}),
    ...(yielding.length ? {
      plasticity: { ...yielding[0]!, yieldedElements: Math.max(...yielding.map(({ yieldedElements }) => yieldedElements)) }
    } : {}),
    ...(warnings.length ? { warning: warnings.join(" ").slice(0, MAX_WARNING_LENGTH) } : {})
  };
}

/**
 * The worst value of each other surface measure, node by node over the variants.
 * The safety factor uses the strength of the node's own material, which one peak
 * stress for the whole envelope cannot give back; the principal stresses of one
 * case say nothing about another case at the same node.
 */
const ENVELOPE_SURFACE_MEASURES: Array<{ id: string; type: ResultField["type"]; component?: ResultField["component"]; worst: (a: number, b: number) => number }> = [
  { id: "envelope-stress-principal-max-surface", type: "stress", component: "principal_max", worst: Math.max },
  { id: "envelope-stress-principal-min-surface", type: "stress", component: "principal_min", worst: Math.min },
  { id: "envelope-stress-max-shear-surface", type: "stress", component: "max_shear", worst: Math.max },
  { id: "envelope-safety-factor-surface", type: "safety_factor", worst: Math.min },
  { id: "envelope-plastic-strain-surface", type: "plastic_strain", worst: Math.max }
];

function envelopeSurfaceFields(variants: RunVariantResult[], runId: string): ResultField[] {
  return ENVELOPE_SURFACE_MEASURES.flatMap(({ id, type, component, worst }) => {
    const fields = variants.map((variant) => variant.fields.find((field) => field.type === type && field.component === component && field.location === "node"));
    const [reference] = fields;
    if (!reference || fields.some((field) => field?.values.length !== reference.values.length)) return [];
    const values = reference.values.map((first, node) => fields.reduce((value, field) => worst(value, field!.values[node]!), first));
    const { min, max } = finiteExtrema(values) ?? { min: 0, max: 0 };
    return [{ ...reference, id, runId, variantId: "envelope", values, min, max }];
  });
}

/** The largest value at each node, when every variant has the field. */
function worstOf<Field extends { values: Float32Array }>(fields: Field[], variants: number): Field[] {
  const [first] = fields;
  if (!first || fields.length < variants) return [];
  return [{ ...first, values: first.values.map((value, node) => fields.reduce((most, field) => Math.max(most, field.values[node]!), value)) }];
}

/** The envelope inside the part, node by node by the same rule as on the surface. */
function envelopeVolume(variants: RunVariantResult[]): Pick<RunVariantResult, "volumeStates"> {
  const states = variants.map((variant) => {
    const [state] = variant.volumeStates ?? [];
    const stress = state?.fields.find((field) => field.type === "stress" && field.component === "von_mises");
    const magnitude = state?.fields.find((field) => field.type === "displacement");
    const strain = state?.fields.find((field) => field.type === "plastic_strain");
    return stress && magnitude && state?.displacement ? { stress, magnitude, strain, vectors: state.displacement } : undefined;
  });
  const [first] = states;
  if (!first || states.includes(undefined)) return {};
  const stress = first.stress.values.slice();
  const magnitude = first.magnitude.values.slice();
  const displacement = first.vectors.slice();
  const strains = states.flatMap((state) => state!.strain ?? []);
  for (const state of states.slice(1)) {
    state!.stress.values.forEach((value, node) => {
      if (value > stress[node]!) stress[node] = value;
    });
    state!.magnitude.values.forEach((value, node) => {
      if (!(value > magnitude[node]!)) return;
      magnitude[node] = value;
      displacement.set(state!.vectors.subarray(node * 3, node * 3 + 3), node * 3);
    });
  }
  return {
    volumeStates: [{ fields: [{ ...first.stress, values: stress }, { ...first.magnitude, values: magnitude }, ...worstOf(strains, states.length)], displacement }]
  };
}

/** The envelope peaks are maxima of surface-node arrays, so their index is the location. */
function envelopePeakLocations(
  stressField: ResultField,
  stress: number[],
  maxStress: number,
  displacementField: ResultField,
  displacement: number[],
  maxDisplacement: number
): { peakLocations?: NonNullable<Extract<ResultSummary, { maxStress: number }>["peakLocations"]> } {
  const locate = (field: ResultField, values: number[], peak: number) => {
    if (!field.surfaceMeshRef || !(peak > 0)) return undefined;
    const surfaceNodeIndex = values.indexOf(peak);
    return surfaceNodeIndex >= 0 ? { surfaceMeshId: field.surfaceMeshRef, surfaceNodeIndex } : undefined;
  };
  const stressLocation = locate(stressField, stress, maxStress);
  const displacementLocation = locate(displacementField, displacement, maxDisplacement);
  if (!stressLocation && !displacementLocation) return {};
  return {
    peakLocations: {
      ...(stressLocation ? { stress: stressLocation } : {}),
      ...(displacementLocation ? { displacement: displacementLocation } : {})
    }
  };
}

function dynamicLoadProfileForCore(value: DynamicSolverSettings["loadProfile"]): DynamicLoadProfile {
  return value === "quasi_static" ? "quasiStatic" : value;
}
