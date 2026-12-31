import { resolveMaterial } from "@openfea/materials";
import { isStructuralResultSummary } from "@openfea/schema";
import type { Study } from "@openfea/schema";
import { columnOfResult, loadColumns } from "@openfea/study-core";
import { matchesMedia, ONE_COLUMN_QUERY } from "../hooks/useMediaQuery";
import { nearestSurfacePoint } from "../meshConvergence";
import { AWAY_FROM_OPEN_PLACES } from "../resultAssessment";
import { openingResultFrameIndex } from "../resultFields";
import { formatResultMetric, type UnitSystem } from "../unitDisplay";
import type { AnalysisAction } from "./analysisDefinitions";
import type { AnswerPlace } from "./answer";
import { entryName, type EntryRef } from "./entryCommands";
import { judgedByRule } from "./answerRule";
import { goalOf } from "./goals";
import { finerMeshLabel, finerMeshSizing } from "./meshCommands";
import { positionAt, positionsOf } from "./positions";
import { stepLabel, type StepId } from "./steps";
import type { Workspace } from "./workspace";
import { patchSlice, sessionOf, studyOf, withMessage, withoutComparison } from "./workspaceState";

export type StripAction = (
  | AnalysisAction
  | { id: "check_answer" }
  | { id: "stop" }
  | { id: "size_is_right" }
  | { id: "size_is_wrong" }
  | { id: "give_material"; materialId: string }
  | { id: "all_materials" }
  | { id: "take_material"; study: Study }
  | { id: "take_over"; study: Study }
  | { id: "open_entry"; entry: EntryRef; lacksFace: boolean }
  | { id: "show_case"; caseId: string }
  | { id: "hold_too"; does: string }
) & {
  /** Where the action alone does not say it. */
  label?: string;
};

export interface AnswerButton {
  action: StripAction;
  label: string;
  disabled?: boolean;
}

export interface AnswerButtonContext {
  study: Study;
  /** The section whose form is on screen. */
  activeStep: StepId | null;
  openEntry?: EntryRef | null;
  canRun: boolean;
  unitSystem: UnitSystem;
  report: { busy: boolean; disabled: boolean };
}

/** The buttons for what an answer offers, without a run that something is missing for, and without the ones that would lead to where the user already is. */
export function answerButtons(actions: readonly StripAction[], context: AnswerButtonContext): AnswerButton[] {
  return actions.flatMap((action) => {
    if (!context.canRun && NEEDS_RUN.has(action.id)) return [];
    // A face is picked in the form, and a number at the arrow too.
    if (action.id === "open_entry" && context.openEntry?.id === action.entry.id && !(action.lacksFace && context.activeStep === null)) return [];
    const step = sectionOf(action, context);
    if (step !== null && step === context.activeStep) return [];
    return [{ action, ...buttonText(action, step, context) }];
  });
}

export const HOLD_TOO = "Hold it there too";

const NEEDS_RUN: ReadonlySet<StripAction["id"]> = new Set(["run", "run_again", "run_with_settings", "run_on_mesh", "check_finer_meshes", "check_answer"]);

/** The section an action opens, for the ones that only do that. */
function sectionOf(action: StripAction, { study, canRun }: AnswerButtonContext): StepId | null {
  switch (action.id) {
    case "go_to": return action.step;
    case "all_materials": return "material";
    case "use_part_with_fillets": return "model";
    case "set_goal": return "goal";
    case "use_finer_mesh": return canRun && finerMeshSizing(study.meshSettings, action.beyondCheck) ? null : "mesh";
    default: return null;
  }
}

function buttonText(action: StripAction, step: StepId | null, { study, unitSystem, report }: AnswerButtonContext): Omit<AnswerButton, "action"> {
  switch (action.id) {
    case "run": return { label: "Run simulation" };
    case "run_again": return { label: "Run again" };
    case "check_answer": return { label: "Check this answer" };
    case "stop": return { label: "Stop" };
    case "go_to": return { label: `Go to ${stepLabel(action.step, study)}` };
    case "use_part_with_fillets": return { label: "Use a part with fillets" };
    case "use_finer_mesh": return { label: finerMeshLabel(step ? null : finerMeshSizing(study.meshSettings, action.beyondCheck), unitSystem) };
    case "check_finer_meshes": return { label: "Check with finer meshes" };
    case "accept": return { label: "Accept…" };
    case "report": return { label: report.busy ? "Generating…" : "Download report", disabled: report.busy || report.disabled };
    case "size_is_wrong": return { label: "No" };
    case "give_material": return { label: resolveMaterial(action.materialId, []).name };
    case "all_materials": return { label: "All materials" };
    case "take_over": return { label: `Take over from ${action.study.name}` };
    case "open_entry": return { label: `Open ${entryName(study, action.entry)}` };
    case "show_case": return { label: "Show it in the table" };
    case "hold_too": return { label: HOLD_TOO };
    default: return { label: action.label! };
  }
}

type ActionWorkspace = Pick<Workspace, "store" | "select" | "edits" | "documents" | "entries" | "selection" | "viewer" | "runs" | "meshes" | "answerCheck" | "playback" | "exports" | "openSheet" | "showForm">;

export const focusNext = (selector: string) => void requestAnimationFrame(() => document.querySelector<HTMLElement>(selector)?.focus());

/** Does it, and keeps the keyboard at the next question when the control that was pressed goes with this one. */
export function doAnswerAction(workspace: ActionWorkspace, action: StripAction): void {
  act(workspace, action);
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return;
    ["button.primary", ".answer-actions button", "button"].map((control) => document.querySelector<HTMLElement>(`.answer-strip ${control}`)).concat(document.querySelector<HTMLElement>(".phone-main")).find(Boolean)?.focus();
  });
}

function act(workspace: ActionWorkspace, action: StripAction): void {
  const { store, select, edits, documents, entries, selection, viewer, runs, meshes, exports, openSheet, showForm } = workspace;
  const state = store.getState();
  // The button that was pressed goes, so the keyboard follows to what it opened in the panel.
  const open = (step: StepId, takeKeyboard = () => document.querySelector<HTMLElement>(".side-panel h2")?.focus()) => {
    selection.goToStep(step);
    showForm();
    requestAnimationFrame(takeKeyboard);
  };
  const openField = (step: StepId, field: string) => open(step, () => {
    const input = document.querySelector<HTMLInputElement>(`.side-panel ${field}`);
    input?.focus();
    input?.select();
  });
  /** The change is one step to undo. Without a run it would only take the current results away. */
  const runWith = (change: () => void) => {
    if (!select.canRun(state) || !edits.commit()) return;
    change();
    void runs.start();
  };
  if ((action.id === "accept" || action.id === "use_part_with_fillets") && !edits.commit()) return;
  switch (action.id) {
    case "run":
    case "run_again":
      return void runs.start();
    case "check_answer": return void workspace.answerCheck.start();
    case "stop":
      if (state.check) return workspace.answerCheck.stop();
      if (state.run.active) return void runs.stop();
      return state.mesh.convergence ? meshes.cancelConvergence() : meshes.cancel();
    case "go_to": return open(action.step);
    case "use_part_with_fillets": return open("model");
    case "use_finer_mesh": {
      const finer = finerMeshSizing(studyOf(state)!.meshSettings, action.beyondCheck);
      return finer && select.canRun(state) ? runWith(() => documents.setMeshSizing(finer)) : open("mesh");
    }
    case "run_on_mesh": return runWith(() => documents.setMeshSizing({ preset: action.preset, targetSizeMm: action.targetSizeMm }));
    case "run_with_settings": return runWith(() => documents.updateSolverSettings(action.settings));
    case "edit_setting": return openField("run", `input[name="${action.key}"]`);
    case "edit_support": return entries.open({ kind: "support", id: action.entryId }, "form");
    case "set_goal": return openField("goal", "[data-goal] input");
    case "judge_by_movement": {
      if (!edits.commit()) return;
      const { maxPlasticStrain: _strain, ...others } = goalOf(studyOf(store.getState())!);
      if (others.maxDisplacementMm !== undefined) return documents.setGoal(others);
      openField("goal", '[data-goal="maxDisplacementMm"] input');
      return store.update((current) => patchSlice(current, "drafts", { judgesByMovement: true }));
    }
    case "show_where": return void showPlace(workspace, action.place);
    case "show_result":
      viewer.setPlainView(null);
      return void runs.showVariant(action.variantId);
    case "size_is_right": return store.update((current) => patchSlice(current, "imports", { sizeQuestion: null }));
    case "size_is_wrong":
      store.update((current) => patchSlice(current, "imports", { sizeQuestion: "wrong" }));
      return open("model");
    case "give_material": return documents.giveMaterial(action.materialId);
    case "all_materials": return open("material");
    case "take_material": return documents.takeMaterial(action.study.id);
    case "take_over": return documents.takeOver(action.study.id);
    case "open_entry":
      entries.open(action.entry, action.lacksFace ? null : matchesMedia(ONE_COLUMN_QUERY) ? "form" : "box");
      return action.lacksFace ? focusNext(".opposing-face button") : undefined;
    case "show_case":
      openSheet("loads_and_cases");
      return showLoadCase(workspace, action.caseId);
    case "hold_too": return documents.holdThePart();
    case "check_finer_meshes": return void meshes.runConvergence(action.caseId);
    case "accept": return askForReason(workspace);
    case "report":
      // The report takes its pictures from the view of the results.
      selection.goToStep("results");
      void exports.generateReport().then(() => {
        const { exports: { report }, navigation } = store.getState();
        // What went wrong is read beside the results.
        if (report.error) return showForm();
        if (navigation.activeStep !== "results") return;
        const { activeStep, openEntry } = state.navigation;
        if (openEntry) selection.openEntry(openEntry.kind, openEntry.id);
        else selection.goToStep(activeStep);
      });
  }
}

/** What is asked for is shown on the part, not beside another run. The table it was asked in stays. */
function leaveComparison(store: Workspace["store"]): void {
  store.update((state) => (state.comparison ? patchSlice(withMessage(withoutComparison(state), "The comparison is closed."), "sheet", state.sheet) : state));
}

/** Shows a shape on the part. */
export function showShape({ store, viewer }: Pick<Workspace, "store" | "viewer">, modeIndex: number): void {
  leaveComparison(store);
  viewer.selectMode(modeIndex);
}

/** Shows a moment of a load over time, or of the swing of a shape, and stops there. */
export function showFrame({ store, viewer, playback }: Pick<Workspace, "store" | "viewer" | "playback">, frameIndex: number): void {
  leaveComparison(store);
  viewer.setPlainView(null);
  playback.pause();
  playback.showFrame(frameIndex);
}

/** Marks the two sides of a contact on the part, or nothing any more. */
export function showContact({ store, selection }: Pick<Workspace, "store" | "selection">, sides: readonly string[]): void {
  leaveComparison(store);
  selection.markSurfaces(sides);
}

const STRESS: NonNullable<AnswerPlace["quantity"]> = { resultMode: "stress", stressComponent: "von_mises" };

/** Shows a load case on the part: its result, or its loads on the plain part while the last run did not solve it. */
export function showLoadCase({ store, select, runs, viewer }: Pick<Workspace, "store" | "select" | "runs" | "viewer">, columnId: string): void {
  leaveComparison(store);
  const state = store.getState();
  const variants = select.resultData(state)?.variantRefs ?? [];
  const columns = loadColumns(studyOf(state)!);
  const solved = variants.find((variant) => columnOfResult(columns, variant)?.id === columnId);
  viewer.setPlainView(solved ? null : "model");
  if (solved) void runs.showVariant(solved.id);
  else store.update((current) => patchSlice(current, "viewer", { shownCaseId: columnId }));
}

/** Adds an empty load case and shows it in the table and on the part, where its loads can be made. Returns its id, or null when it was refused. */
export function addLoadCase(workspace: Pick<Workspace, "store" | "select" | "runs" | "viewer" | "documents" | "openSheet">, copyOf?: string): string | null {
  const { store, documents, openSheet } = workspace;
  openSheet("loads_and_cases");
  if ((copyOf === undefined ? documents.loadTable.add() : documents.loadTable.duplicate(copyOf)) !== null) return null;
  const { id } = loadColumns(studyOf(store.getState())!).at(-1)!;
  showLoadCase(workspace, id);
  return id;
}

/** Shows the stress, or what else the place is of, in its load case and at its moment, with a pin where the point is known. */
export async function showPlace({ store, runs, viewer, playback }: Pick<Workspace, "store" | "runs" | "viewer" | "playback">, { variantId, region, pointMm, timeSeconds, quantity = STRESS }: AnswerPlace): Promise<void> {
  leaveComparison(store);
  if (variantId) await runs.showVariant(variantId);
  const data = sessionOf(store.getState())?.data;
  if (!data?.surfaceMesh || (variantId && data.activeVariantId !== variantId)) return;
  viewer.showQuantity(quantity);
  let otherMoment = "";
  if (isStructuralResultSummary(data.summary) && data.summary.transient) {
    playback.pause();
    const moments = positionsOf(data.summary, data.fields);
    if (timeSeconds !== undefined && moments?.kind === "moments") {
      const position = positionAt(moments.seconds, timeSeconds);
      playback.showFrame(moments.frameIndexes[position]!);
      const [shown, named] = [moments.seconds[position]!, timeSeconds].map((seconds) => formatResultMetric(seconds, "s"));
      if (shown !== named) otherMoment = ` The colors are those at ${shown}, the saved moment nearest to ${named}.`;
    } else playback.showFrame(openingResultFrameIndex(data.summary, data.fields));
  }
  if (!pointMm) return;
  // Solver surfaces are in metres.
  const nearest = nearestSurfacePoint(pointMm, data.surfaceMesh, data.surfaceMesh.coordinateSpace === "solver" ? 1000 : 1);
  if (!nearest) return;
  const { surfaceMeshId, triangle, barycentric } = nearest;
  const isPinned = store.getState().viewer.probes.some(({ judgedAtMm }) => String(judgedAtMm) === String(pointMm));
  if (!isPinned) viewer.addProbe({ kind: "surface", surfaceMeshId, triangle, barycentric }, pointMm);
  const what = region === "rest" ? `the ${quantity.resultMode === "plastic_strain" ? "permanent strain" : "stress"} ${AWAY_FROM_OPEN_PLACES}` : "it";
  store.update((state) => withMessage(state, judgedByRule(studyOf(state)!, { data })
    ? `Pinned where ${what} is highest. The colors there are averaged and can show less.${otherMoment}`
    : "Pinned with the judged value. The colors there are averaged and can show less stress."));
}

export const ACCEPT_FORM_ID = "accept-point";

/** Opens the question whether the stress at a point matters, with the cursor in the reason. */
export function askForReason({ selection, showForm }: Pick<Workspace, "selection" | "showForm">): void {
  selection.goToStep("results");
  showForm();
  requestAnimationFrame(openAcceptForm);
}

function openAcceptForm(): void {
  const form = document.getElementById(ACCEPT_FORM_ID);
  if (!(form instanceof HTMLDetailsElement)) return;
  form.open = true;
  form.querySelector("textarea")?.focus();
}
