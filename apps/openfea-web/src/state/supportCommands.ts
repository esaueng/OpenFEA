import type { Constraint, DisplayFace, Study } from "@openfea/schema";
import { namedSelectionAssignmentTarget } from "../namedSelections";
import { elasticSupportParameters, fixedSupportParameters, formatSupportComponents } from "../supportDescriptions";
import { nextSupportLabel } from "../supportLabels";
import { additionalSelectionRefs, patchedStudy, selectionPatchForFace, type StudyEdit } from "./studyEdit";

export type SupportOptions = {
  type: Constraint["type"];
  /** Prescribed temperature in °C, or prescribed displacement in mm. */
  value?: number;
  component?: "x" | "y" | "z";
  components?: Array<"x" | "y" | "z">;
  /** Elastic support stiffness in N/m^3. */
  normalStiffness?: number;
  tangentialStiffness?: number;
};

export const DEFAULT_PRESCRIBED_TEMPERATURE_C = 20;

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
  const type = input.options?.type ?? "fixed";
  const reused = target.selectionRef !== input.selectionRef ? study.namedSelections.find((item) => item.id === target.selectionRef) : undefined;
  if (reused && study.constraints.some((item) => item.selectionRef === reused.id && item.type === type)) {
    return { rejected: `${reused.name} already has this support. Edit or remove it below.` };
  }
  const selectionRef = target.selectionRef
    ?? (type === "fixed" ? study.namedSelections.find((selection) => selection.entityType === "face")?.id ?? "selection-fixed-face" : "");
  const extraRefs = additionalSelectionRefs(selectionRef, target.selectionRefs);
  const faces = extraRefs.length ? ` on ${extraRefs.length + 1} faces` : "";
  const { parameters, message } = newSupport(type, input.options, { label: nextSupportLabel(study.constraints, type) }, faces);
  const constraint: Constraint = {
    id: `constraint-${crypto.randomUUID()}`,
    type,
    selectionRef,
    ...(extraRefs.length ? { selectionRefs: extraRefs } : {}),
    parameters,
    status: "complete"
  };
  return { study: patchedStudy(study, { constraints: [...study.constraints, constraint] }), message };
}

function newSupport(
  type: Constraint["type"],
  options: SupportOptions | undefined,
  label: { label: string },
  faces: string
): { parameters: Record<string, unknown>; message: string } {
  switch (type) {
    case "prescribed_temperature":
      return { parameters: { ...label, value: options?.value ?? DEFAULT_PRESCRIBED_TEMPERATURE_C, units: "°C" }, message: `Temperature boundary added${faces}.` };
    case "prescribed_displacement":
      return { parameters: { ...label, value: options?.value ?? 0, units: "mm", component: options?.component ?? "z" }, message: `Prescribed displacement added${faces}.` };
    case "elastic_support":
      return { parameters: elasticSupportParameters(label, options?.normalStiffness ?? 0, options?.tangentialStiffness ?? 0), message: `Elastic support added${faces}.` };
    case "symmetry":
      return { parameters: label, message: `Symmetry support added${faces}.` };
    case "fixed": {
      const components = options?.components;
      return components && components.length < 3
        ? { parameters: fixedSupportParameters(label, components), message: `Fixed support (${formatSupportComponents(components)}) added${faces}.` }
        : { parameters: label, message: `Fixed support added${faces}.` };
    }
  }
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
    message: retarget && targetFace ? `Support moved to ${targetFace.label}.` : "Support updated."
  };
}

export function removeSupportFromStudy(study: Study, supportId: string): StudyEdit {
  return { study: patchedStudy(study, { constraints: study.constraints.filter((item) => item.id !== supportId) }), message: "Support removed." };
}
