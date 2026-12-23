import type { Study } from "@openfea/schema";
import { ONE_COLUMN_QUERY, matchesMedia } from "../hooks/useMediaQuery";
import { nearestSurfacePoint } from "../meshConvergence";
import { formatLength, type UnitSystem } from "../unitDisplay";
import type { AnswerAction, AnswerPlace } from "./answer";
import { finerMeshSizing } from "./meshCommands";
import { stepLabel, type StepId } from "./steps";
import type { Workspace } from "./workspace";
import { sessionOf, studyOf, withMessage } from "./workspaceState";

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
    case "use_finer_mesh": return canRun && finerMeshSizing(study.meshSettings, action.beyondCheck) ? null : "mesh";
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
      const finer = step ? null : finerMeshSizing(study.meshSettings, action.beyondCheck);
      if (!finer) return { label: "Refine the mesh" };
      return { label: finer.targetSizeMm === undefined ? `Run with the ${finer.preset} mesh` : `Run with ${formatLength(finer.targetSizeMm, "mm", unitSystem)} elements` };
    }
    case "check_finer_meshes": return { label: "Check with finer meshes", disabled: !canRun };
    case "accept": return { label: "Accept…" };
    case "report": return { label: report.busy ? "Generating…" : "Download report", disabled: report.busy || report.disabled };
  }
}

export function doAnswerAction({ store, select, edits, documents, selection, runs, meshes, exports, openSheet }: Pick<Workspace, "store" | "select" | "edits" | "documents" | "selection" | "runs" | "meshes" | "exports" | "openSheet">, action: StripAction): void {
  const state = store.getState();
  // The button that was pressed goes, so the keyboard follows to what it opened in the panel.
  const open = (step: StepId, takeKeyboard = () => document.querySelector<HTMLElement>(".side-panel h2")?.focus()) => {
    selection.goToStep(step);
    if (matchesMedia(ONE_COLUMN_QUERY)) openSheet(null);
    requestAnimationFrame(takeKeyboard);
  };
  if ((action.id === "accept" || action.id === "use_part_with_fillets") && !edits.commit()) return;
  switch (action.id) {
    case "run":
    case "run_again":
      return void runs.start();
    case "stop":
      if (state.run.active) return void runs.stop();
      return state.mesh.convergence ? meshes.cancelConvergence() : meshes.cancel();
    case "go_to": return open(action.step);
    case "use_part_with_fillets": return open("model");
    case "use_finer_mesh": {
      const finer = finerMeshSizing(studyOf(state)!.meshSettings, action.beyondCheck);
      // Without a run the new size would only take the mesh and the current results away.
      if (!finer || !select.canRun(state)) return open("mesh");
      if (!edits.commit()) return;
      documents.setMeshSizing(finer);
      return void runs.start();
    }
    case "check_finer_meshes": return void meshes.runConvergence(action.caseId);
    case "accept": return open("results", openAcceptForm);
    case "report":
      // The report takes its pictures from the view of the results.
      selection.goToStep("results");
      void exports.generateReport().then(() => {
        const { exports: { report }, navigation } = store.getState();
        // What went wrong is read beside the results.
        if (report.error || navigation.activeStep !== "results") return;
        const { activeStep, openEntry } = state.navigation;
        if (openEntry) selection.openEntry(openEntry.kind, openEntry.id);
        else selection.goToStep(activeStep);
      });
  }
}

/** Shows the stress in the load case of the place, with a pin on it. */
export async function showPlace({ store, runs, viewer }: Pick<Workspace, "store" | "runs" | "viewer">, { variantId, pointMm }: AnswerPlace): Promise<void> {
  if (variantId) await runs.showVariant(variantId);
  const data = sessionOf(store.getState())?.data;
  if (!pointMm || !data?.surfaceMesh || (variantId && data.activeVariantId !== variantId)) return;
  viewer.showQuantity({ resultMode: "stress", stressComponent: "von_mises" });
  // Solver surfaces are in metres.
  const nearest = nearestSurfacePoint(pointMm, data.surfaceMesh, data.surfaceMesh.coordinateSpace === "solver" ? 1000 : 1);
  if (!nearest) return;
  const { surfaceMeshId, triangle, barycentric } = nearest;
  const isPinned = store.getState().viewer.probes.some(({ anchor }) => anchor.kind === "surface" && anchor.surfaceMeshId === surfaceMeshId && String([anchor.triangle, anchor.barycentric]) === String([triangle, barycentric]));
  if (!isPinned) viewer.addProbe({ kind: "surface", surfaceMeshId, triangle, barycentric });
  store.update((state) => withMessage(state, "Pinned. Pins read the averaged stress, below the highest value."));
}

export const ACCEPT_FORM_ID = "accept-point";

function openAcceptForm(): void {
  const form = document.getElementById(ACCEPT_FORM_ID);
  if (!(form instanceof HTMLDetailsElement)) return;
  form.open = true;
  form.querySelector("textarea")?.focus();
}
