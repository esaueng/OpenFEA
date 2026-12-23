import type { DisplayModel, Study } from "@openfea/schema";
import { STUDY_STEPS, STUDY_TYPES, type StudyStep } from "@openfea/study-core";

export type StepId = StudyStep;

/** The sections a study shows. Connections only mean something between bodies, or while a study still has some. */
export function visibleSteps(study: Study, bodyCount: number): StepId[] {
  const joinsBodies = bodyCount > 1 || study.contacts.length > 0;
  return STUDY_TYPES[study.type].steps.filter((step) => step !== "connections" || joinsBodies);
}

/** Whether the form of a section takes a face picked in the model. A local mesh size needs a STEP face. */
export function takesPickedFaces(step: StepId, displayModel: Pick<DisplayModel, "nativeCad">): boolean {
  return step === "supports" || step === "loads" || step === "connections" || (step === "mesh" && displayModel.nativeCad?.format === "step");
}

/** What the outline and the links to a section call it. */
export function stepLabel(step: StepId, study: Pick<Study, "type">): string {
  const { terms } = STUDY_TYPES[study.type];
  const labels: Record<StepId, string> = {
    model: "Geometry", material: "Material", supports: terms.supportsTitle, loads: terms.loadsTitle, connections: "Connections", mesh: "Mesh", run: "Solver settings", goal: "Goal", results: "Results"
  };
  return labels[step];
}

/** The step itself, or the nearest one before it when the study does not show it. */
export function shownStep(step: StepId, study: Study, bodyCount: number): StepId {
  const before = STUDY_STEPS.slice(0, STUDY_STEPS.indexOf(step) + 1);
  return visibleSteps(study, bodyCount).filter((candidate) => before.includes(candidate)).at(-1) ?? "model";
}
