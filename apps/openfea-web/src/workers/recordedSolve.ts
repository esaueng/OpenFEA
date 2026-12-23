import { trySolveOpenFeaCoreStudyAutomatic } from "@openfea/core-adapter/solve";
import { loadKernel } from "@openfea/kernel";
import type { ResultSummary, RunVariantResult } from "@openfea/schema";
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
  /** Of the cases that leave this solve one by one. */
  const summaries = new Map<string, ResultSummary>();
  const startedAt = performance.now();
  const outcome = await trySolveOpenFeaCoreStudyAutomatic({
    study: payload.study,
    sourceStudies: payload.sourceStudies,
    runId: payload.runId,
    displayModel: payload.displayModel,
    customMaterials: payload.customMaterials,
    hooks,
    kernel,
    onVariantComplete: (variant, surfaceMesh, diagnostics) => {
      const recorded = recorder.variant(variant, surfaceMesh, diagnostics);
      summaries.set(recorded.id, recorded.summary);
      onVariantComplete?.(recorded, surfaceMesh);
    }
  });
  if (!outcome.ok) return outcome;
  const solveMs = performance.now() - startedAt;
  const result = recorder.result(outcome.result, { solvedAt: new Date().toISOString(), solveMs });
  const variantRefs = result.variantRefs?.map((reference) => ({ ...reference, ...(summaries.has(reference.id) ? { summary: summaries.get(reference.id) } : {}) }));
  return { ok: true, result: { ...result, ...(variantRefs ? { variantRefs } : {}) }, solverBackend: outcome.solverBackend };
}
