import type { Constraint, DisplayFace, Study } from "@openfea/schema";
import { namedSelectionAssignmentTarget } from "../namedSelections";
import { newSupport, type SupportOptions } from "../supportEntries";
import { supportDisplayLabels } from "../supportLabels";
import { movedMessage, patchedStudy, selectionPatchForFace, type StudyEdit } from "./studyEdit";

/**
 * Adds a support to the picked face, or to the reused named selection while the
 * working selection is still exactly that selection. `rejected` explains why
 * nothing was added.
 */
export function addSupportToStudy(
  study: Study,
  input: {
    selectionRef: string | undefined;
    selectionRefs?: readonly string[];
    boundNamedSelectionId?: string | null;
    options?: SupportOptions;
  }
): StudyEdit | { rejected: string } {
  const target = namedSelectionAssignmentTarget(study, input.boundNamedSelectionId, input.selectionRef, input.selectionRefs);
  const options = input.options ?? { type: "fixed" };
  const reused = target.selectionRef !== input.selectionRef ? study.namedSelections.find((item) => item.id === target.selectionRef) : undefined;
  if (reused && study.constraints.some((item) => item.selectionRef === reused.id && item.type === options.type)) {
    return { rejected: `${reused.name} already has this support. Edit or remove it in the list.` };
  }
  const selectionRef = target.selectionRef
    ?? (options.type === "fixed" ? study.namedSelections.find((selection) => selection.entityType === "face")?.id ?? "selection-fixed-face" : "");
  const { constraint, message } = newSupport(study.constraints, options, selectionRef, target.selectionRefs);
  return { study: patchedStudy(study, { constraints: [...study.constraints, constraint] }), message };
}

/** Replaces a support; `targetFace` also moves it to that face. */
export function updateSupportInStudy(study: Study, support: Constraint, targetFace?: DisplayFace): StudyEdit {
  const retarget = targetFace ? selectionPatchForFace(study, targetFace) : null;
  const nextSupport = retarget ? { ...support, selectionRef: retarget.selection.id } : support;
  return {
    study: patchedStudy(study, {
      ...(retarget ? { namedSelections: retarget.namedSelections } : {}),
      constraints: study.constraints.map((item) => (item.id === support.id ? nextSupport : item))
    }),
    message: targetFace ? movedMessage("Support", support, targetFace) : `${supportDisplayLabels(study.constraints).get(support.id)} changed.`
  };
}

export function removeSupportFromStudy(study: Study, supportId: string): StudyEdit {
  return { study: patchedStudy(study, { constraints: study.constraints.filter((item) => item.id !== supportId) }), message: `${supportDisplayLabels(study.constraints).get(supportId)} removed.` };
}
