/**
 * Browser-local OpenFEA Core solve pipeline.
 *
 * Mirrors the retired OpenCAE Core Cloud runner's /solve pipeline (Core Cloud
 * RUNNER_VERSION 0.1.6; the cloud service itself was retired in 2026-07 —
 * see docs/cloud-retirement.md) step for step from model validation onward:
 *
 *   validateModelJson -> boundedSolverSettings -> solveCoreStatic/solveCoreDynamic
 *     -> stampProvenance -> validateCoreResult -> postprocess diagnostics
 *
 * The golden fixtures in apps/openfea-web/src/testdata/core-cloud-golden are the
 * parity oracle: running this pipeline with CLOUD_SOLVER_LIMITS over a fixture's
 * solved model must reproduce the recorded response numerically (runnerVersion
 * differs by design: the browser stamps "browser-<web app version>").
 */
import {
  MAX_MODE_COUNT,
  OPENFEA_CORE_VERSION,
  validateCoreResult,
  validateModelJson,
  type CoreResultValidationReport,
  type CoreStructuralSolveResult,
  type CoreSolveResult,
  type OpenFEAModelJson
} from "@openfea/core";
import {
  combineStaticLinearTetResults,
  needsNonlinearSolve,
  solveDynamicLinearTetLoadCases,
  solveCoreBuckling,
  solveCoreDynamic,
  solveCoreHarmonic,
  solveCoreModal,
  solveCoreNonlinear,
  solveCoreStatic,
  solveStaticLinearTetLoadCases,
  stageHooks,
  structuralDofLimitError,
  type CpuSolverOptions,
  type SolverHooks
} from "@openfea/solver-cpu";
import { BROWSER_SOLVE_LIMITS, CLOUD_SOLVER_LIMITS, type SolveLimits } from "./limits";

export type { SolveProgressEvent, SolverHooks } from "@openfea/solver-cpu";
export { BROWSER_SOLVE_LIMITS, CLOUD_SOLVER_LIMITS, type SolveLimits } from "./limits";

/** Version stamp for the CPU solver package used by this browser pipeline. */
export const SOLVER_CPU_VERSION = "0.1.5";
/**
 * Browser runner stamp identifying the in-browser pipeline and the web app
 * release it shipped with. Keep the suffix in sync with
 * apps/openfea-web/package.json.
 */
export const BROWSER_RUNNER_VERSION = "browser-0.1.0";

export type CorePipelineAnalysisType = "static_stress" | "dynamic_structural" | "modal_analysis" | "linear_buckling" | "harmonic_response";

const DEFAULT_BUCKLING_MODES = 3;

export type CorePipelineSolverSettings = Record<string, unknown> & {
  stepIndex?: number;
  maxDofs?: number;
  maxIterations?: number;
  tolerance?: number;
  maxFrames?: number;
  startTime?: number;
  endTime?: number;
  timeStep?: number;
  outputInterval?: number;
  allowPreview?: boolean;
  modeCount?: number;
  /** Steps a nonlinear static solve applies the load in. */
  loadSteps?: number;
  /** Sweep of a frequency response, in Hz. */
  minimumFrequency?: number;
  maximumFrequency?: number;
  frequencyCount?: number;
  /**
   * Populated by boundedSolverSettings whenever a requested dynamic setting was
   * clamped by resource limits. Each entry records { requested, applied } so
   * callers can surface "the solve was shortened/coarsened" instead of silently
   * delivering fewer frames or a shorter interval than asked.
   */
  truncation?: Partial<Record<"maxFrames" | "endTime" | "timeStep" | "outputInterval" | "tolerance", { requested: number; applied: number }>>;
};

/**
 * Rough per-implicit-step wall-clock calibration (ms) for browser dynamic solves
 * at the local structured-block density (~24k DOFs, warm-started CG). Callers
 * should replace it with a measured value when they have one; this default only
 * feeds planning estimates, never result values.
 */
export const DEFAULT_DYNAMIC_MS_PER_STEP = 15;

export function estimateDynamicRuntime({ steps, calibratedMsPerStep = DEFAULT_DYNAMIC_MS_PER_STEP }: {
  steps: number;
  calibratedMsPerStep?: number;
}): { steps: number; calibratedMsPerStep: number; estimatedMs: number } {
  const safeSteps = Number.isFinite(steps) && steps > 0 ? Math.ceil(steps) : 0;
  const perStep = Number.isFinite(calibratedMsPerStep) && calibratedMsPerStep > 0
    ? calibratedMsPerStep
    : DEFAULT_DYNAMIC_MS_PER_STEP;
  return { steps: safeSteps, calibratedMsPerStep: perStep, estimatedMs: Math.round(safeSteps * perStep) };
}

/** Integration steps a bounded dynamic solve will run (before output decimation). */
export function dynamicIntegrationSteps(settings: { startTime?: number; endTime?: number; timeStep?: number }): number {
  const startTime = finiteNumber(settings.startTime) ?? 0;
  const endTime = finiteNumber(settings.endTime) ?? 0;
  const timeStep = finiteNumber(settings.timeStep) ?? 0;
  if (timeStep <= 0 || endTime <= startTime) return 0;
  return Math.ceil((endTime - startTime) / timeStep);
}

export type CorePipelineError = {
  code: string;
  message: string;
  report?: unknown;
};

export type CorePipelineOutcome =
  | { ok: true; result: CoreSolveResult }
  | {
      ok: false;
      /** HTTP status the deployed runner would have answered with. */
      status: number;
      error: CorePipelineError;
      diagnostics?: unknown[];
      artifacts?: Record<string, unknown>;
    };

export type StaticPipelineCase = { id: string; stepIndex: number };
export type StaticPipelineCombination = {
  id: string;
  factors: Array<{ caseId: string; factor: number }>;
};
export type StaticVariantPipelineOutcome =
  | {
      ok: true;
      cases: Array<{ id: string; result: CoreStructuralSolveResult }>;
      combinations: Array<{ id: string; result: CoreStructuralSolveResult }>;
    }
  | {
      ok: false;
      status: number;
      error: CorePipelineError;
      diagnostics?: unknown[];
      caseId?: string;
      combinationId?: string;
    };

export type DynamicPipelineCase = { id: string; stepIndex: number };
export type DynamicVariantPipelineOutcome =
  | { ok: true; cases: Array<{ id: string; result: CoreStructuralSolveResult }> }
  | { ok: false; status: number; error: CorePipelineError; diagnostics?: unknown[]; caseId?: string };

export type SolveStudyModelWithCorePipelineInput = {
  model: OpenFEAModelJson;
  analysisType: CorePipelineAnalysisType;
  solverSettings?: CorePipelineSolverSettings;
  /** Resource limits; defaults to BROWSER_SOLVE_LIMITS. Parity tests pass CLOUD_SOLVER_LIMITS. */
  limits?: SolveLimits;
  hooks?: SolverHooks;
  /** Numerical kernel to solve with, for example one with helper threads. */
  kernel?: CpuSolverOptions["kernel"];
  /** Provenance runnerVersion stamp; defaults to BROWSER_RUNNER_VERSION. */
  runnerVersion?: string;
  /**
   * Diagnostics/artifacts produced by an upstream geometry->model step (the
   * runner's prepareSolveInput). The parity harness feeds the fixture's
   * recorded mesh diagnostics through here; the browser adapter has no
   * geometry step yet and passes nothing.
   */
  preparedDiagnostics?: unknown[];
  preparedArtifacts?: Record<string, unknown>;
};

export function solveStudyModelWithCorePipeline(input: SolveStudyModelWithCorePipelineInput): CorePipelineOutcome {
  const limits = input.limits ?? BROWSER_SOLVE_LIMITS;
  const runnerVersion = input.runnerVersion ?? BROWSER_RUNNER_VERSION;
  const prepared: PreparedState = {
    diagnostics: [...(input.preparedDiagnostics ?? [])],
    artifacts: input.preparedArtifacts ? { ...input.preparedArtifacts } : undefined
  };

  if (input.solverSettings?.allowPreview) {
    return failure(400, { code: "preview-disabled", message: "OpenFEA Core browser pipeline does not allow preview solvers." });
  }

  const model = input.model;
  const validation = validateModelJson(model);
  if (!validation.ok) {
    appendPreparedPhase(prepared, phaseDiagnostic("validation", "failed", "OpenFEA Core model validation failed.", {
      code: "validation-failed",
      errorCount: validation.errors.length
    }));
    return {
      ok: false,
      status: model.meshProvenance?.meshSource === "display_bounds_proxy" ? 400 : 422,
      error: {
        code: "validation-failed",
        message: "Input model failed OpenFEA Core validation.",
        report: validation
      },
      diagnostics: prepared.diagnostics,
      artifacts: prepared.artifacts
    };
  }
  appendPreparedPhase(prepared, phaseDiagnostic("validation", "complete", "OpenFEA Core model validated.", {
    code: "core-model-validated"
  }));
  appendPreparedPhase(prepared, phaseDiagnostic("solve", "started", "OpenFEA Core solve started.", {
    code: "core-solve-started"
  }));
  const solverSettings = boundedSolverSettings(input.analysisType, input.solverSettings, model, limits);
  prepared.diagnostics.push(resourceLimitsDiagnostic(input.analysisType, solverSettings));
  const limitsDeviation = browserLimitsDeviationDiagnostic(limits);
  if (limitsDeviation) prepared.diagnostics.push(limitsDeviation);

  if (input.analysisType === "dynamic_structural") {
    const guard = dynamicBudgetGuard(model, solverSettings, limits);
    if (guard) {
      appendPreparedPhase(prepared, phaseDiagnostic("solve", "failed", guard.message, { code: guard.code }));
      return {
        ok: false,
        status: 422,
        error: guard,
        diagnostics: prepared.diagnostics,
        artifacts: prepared.artifacts
      };
    }
  }

  const result = solveAnalysis(input.analysisType, model, { ...solverSettings, hooks: input.hooks, kernel: input.kernel });

  if (!result.ok) {
    appendPreparedPhase(prepared, phaseDiagnostic("solve", "failed", result.error.message, {
      code: result.error.code
    }));
    return {
      ok: false,
      status: solveFailureStatus(result.error),
      error: result.error,
      diagnostics: [...prepared.diagnostics, ...(result.diagnostics ? [result.diagnostics] : [])],
      artifacts: prepared.artifacts
    };
  }
  appendPreparedPhase(prepared, phaseDiagnostic("solve", "complete", "OpenFEA Core solve completed.", {
    code: "core-solve-complete"
  }));

  const stamped = stampLocalBrowserProvenance(result.result, runnerVersion, prepared.diagnostics, prepared.artifacts ?? {});
  const resultValidation = validateCoreResult(stamped);
  if (!resultValidation.ok) {
    return {
      ok: false,
      status: 500,
      error: {
        code: "result-validation-failed",
        message: coreResultValidationFailureMessage(resultValidation),
        report: resultValidation
      },
      diagnostics: stamped.diagnostics,
      artifacts: stamped.artifacts as Record<string, unknown> | undefined
    };
  }
  stamped.diagnostics.push(phaseDiagnostic("postprocess", "complete", "OpenFEA Core result postprocessed.", {
    code: "result-postprocessed"
  }));
  if (stamped.artifacts?.meshSummary && typeof stamped.artifacts.meshSummary === "object") {
    const meshSummary = stamped.artifacts.meshSummary as { phaseDiagnostics?: unknown[] };
    meshSummary.phaseDiagnostics = [
      ...((meshSummary.phaseDiagnostics ?? []) as unknown[]),
      phaseDiagnostic("postprocess", "complete", "OpenFEA Core result postprocessed.", {
        code: "result-postprocessed"
      })
    ];
  }

  return { ok: true, result: stamped };
}

function solveAnalysis(analysisType: CorePipelineAnalysisType, model: OpenFEAModelJson, settings: CorePipelineSolverSettings & Pick<CpuSolverOptions, "hooks" | "kernel">) {
  switch (analysisType) {
    case "static_stress":
      return needsNonlinearSolve(model)
        ? solveCoreNonlinear(model, { ...settings })
        : solveCoreStatic(model, { ...settings, method: "sparse", solverMode: "sparse" });
    case "dynamic_structural":
      return solveCoreDynamic(model, settings);
    case "modal_analysis":
      return solveCoreModal(model, settings);
    case "linear_buckling":
      return solveCoreBuckling(model, { ...settings, modeCount: settings.modeCount ?? DEFAULT_BUCKLING_MODES });
    case "harmonic_response":
      return solveCoreHarmonic(model, {
        ...settings,
        minimumHz: finiteNumber(settings.minimumFrequency) ?? 0,
        maximumHz: finiteNumber(settings.maximumFrequency) ?? Number.NaN,
        pointCount: positiveInteger(settings.frequencyCount),
        dampingRatio: finiteNumber(settings.dampingRatio) ?? Number.NaN
      });
  }
}

/**
 * Static multi-case pipeline. All cases share one prepared and factored
 * stiffness matrix; combinations are formed from raw vectors/tensors before any derived stress scalar is rebuilt.
 */
export function solveStaticVariantsWithCorePipeline(input: {
  model: OpenFEAModelJson;
  cases: StaticPipelineCase[];
  combinations?: StaticPipelineCombination[];
  solverSettings?: CorePipelineSolverSettings;
  limits?: SolveLimits;
  hooks?: SolverHooks;
  /** Numerical kernel to solve with, for example one with helper threads. */
  kernel?: CpuSolverOptions["kernel"];
  runnerVersion?: string;
}): StaticVariantPipelineOutcome {
  const validation = validateModelJson(input.model);
  if (!validation.ok) {
    return { ok: false, status: 422, error: { code: "validation-failed", message: "Input model failed OpenFEA Core validation.", report: validation } };
  }
  if (!input.cases.length) {
    return { ok: false, status: 422, error: { code: "missing-load-cases", message: "At least one enabled static load case is required." } };
  }
  const steps = input.cases.map((loadCase) => ({ loadCase, step: input.model.steps[loadCase.stepIndex] }));
  if (steps.some(({ step }) => step?.type !== "staticLinear")) {
    return { ok: false, status: 422, error: { code: "invalid-step", message: "Every static load case must reference a staticLinear step." } };
  }
  const staticSteps = steps.map(({ loadCase, step }) => ({ loadCase, step: step! as Extract<typeof step, { type: "staticLinear" }> }));
  const boundaryConditions = staticSteps[0]!.step.boundaryConditions;
  if (staticSteps.some(({ step }) => !sameStrings(step.boundaryConditions, boundaryConditions))) {
    return { ok: false, status: 422, error: { code: "case-support-mismatch", message: "Static load cases must share identical supports." } };
  }
  const limits = input.limits ?? BROWSER_SOLVE_LIMITS;
  const settings = boundedSolverSettings("static_stress", input.solverSettings, input.model, limits);
  const limitsDeviation = browserLimitsDeviationDiagnostic(limits);
  const diagnostics: unknown[] = [
    resourceLimitsDiagnostic("static_stress", settings),
    ...(limitsDeviation ? [limitsDeviation] : [])
  ];
  if (needsNonlinearSolve(input.model)) return solveNonlinearVariants(input, staticSteps.map(({ loadCase, step }) => ({ ...loadCase, loads: step.loads })), settings, diagnostics);
  const batch = solveStaticLinearTetLoadCases(
    input.model,
    boundaryConditions,
    staticSteps.map(({ loadCase, step }) => ({ id: loadCase.id, loadNames: step.loads })),
    {
      method: "sparse",
      solverMode: "sparse",
      maxDofs: settings.maxDofs,
      maxIterations: settings.maxIterations,
      tolerance: settings.tolerance,
      hooks: input.hooks,
      kernel: input.kernel
    }
  );
  if (!batch.ok) {
    return {
      ok: false,
      status: solveFailureStatus(batch.error),
      error: batch.error,
      diagnostics: [...diagnostics, ...(batch.diagnostics ? [batch.diagnostics] : [])],
      ...(batch.caseId ? { caseId: batch.caseId } : {})
    };
  }
  const runnerVersion = input.runnerVersion ?? BROWSER_RUNNER_VERSION;
  const cases = batch.cases.map((solvedCase) => ({
    id: solvedCase.id,
    result: stampAndValidateStaticVariant(solvedCase.result.coreResult!, runnerVersion, diagnostics)
  }));
  const rawByCaseId = new Map(batch.cases.map((solvedCase) => [solvedCase.id, solvedCase.result]));
  const combinations: Array<{ id: string; result: CoreStructuralSolveResult }> = [];
  for (const combination of input.combinations ?? []) {
    const terms = combination.factors.flatMap((factor) => {
      const result = rawByCaseId.get(factor.caseId);
      return result ? [{ factor: factor.factor, result }] : [];
    });
    if (terms.length !== combination.factors.length) {
      return { ok: false, status: 422, combinationId: combination.id, error: { code: "unknown-combination-case", message: `Load combination ${combination.id} references an unsolved or disabled case.` } };
    }
    const combined = combineStaticLinearTetResults(batch.prepared, terms, { visualizationSmoothing: settings.visualizationSmoothing as { iterations?: number; alpha?: number } | undefined });
    if (!combined.ok) {
      return { ok: false, status: 500, combinationId: combination.id, error: combined.error, diagnostics: combined.diagnostics ? [combined.diagnostics] : undefined };
    }
    combinations.push({
      id: combination.id,
      result: stampAndValidateStaticVariant(combined.result.coreResult!, runnerVersion, diagnostics)
    });
  }
  return { ok: true, cases, combinations };
}

/**
 * Contact that opens and materials that yield do not superpose, so every case
 * and every combination is a solve of its own with its loads scaled.
 */
function solveNonlinearVariants(
  input: Pick<Parameters<typeof solveStaticVariantsWithCorePipeline>[0], "model" | "combinations" | "hooks" | "kernel" | "runnerVersion">,
  cases: Array<StaticPipelineCase & { loads: string[] }>,
  settings: CorePipelineSolverSettings,
  diagnostics: unknown[]
): StaticVariantPipelineOutcome {
  const caseById = new Map(cases.map((loadCase) => [loadCase.id, loadCase]));
  const runnerVersion = input.runnerVersion ?? BROWSER_RUNNER_VERSION;
  const variants = [
    ...cases.map(({ id }) => ({ id, owner: { caseId: id }, factors: [{ caseId: id, factor: 1 }] })),
    ...(input.combinations ?? []).map(({ id, factors }) => ({ id, owner: { combinationId: id }, factors }))
  ];
  const solved: Array<{ id: string; result: CoreStructuralSolveResult }> = [];
  for (const { id, owner, factors } of variants) {
    if (factors.some((factor) => !caseById.has(factor.caseId))) {
      return { ok: false, status: 422, ...owner, error: { code: "unknown-combination-case", message: `Load combination ${id} references an unsolved or disabled case.` } };
    }
    const outcome = solveCoreNonlinear(input.model, {
      stepIndex: cases[0]!.stepIndex,
      loads: factors.flatMap(({ caseId, factor }) => caseById.get(caseId)!.loads.map((name) => ({ name, factor }))),
      loadSteps: positiveInteger(settings.loadSteps),
      maxDofs: settings.maxDofs,
      visualizationSmoothing: settings.visualizationSmoothing as CpuSolverOptions["visualizationSmoothing"],
      kernel: input.kernel,
      hooks: stageHooks(input.hooks, solved.length / variants.length, (solved.length + 1) / variants.length)
    });
    if (!outcome.ok) {
      return { ok: false, status: solveFailureStatus(outcome.error), ...owner, error: outcome.error, diagnostics };
    }
    solved.push({ id, result: stampAndValidateStaticVariant(outcome.result, runnerVersion, diagnostics) });
  }
  return { ok: true, cases: solved.slice(0, cases.length), combinations: solved.slice(cases.length) };
}

/** Dynamic cases share K/M and stream each completed case without retaining the aggregate transient payload. */
export function solveDynamicVariantsWithCorePipeline(input: {
  model: OpenFEAModelJson;
  cases: DynamicPipelineCase[];
  solverSettings?: CorePipelineSolverSettings;
  limits?: SolveLimits;
  hooks?: SolverHooks;
  /** Numerical kernel to solve with, for example one with helper threads. */
  kernel?: CpuSolverOptions["kernel"];
  runnerVersion?: string;
  onCaseComplete?: (entry: { id: string; result: CoreStructuralSolveResult }) => void;
}): DynamicVariantPipelineOutcome {
  const validation = validateModelJson(input.model);
  if (!validation.ok) {
    return { ok: false, status: 422, error: { code: "validation-failed", message: "Input model failed OpenFEA Core validation.", report: validation } };
  }
  if (!input.cases.length) {
    return { ok: false, status: 422, error: { code: "missing-load-cases", message: "At least one enabled dynamic load case is required." } };
  }
  const limits = input.limits ?? BROWSER_SOLVE_LIMITS;
  const settings = boundedSolverSettings("dynamic_structural", { ...input.solverSettings, stepIndex: input.cases[0]!.stepIndex }, input.model, limits);
  const guard = dynamicBudgetGuard(input.model, settings, limits);
  if (guard) return { ok: false, status: 422, error: guard };
  const limitsDeviation = browserLimitsDeviationDiagnostic(limits);
  const diagnostics: unknown[] = [
    resourceLimitsDiagnostic("dynamic_structural", settings),
    ...(limitsDeviation ? [limitsDeviation] : [])
  ];
  const runnerVersion = input.runnerVersion ?? BROWSER_RUNNER_VERSION;
  const firstCompleted: Array<{ id: string; result: CoreStructuralSolveResult }> = [];
  const solved = solveDynamicLinearTetLoadCases(
    input.model,
    input.cases,
    {
      ...settings,
      hooks: input.hooks,
      kernel: input.kernel,
      maxDofs: settings.maxDofs,
      maxIterations: settings.maxIterations,
      tolerance: settings.tolerance
    },
    (entry) => {
      const result = stampAndValidateStaticVariant(entry.result.coreResult!, runnerVersion, diagnostics);
      if (!firstCompleted.length) firstCompleted.push({ id: entry.id, result });
      input.onCaseComplete?.({ id: entry.id, result });
    },
    false
  );
  if (!solved.ok) {
    return {
      ok: false,
      status: solveFailureStatus(solved.error),
      error: solved.error,
      diagnostics: solved.diagnostics ? [...diagnostics, solved.diagnostics] : diagnostics,
      ...(solved.caseId ? { caseId: solved.caseId } : {})
    };
  }
  return { ok: true, cases: firstCompleted };
}

function stampAndValidateStaticVariant(
  result: CoreStructuralSolveResult,
  runnerVersion: string,
  diagnostics: unknown[]
): CoreStructuralSolveResult {
  const stamped = stampLocalBrowserProvenance(result, runnerVersion, diagnostics) as CoreStructuralSolveResult;
  const validation = validateCoreResult(stamped);
  if (!validation.ok) throw new Error(coreResultValidationFailureMessage(validation));
  return stamped;
}

function sameStrings(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function coreResultValidationFailureMessage(report: CoreResultValidationReport): string {
  return report.errors.some((error) => error.code === "surface-field-length-mismatch")
    ? "Solver surface field length does not match surface mesh node count."
    : "OpenFEA Core result failed surface field alignment validation.";
}

type PreparedState = {
  diagnostics: unknown[];
  artifacts?: Record<string, unknown>;
};

/** Failures that a change of the study or its mesh resolves. */
const STUDY_FAILURES = new Set(["actual-volume-mesh-required", "insufficient-modal-constraints", "max-dofs-exceeded", "factor-exceeds-memory"]);

function solveFailureStatus({ code }: { code: string }): number {
  return STUDY_FAILURES.has(code) ? 422 : 500;
}

function failure(status: number, error: CorePipelineError): CorePipelineOutcome {
  return { ok: false, status, error };
}

function appendPreparedPhase(prepared: PreparedState, diagnostic: Record<string, unknown>): void {
  prepared.diagnostics.push(diagnostic);
  const meshSummary = prepared.artifacts?.meshSummary;
  if (meshSummary && typeof meshSummary === "object") {
    const summary = meshSummary as { phaseDiagnostics?: unknown[] };
    summary.phaseDiagnostics = [...(summary.phaseDiagnostics ?? []), diagnostic];
  }
}

function phaseDiagnostic(phase: string, status: "started" | "complete" | "failed", message: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "core-local-phase",
    phase,
    status,
    message,
    ...extra
  };
}

/** Bound requested settings to the selected local solve limits. */
export function boundedSolverSettings(
  analysisType: CorePipelineAnalysisType,
  input: CorePipelineSolverSettings | undefined,
  model: OpenFEAModelJson,
  limits: SolveLimits
): CorePipelineSolverSettings {
  const selectedStep = model.steps?.[positiveInteger(input?.stepIndex) ?? 0];
  const dynamicStep = selectedStep?.type === "dynamicLinear" ? selectedStep : undefined;
  const settings: CorePipelineSolverSettings = {
    ...input,
    maxDofs: Math.min(positiveInteger(input?.maxDofs) ?? limits.maxDofs, limits.maxDofs),
    maxIterations: Math.min(positiveInteger(input?.maxIterations) ?? limits.maxIterations, limits.maxIterations),
    tolerance: Math.max(finiteNumber(input?.tolerance) ?? limits.tolerance, limits.tolerance)
  };
  if (analysisType === "dynamic_structural") {
    const requestedMaxFrames = positiveInteger(input?.maxFrames);
    // DOF-aware frame cap: the transient frame budget already scales with mesh
    // size (bytesPerFrame ~ nodes/elements), so large meshes get fewer frames
    // instead of exhausting the worker heap holding all Float64 frames.
    const dofAwareMaxFrames = Math.min(
      limits.maxFrames,
      transientFrameBudget(model, limits.transientFieldBytes)
    );
    settings.maxFrames = Math.min(requestedMaxFrames ?? dofAwareMaxFrames, dofAwareMaxFrames);
    if (requestedMaxFrames !== undefined && settings.maxFrames < requestedMaxFrames) {
      settings.truncation = {
        ...(settings.truncation ?? {}),
        maxFrames: { requested: requestedMaxFrames, applied: settings.maxFrames }
      };
    }
    const requestedEndTime = finiteNumber(input?.endTime) ?? finiteNumber(dynamicStep?.endTime);
    settings.endTime = Math.min(
      requestedEndTime ?? limits.endTimeSeconds,
      limits.endTimeSeconds
    );
    const requestedTimeStep = finiteNumber(input?.timeStep) ?? finiteNumber(dynamicStep?.timeStep);
    settings.timeStep = Math.max(
      requestedTimeStep ?? limits.minTimeStepSeconds,
      limits.minTimeStepSeconds
    );
    if (requestedTimeStep !== undefined && settings.timeStep > requestedTimeStep) {
      settings.truncation = {
        ...(settings.truncation ?? {}),
        timeStep: { requested: requestedTimeStep, applied: settings.timeStep }
      };
    }
    const requestedOutputInterval = finiteNumber(input?.outputInterval) ?? finiteNumber(dynamicStep?.outputInterval);
    const startTime = finiteNumber(input?.startTime) ?? finiteNumber(dynamicStep?.startTime) ?? 0;
    settings.startTime = startTime;
    // Too many frames for the memory are spread over the whole run. Ending it
    // sooner would also change the load, which follows the length of the run.
    const intervals = Math.max(settings.maxFrames - TRANSIENT_EXTRA_FRAMES, 1);
    const fitting = Math.ceil((settings.endTime - startTime) / intervals / settings.timeStep - 1e-9) * settings.timeStep;
    settings.outputInterval = Math.max(
      requestedOutputInterval ?? settings.timeStep,
      limits.minOutputIntervalSeconds,
      settings.timeStep,
      fitting
    );
    if (requestedOutputInterval !== undefined && settings.outputInterval > requestedOutputInterval) {
      settings.truncation = {
        ...(settings.truncation ?? {}),
        outputInterval: { requested: requestedOutputInterval, applied: settings.outputInterval }
      };
    }
    const requestedTolerance = finiteNumber(input?.tolerance);
    const appliedTolerance = settings.tolerance ?? limits.tolerance;
    if (requestedTolerance !== undefined && appliedTolerance > requestedTolerance) {
      settings.truncation = {
        ...(settings.truncation ?? {}),
        tolerance: { requested: requestedTolerance, applied: appliedTolerance }
      };
    }
  }
  if (analysisType === "modal_analysis" || analysisType === "linear_buckling") {
    const modalStep = selectedStep?.type === "modal" ? selectedStep : undefined;
    const fallback = analysisType === "modal_analysis" ? positiveInteger(modalStep?.modeCount) ?? 6 : DEFAULT_BUCKLING_MODES;
    settings.modeCount = Math.min(positiveInteger(input?.modeCount) ?? fallback, MAX_MODE_COUNT);
  }
  return settings;
}

/** Frames next to one per output interval: the start, a last one at the end time, and the two peaks in between. */
const TRANSIENT_EXTRA_FRAMES = 4;

// During result conversion each stored frame retains both the raw dynamic fields
// and the Core result fields. Budget the peak, not only the raw frame: nodal
// displacement/velocity/acceleration, stress, reactions and derived surface
// fields plus element strain/stress/von Mises/safety-factor fields, all Float64.
// Cap the frame count so a large mesh cannot exhaust the worker heap.
// The byte budget is configurable for deterministic fixture replay.
function transientFrameBudget(model: OpenFEAModelJson, transientFieldBytes: number): number {
  const nodes = Math.max(Math.floor((model.nodes?.coordinates?.length ?? 0) / 3), 1);
  const elements = Math.max(
    (model.elementBlocks ?? []).reduce((count, block) => {
      const nodesPerElement = block.type === "Tet10" ? 10 : 4;
      return count + Math.floor((block.connectivity?.length ?? 0) / nodesPerElement);
    }, 0),
    1
  );
  const bytesPerFrame = (nodes * 36 + elements * 17) * 8;
  return Math.max(Math.floor(transientFieldBytes / bytesPerFrame), TRANSIENT_EXTRA_FRAMES + 1);
}

function resourceLimitsDiagnostic(
  analysisType: CorePipelineAnalysisType,
  settings: CorePipelineSolverSettings
): Record<string, unknown> {
  return {
    id: "core-local-resource-limits",
    maxDofs: settings.maxDofs,
    maxIterations: settings.maxIterations,
    tolerance: settings.tolerance,
    ...(analysisType === "dynamic_structural"
      ? {
          maxFrames: settings.maxFrames,
          endTime: settings.endTime,
          timeStep: settings.timeStep,
          outputInterval: settings.outputInterval,
          ...(settings.truncation ? { truncation: settings.truncation } : {})
        }
      : settings.modeCount !== undefined
        ? { modeCount: settings.modeCount }
        : {})
  };
}

/**
 * Record the active browser limits whenever they differ from the historical
 * reference limits. Absent when replaying fixtures at those reference limits.
 */
function browserLimitsDeviationDiagnostic(limits: SolveLimits): Record<string, unknown> | undefined {
  const deviations: Record<string, { applied: number; reference: number }> = {};
  for (const key of Object.keys(CLOUD_SOLVER_LIMITS) as Array<keyof SolveLimits>) {
    if (limits[key] !== CLOUD_SOLVER_LIMITS[key]) {
      deviations[key] = { applied: limits[key], reference: CLOUD_SOLVER_LIMITS[key] };
    }
  }
  if (!Object.keys(deviations).length) return undefined;
  return {
    id: "browser-solve-limits",
    message: "The local browser solve is using its guarded resource limits.",
    deviations
  };
}

function dynamicBudgetGuard(
  model: OpenFEAModelJson,
  settings: CorePipelineSolverSettings,
  limits: SolveLimits
): CorePipelineError | undefined {
  const limitError = structuralDofLimitError(model.nodes?.coordinates?.length ?? 0, positiveInteger(settings.maxDofs) ?? limits.maxDofs);
  if (limitError) return limitError;
  const steps = dynamicIntegrationSteps(settings);
  if (steps > limits.maxTimeSteps) {
    const estimate = estimateDynamicRuntime({ steps });
    return {
      code: "dynamic-step-budget-exceeded",
      message: `Dynamic solve requires ${steps} integration steps, above the in-browser limit of ${limits.maxTimeSteps} ` +
        `(~${Math.round(estimate.estimatedMs / 1000)} s at ${estimate.calibratedMsPerStep} ms/step). ` +
        "Increase the time step or shorten the end time."
    };
  }
  return undefined;
}

/** Stamp the actual local solver identity and browser worker version. */
export function stampLocalBrowserProvenance(
  result: CoreSolveResult,
  runnerVersion: string,
  diagnostics: unknown[] = [],
  artifacts: Record<string, unknown> = {}
): CoreSolveResult {
  const provenance = {
    ...result.provenance,
    coreVersion: OPENFEA_CORE_VERSION,
    solverCpuVersion: SOLVER_CPU_VERSION,
    runnerVersion
  };
  const stampedArtifacts = {
    ...(result.artifacts ?? {}),
    ...artifacts
  };
  const stampedDiagnostics = [...diagnostics, ...result.diagnostics.map((diagnostic) => {
      if (!diagnostic || typeof diagnostic !== "object" || !("id" in diagnostic)) return diagnostic;
      if ((diagnostic as { id?: unknown }).id !== "core-solve-diagnostics") return diagnostic;
      return {
        ...diagnostic,
        coreVersion: OPENFEA_CORE_VERSION,
        solverCpuVersion: SOLVER_CPU_VERSION,
        runnerVersion
      };
    })];
  // Spreading a union loses which summary goes with which analysis.
  return {
    ...result,
    summary: { ...result.summary, provenance },
    provenance,
    artifacts: stampedArtifacts,
    diagnostics: stampedDiagnostics
  } as CoreSolveResult;
}

function positiveInteger(value: unknown): number | undefined {
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
  }
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
