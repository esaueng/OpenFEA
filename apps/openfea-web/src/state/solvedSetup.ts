import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import type { RunToCopy } from "../runCopy";
import { studyById, type DocumentState } from "./projectDocument";
import type { ResultSession } from "./resultSession";
import { runInputsSignature } from "./runInputs";

/**
 * What the results of a study were solved with: the study as it is, or as undo or redo would bring it back.
 * Null where it was edited beyond that.
 */
export function solvedSetup({ project, displayModel, undo, redo }: Pick<DocumentState, "project" | "displayModel" | "undo" | "redo">, studyId: string, { inputsSignature }: ResultSession): Omit<RunToCopy, "runId"> | null {
  if (!project || !displayModel) return null;
  const states = [project, ...[...undo].reverse().map((entry) => entry.project), ...[...redo].reverse().map((entry) => entry.project)];
  for (const state of states) {
    const study = studyById(state, studyId);
    if (!study) continue;
    // A mesh that was made since is no edit that undo takes back. Results of a file came without one.
    const meshless = { ...study, meshSettings: meshSettingsWithoutMesh(study.meshSettings) };
    if ([study, meshless].some((candidate) => runInputsSignature(state, candidate, displayModel) === inputsSignature)) return { project: state, study, displayModel };
  }
  return null;
}
