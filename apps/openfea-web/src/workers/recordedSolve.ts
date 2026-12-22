import { trySolveOpenFeaCoreStudyAutomatic } from "@openfea/core-adapter/solve";
import { loadKernel } from "@openfea/kernel";
import type { RunVariantResult } from "@openfea/schema";
import { createSolveRecorder } from "../solveRecord";
import type { LocalSolveResult } from "./performanceProtocol";
import type { SolveWorkerSolvePayload } from "./solveProtocol";

type SolveOptions = Pick<Parameters<typeof trySolveOpenFeaCoreStudyAutomatic>[0], "hooks" | "kernel"> & {
  onVariantComplete?: (variant: RunVariantResult, surfaceMesh?: unknown) => void;
};

/**
 * Solves a request and stamps every result with a record of what was solved.
 * Only the solve worker, and the page where workers do not exist, load this.
 */
export async function solveRecorded(
  payload: SolveWorkerSolvePayload,
  { hooks, kernel, onVariantComplete }: SolveOptions
): Promise<{ ok: true; result: LocalSolveResult; solverBackend: string } | { ok: false; reason: string; code?: string }> {
  await loadKernel();
  const recorder = createSolveRecorder(payload);
  const startedAt = performance.now();
  const outcome = await trySolveOpenFeaCoreStudyAutomatic({
    study: payload.study,
    sourceStudies: payload.sourceStudies,
    runId: payload.runId,
    displayModel: payload.displayModel,
    customMaterials: payload.customMaterials,
    hooks,
    kernel,
    onVariantComplete: (variant, surfaceMesh, diagnostics) => onVariantComplete?.(recorder.variant(variant, surfaceMesh, diagnostics), surfaceMesh)
  });
  if (!outcome.ok) return outcome;
  const solveMs = performance.now() - startedAt;
  return { ok: true, result: recorder.result(outcome.result, { solvedAt: new Date().toISOString(), solveMs }), solverBackend: outcome.solverBackend };
}
