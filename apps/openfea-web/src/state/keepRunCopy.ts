import { classifyResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import type { Project, RunVariantResult } from "@openfea/schema";
import { saveRunCopy, type RunPicture } from "../lib/runCopyStore";
import { createRunCopy, packCasePicture, packSurface, pictureBytes, type PackedCasePicture, type RunCopyCase } from "../runCopy";
import { ownRunIds } from "../runHistory";
import type { FinishedRun } from "./runController";

type LoadCaseResult = Pick<RunVariantResult, "summary" | "fields">;

/**
 * Keeps a light copy of a run that just finished. `current` is the project it is now part of.
 * Load cases of a run over time are stored one by one and are read back the same way.
 */
export async function keepRunCopy({ runId, bundle, ...inputs }: FinishedRun, current: Project | null, loadCase: (runId: string, caseId: string) => Promise<LoadCaseResult>): Promise<void> {
  if (!current || classifyResultProvenance(bundle.summary.provenance) !== "production_fea") return;
  const { variants = [], variantRefs = variants, surfaceMesh } = bundle;
  const cases: RunCopyCase[] = [];
  const pictureOf = new Map<string, () => PackedCasePicture | null>();
  const add = (kept: Omit<RunCopyCase, "summary">, { summary, fields }: LoadCaseResult, isInMemory: boolean) => {
    cases.push({ ...kept, summary });
    const pack = () => surfaceMesh ? packCasePicture({ summary, fields }, surfaceMesh) : null;
    const packed = isInMemory ? undefined : pack();
    pictureOf.set(kept.id, packed === undefined ? pack : () => packed);
  };
  for (const { id, name, kind, caseId, combinationId } of variantRefs) {
    const held = variants.find((variant) => variant.id === id);
    add({ id, name, kind, ...(caseId ? { caseId } : {}), ...(combinationId ? { combinationId } : {}) }, held ?? await loadCase(runId, id), held !== undefined);
  }
  if (!cases.length) add({ id: "", name: "" }, bundle, true);

  function* pictures(): Generator<RunPicture> {
    if (!surfaceMesh) return;
    const surface = packSurface(surfaceMesh);
    yield { content: surface, bytes: pictureBytes(surface) };
    for (const { id } of [...cases].sort(byWeight)) {
      const picture = pictureOf.get(id)!();
      if (picture) yield { caseId: id, content: picture, bytes: pictureBytes(picture) };
    }
  }

  await saveRunCopy(createRunCopy({ ...inputs, runId }, cases, bundle.solverMeshSummary), pictures(), ownRunIds(current));
}

/** What a comparison opens on comes first, for a run whose pictures do not all fit. */
function byWeight(left: RunCopyCase, right: RunCopyCase): number {
  const isEnvelope = ({ kind }: RunCopyCase) => Number(kind === "envelope");
  const stress = ({ summary }: RunCopyCase) => (isStructuralResultSummary(summary) ? summary.maxStress : 0);
  return isEnvelope(right) - isEnvelope(left) || stress(right) - stress(left);
}
