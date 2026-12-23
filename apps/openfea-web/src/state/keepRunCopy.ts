import { classifyResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import type { RunVariantResult } from "@openfea/schema";
import { saveRunCopy, type RunPicture } from "../lib/runCopyStore";
import { createRunCopy, packCasePicture, packSurface, pictureBytes, type PackedCasePicture, type RunCopyCase } from "../runCopy";
import { ownRunIds } from "../runHistory";
import type { DocumentState } from "./projectDocument";
import type { FinishedRun } from "./runController";

type LoadCaseResult = Pick<RunVariantResult, "summary" | "fields">;

/**
 * Keeps a light copy of a run that just finished. `document` is the project it is now part of.
 * Load cases of a run over time are stored one by one. They are read back the same way, and only
 * their pictures are held: each of them can have hundreds of megabytes of fields.
 */
export async function keepRunCopy({ runId, bundle, ...inputs }: FinishedRun, document: Pick<DocumentState, "project" | "undo" | "redo">, loadCase: (runId: string, caseId: string) => Promise<LoadCaseResult>): Promise<void> {
  if (!document.project || classifyResultProvenance(bundle.summary.provenance) !== "production_fea") return;
  const { variants = [], variantRefs = variants, surfaceMesh } = bundle;
  const cases: RunCopyCase[] = [];
  const loadedPictures = new Map<string, PackedCasePicture | null>();
  for (const { id, name, kind, caseId, combinationId } of variantRefs) {
    const held = variants.find((variant) => variant.id === id);
    const solved = held ?? await loadCase(runId, id);
    if (!held && surfaceMesh) loadedPictures.set(id, packCasePicture(solved, surfaceMesh));
    cases.push({ id, name, kind, ...(caseId ? { caseId } : {}), ...(combinationId ? { combinationId } : {}), summary: solved.summary });
  }
  if (!cases.length) cases.push({ id: "", name: "", summary: bundle.summary });

  function* pictures(): Generator<RunPicture> {
    if (!surfaceMesh) return;
    const surface = packSurface(surfaceMesh);
    yield { content: surface, bytes: pictureBytes(surface) };
    for (const { id } of [...cases].sort(byWeight)) {
      const picture = loadedPictures.has(id) ? loadedPictures.get(id) : packCasePicture(variants.find((variant) => variant.id === id) ?? bundle, surfaceMesh);
      if (picture) yield { caseId: id, content: picture, bytes: pictureBytes(picture) };
    }
  }

  await saveRunCopy(createRunCopy({ ...inputs, runId }, cases, bundle.solverMeshSummary), pictures(), ownRunIds(document));
}

/** What a comparison opens on comes first, for a run whose pictures do not all fit. */
function byWeight(left: RunCopyCase, right: RunCopyCase): number {
  const isEnvelope = ({ kind }: RunCopyCase) => Number(kind === "envelope");
  const stress = ({ summary }: RunCopyCase) => (isStructuralResultSummary(summary) ? summary.maxStress : 0);
  return isEnvelope(right) - isEnvelope(left) || stress(right) - stress(left);
}
