import { solvePreviewSdofTet4Cpu } from "./dynamic-preview-sdof";
import { solveDynamicLinearTetMDOF } from "./dynamic-mdof";
import { solveModalLinearTet } from "./modal";
import { getNormalizedModel, solveStaticLinearTet } from "./solver";
import { validateCoreResult } from "@openfea/core";
import type { CoreBucklingSolveResult, CoreSolveResult, CoreStructuralSolveResult, NormalizedOpenFEAModel } from "@openfea/core";
import { solveLinearBuckling, type BucklingDiagnostics, type BucklingRequest } from "./buckling";
import { solveHarmonicResponse, type HarmonicDiagnostics, type HarmonicRequest } from "./harmonic";
import { solveStaticNonlinear, type NonlinearDiagnostics, type NonlinearRequest } from "./nonlinear";
import { bucklingCoreResultFromSolve, harmonicCoreResultFromSolve, nonlinearCoreResultFromSolve } from "./results";
import type {
  CoreDynamicSolveResult,
  CoreModalSolveResult,
  CoreStaticSolveResult,
  CpuSolverDiagnostics,
  CpuSolverError,
  CpuSolverInput,
  CpuSolverOptions,
  DynamicTet4CpuOptions,
  ModalCpuOptions,
  PreviewDynamicResult,
  PreviewDynamicSolveResult
} from "./types";

export function solveCoreStatic(
  model: CpuSolverInput,
  options: CpuSolverOptions = {}
): CoreStaticSolveResult {
  const meshError = actualMeshError(model);
  if (meshError) return meshError;
  const solved = solveStaticLinearTet(model, {
    ...options,
    method: "sparse",
    solverMode: "sparse"
  });
  return solved.ok ? validated("Static", solved.result.coreResult, solved.diagnostics) : solved;
}

export function solveCoreDynamic(
  model: CpuSolverInput,
  options: DynamicTet4CpuOptions = {}
): CoreDynamicSolveResult {
  const meshError = actualMeshError(model);
  if (meshError) return meshError;
  if (model.steps[options.stepIndex ?? 0]?.type !== "dynamicLinear") {
    return failure("invalid-dynamic-step", "Production dynamic solves require a dynamicLinear step. No preview fallback was used.");
  }
  const solved = solveDynamicLinearTetMDOF(model, options);
  return solved.ok ? validated("Dynamic", solved.result.coreResult, solved.diagnostics) : solved;
}

export function solveCoreModal(
  model: CpuSolverInput,
  options: ModalCpuOptions = {}
): CoreModalSolveResult {
  const meshError = actualMeshError(model);
  if (meshError) return meshError;
  if (model.steps[options.stepIndex ?? 0]?.type !== "modal") {
    return failure("invalid-modal-step", "Production modal solves require a modal step.");
  }
  const solved = solveModalLinearTet(model, options);
  return solved.ok ? validated("Modal", solved.result.coreResult, solved.diagnostics) : solved;
}

/**
 * A static step with contact that opens and slides, and materials that yield.
 * `loads` replaces those of the step, for combinations of load cases.
 */
export function solveCoreNonlinear(
  model: CpuSolverInput,
  options: CpuSolverOptions & Partial<Pick<NonlinearRequest, "loads" | "loadSteps">> = {}
): CoreAnalysisResult<CoreStructuralSolveResult, CpuSolverDiagnostics & { nonlinear: NonlinearDiagnostics }> {
  return onStaticStep(model, options, "Nonlinear", (normalized, step) => {
    const solved = solveStaticNonlinear(normalized, { ...step, ...(options.loads ? { loads: options.loads } : {}), loadSteps: options.loadSteps }, options);
    return solved.ok ? { ...solved, coreResult: nonlinearCoreResultFromSolve(normalized, solved.result, solved.diagnostics) } : solved;
  });
}

/** Load factors at which the loads of a static step buckle the part. */
export function solveCoreBuckling(
  model: CpuSolverInput,
  options: CpuSolverOptions & Pick<BucklingRequest, "modeCount">
): CoreAnalysisResult<CoreBucklingSolveResult, BucklingDiagnostics> {
  return onStaticStep(model, options, "Buckling", (normalized, step) => {
    const solved = solveLinearBuckling(normalized, { ...step, modeCount: options.modeCount }, options);
    return solved.ok ? { ...solved, coreResult: bucklingCoreResultFromSolve(normalized, solved) } : solved;
  });
}

/** Steady vibration when the loads of a static step vary at each frequency of a range. */
export function solveCoreHarmonic(
  model: CpuSolverInput,
  options: CpuSolverOptions & Pick<HarmonicRequest, "minimumHz" | "maximumHz" | "pointCount" | "dampingRatio" | "baseAcceleration">
): CoreAnalysisResult<CoreStructuralSolveResult, HarmonicDiagnostics> {
  return onStaticStep(model, options, "Frequency response", (normalized, step) => {
    const { minimumHz, maximumHz, pointCount, dampingRatio, baseAcceleration } = options;
    const solved = solveHarmonicResponse(normalized, { ...step, minimumHz, maximumHz, pointCount, dampingRatio, baseAcceleration }, options);
    return solved.ok ? { ...solved, coreResult: harmonicCoreResultFromSolve(normalized, solved) } : solved;
  });
}

type CoreAnalysisResult<R, D> =
  | { ok: true; result: R; diagnostics: D }
  | { ok: false; error: CpuSolverError; diagnostics?: Partial<D> };

/** Solves the supports and loads of the selected static step, on real meshes only. */
function onStaticStep<R extends CoreSolveResult, D>(
  input: CpuSolverInput,
  options: CpuSolverOptions,
  label: string,
  solve: (
    model: NormalizedOpenFEAModel,
    step: { boundaryConditions: string[]; loads: string[] }
  ) => { ok: true; coreResult: R; diagnostics: D } | { ok: false; error: CpuSolverError }
): CoreAnalysisResult<R, D> {
  const meshError = actualMeshError(input);
  if (meshError) return meshError;
  const normalized = getNormalizedModel(input);
  if (!normalized.ok) return normalized;
  const step = normalized.model.steps[options.stepIndex ?? 0];
  if (step?.type !== "staticLinear") return failure("invalid-step", `${label} solves require a staticLinear step.`);
  const solved = solve(normalized.model, { boundaryConditions: step.boundaryConditions, loads: step.loads });
  return solved.ok ? validated(label, solved.coreResult, solved.diagnostics) : solved;
}

function validated<R extends CoreSolveResult, D>(label: string, result: R | undefined, diagnostics: D): CoreAnalysisResult<R, D> {
  if (!result) {
    return { ok: false, error: { code: "missing-core-result", message: `${label} solve completed without a CoreSolveResult.` }, diagnostics };
  }
  const report = validateCoreResult(result);
  if (report.ok) return { ok: true, result, diagnostics };
  return { ok: false, error: { code: "result-validation-failed", message: `${label} Core result failed validation.`, report }, diagnostics };
}

function failure(code: string, message: string): { ok: false; error: CpuSolverError } {
  return { ok: false, error: { code, message } };
}

export function solveCorePreviewDynamic(
  model: CpuSolverInput,
  options: DynamicTet4CpuOptions = {}
): PreviewDynamicSolveResult {
  const result = solvePreviewSdofTet4Cpu(model, options);
  if (!result.ok) return result;
  const provenance = result.result.staticResult.provenance ?? {
    kind: "local_estimate" as const,
    solver: "opencae-core-preview-sdof" as const,
    resultSource: "computed_preview" as const,
    meshSource: "structured_block_core" as const
  };
  const previewResult: PreviewDynamicResult = {
    ...result.result,
    preview: true,
    provenance
  };
  return {
    ok: true,
    result: previewResult,
    diagnostics: result.diagnostics
  };
}

function actualMeshError(
  model: CpuSolverInput
): { ok: false; error: { code: string; message: string } } | undefined {
  if (model.meshProvenance?.meshSource === "display_bounds_proxy") {
    return {
      ok: false,
      error: {
        code: "actual-volume-mesh-required",
        message: "OpenFEA Core requires an actual volume mesh for this solve. No estimate fallback was used."
      }
    };
  }
  if (
    model.meshProvenance?.kind === "local_estimate" ||
    model.meshProvenance?.resultSource === "computed_preview" ||
    model.meshProvenance?.solver === "opencae-core-preview-sdof"
  ) {
    return {
      ok: false,
      error: {
        code: "preview-provenance-not-allowed",
        message: "Production OpenFEA Core solves reject preview and local-estimate provenance. No preview fallback was used."
      }
    };
  }
  return undefined;
}
