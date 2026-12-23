import { classifyResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import type { RunVariantResult } from "@openfea/schema";
import { loadRunCopy, saveRunCopy, type RunPicture } from "../lib/runCopyStore";
import { createRunCopy, packCasePicture, packSurface, pictureBytes, type PackedCasePicture, type RunCopyCase } from "../runCopy";
import { copyKeysOf } from "../runHistory";
import type { DocumentState } from "./projectDocument";
import { resultBundleForSession, resultsCameWithFile, type ResultSession } from "./resultSession";
import type { FinishedRun } from "./runController";
import { solvedSetup } from "./solvedSetup";

type LoadCaseResult = Pick<RunVariantResult, "summary" | "fields">;

/**
 * Keeps a light copy of results that a new run takes the place of, where none was made of them:
 * they came with a file, or from an earlier version. `before` is the project they were shown in.
 */
export async function keepReplacedCopy(session: ResultSession, before: DocumentState, studyId: string, document: Parameters<typeof keepRunCopy>[1], loadCase: Parameters<typeof keepRunCopy>[2]): Promise<void> {
  const bundle = resultBundleForSession(session);
  const setup = solvedSetup(before, studyId, session);
  if (!bundle || !setup) return;
  if (resultsCameWithFile(session)) return keepRunCopy({ ...setup, runId: session.storedAs!, bundle: { ...bundle, variantRefs: bundle.variants } }, document, loadCase);
  if (!(await loadRunCopy(session.runId))) await keepRunCopy({ ...setup, runId: session.runId, bundle }, document, loadCase);
}

/**
 * Keeps a light copy of a run that just finished. `document` is the project it is now part of.
 * Load cases of a run over time are stored one by one. They are read back the same way, and only
 * their pictures are held: each of them can have hundreds of megabytes of fields.
 */
export async function keepRunCopy({ runId, bundle, ...inputs }: FinishedRun, document: Pick<DocumentState, "project" | "undo" | "redo">, loadCase: (runId: string, caseId: string) => Promise<LoadCaseResult>): Promise<void> {
  if (!document.project || !["production_fea", "imported_file"].includes(classifyResultProvenance(bundle.summary.provenance))) return;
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

  await saveRunCopy(createRunCopy({ ...inputs, runId }, cases, bundle.solverMeshSummary), pictures(), copyKeysOf(document));
}

/** What a comparison opens on comes first, for a run whose pictures do not all fit. */
function byWeight(left: RunCopyCase, right: RunCopyCase): number {
  const isEnvelope = ({ kind }: RunCopyCase) => Number(kind === "envelope");
  const stress = ({ summary }: RunCopyCase) => (isStructuralResultSummary(summary) ? summary.maxStress : 0);
  return isEnvelope(right) - isEnvelope(left) || stress(right) - stress(left);
}
