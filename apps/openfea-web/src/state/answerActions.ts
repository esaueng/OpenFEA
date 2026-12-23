import type { Study } from "@openfea/schema";
import { formatLength, type UnitSystem } from "../unitDisplay";
import type { AnswerAction } from "./answer";
import { finerMeshSizing } from "./meshCommands";
import { stepLabel, type StepId } from "./steps";
import type { Workspace } from "./workspace";
import { studyOf } from "./workspaceState";

export type StripAction = AnswerAction | { id: "stop" };

export interface AnswerButton {
  action: StripAction;
  label: string;
  disabled?: boolean;
}

export interface AnswerButtonContext {
  study: Study;
  activeStep: StepId;
  canRun: boolean;
  unitSystem: UnitSystem;
  report: { busy: boolean; disabled: boolean };
}

/** The buttons for what an answer offers, without the ones that would lead to where the user already is. */
export function answerButtons(actions: readonly StripAction[], context: AnswerButtonContext): AnswerButton[] {
  return actions.flatMap((action) => {
    const step = sectionOf(action, context);
    if (step === context.activeStep) return [];
    return [{ action, ...buttonText(action, step, context) }];
  });
}

/** The section an action opens, for the ones that only do that. */
function sectionOf(action: StripAction, { study, canRun }: AnswerButtonContext): StepId | null {
  switch (action.id) {
    case "go_to": return action.step;
    case "use_part_with_fillets": return "model";
    case "use_finer_mesh": return canRun && finerMeshSizing(study.meshSettings) ? null : "mesh";
    default: return null;
  }
}

function buttonText(action: StripAction, step: StepId | null, { study, canRun, unitSystem, report }: AnswerButtonContext): Omit<AnswerButton, "action"> {
  switch (action.id) {
    case "run": return { label: "Run simulation", disabled: !canRun };
    case "run_again": return { label: "Run again", disabled: !canRun };
    case "stop": return { label: "Stop" };
    case "go_to": return { label: `Go to ${stepLabel(action.step, study)}` };
    case "use_part_with_fillets": return { label: "Use a part with fillets" };
    case "use_finer_mesh": {
      const finer = step ? null : finerMeshSizing(study.meshSettings);
      if (!finer) return { label: "Refine the mesh" };
      return { label: finer.targetSizeMm === undefined ? `Run with the ${finer.preset} mesh` : `Run with ${formatLength(finer.targetSizeMm, "mm", unitSystem)} elements` };
    }
    case "check_finer_meshes": return { label: "Check with finer meshes", disabled: !canRun };
    case "accept": return { label: "Accept…" };
    case "report": return { label: report.busy ? "Generating…" : "Download report", disabled: report.busy || report.disabled };
  }
}

export function doAnswerAction({ store, select, documents, selection, runs, meshes, exports }: Pick<Workspace, "store" | "select" | "documents" | "selection" | "runs" | "meshes" | "exports">, action: StripAction): void {
  const state = store.getState();
  switch (action.id) {
    case "run":
    case "run_again":
      return void runs.start();
    case "stop":
      if (state.run.active) return void runs.stop();
      return state.mesh.convergence ? meshes.cancelConvergence() : meshes.cancel();
    case "go_to": return void selection.goToStep(action.step);
    case "use_part_with_fillets": return void selection.goToStep("model");
    case "use_finer_mesh": {
      const finer = finerMeshSizing(studyOf(state)!.meshSettings);
      // Without a run the new size would only take the mesh and the current results away.
      if (!finer || !select.canRun(state)) return void selection.goToStep("mesh");
      documents.setMeshSizing(finer);
      return void runs.start();
    }
    case "check_finer_meshes": return void meshes.runConvergence(action.caseId);
    case "accept":
      selection.goToStep("results");
      return void requestAnimationFrame(openAcceptForm);
    case "report": return void exports.generateReport();
  }
}

export const ACCEPT_FORM_ID = "accept-point";

function openAcceptForm(): void {
  const form = document.getElementById(ACCEPT_FORM_ID);
  if (!(form instanceof HTMLDetailsElement)) return;
  form.open = true;
  form.querySelector("textarea")?.focus();
}
