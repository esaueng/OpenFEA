import { isEditableShortcutTarget } from "../appShellState";
import type { DocumentActions } from "./documentActions";
import type { MeshSizing } from "./meshCommands";
import type { MeshController } from "./meshController";
import { undoDocument, type HistoryEntry } from "./projectDocument";
import type { RunController } from "./runController";
import { log, type WorkspaceRuntime } from "./runtime";
import type { CheckStep } from "./checkSteps";
import { patchSlice, studyOf, withMessage, withNews, type WorkspaceState, type WorkspaceStore } from "./workspaceState";

export type AnswerCheck = ReturnType<typeof createAnswerCheck>;

interface Controllers {
  runs: Pick<RunController, "start" | "stop">;
  meshes: Pick<MeshController, "runConvergence" | "cancelConvergence">;
  documents: Pick<DocumentActions, "setMeshSizing">;
}

/**
 * Solves what the answer still needs, one after the other, until no solve changes it any more.
 * It never accepts a point: `askForReason` puts that question to the user at the end.
 */
export function createAnswerCheck({ store, select, edits }: WorkspaceRuntime, { runs, meshes, documents }: Controllers, askForReason: () => void) {
  // Each check and each closed project takes a new number, and a check that holds an old one leaves everything as it is.
  let generation = 0;

  async function start(): Promise<void> {
    if (!edits.commit()) return;
    const opened = store.getState();
    const studyId = studyOf(opened)?.id;
    if (studyId === undefined) return;
    // Says why.
    if (!select.canRun(opened)) return runs.start();
    const own = ++generation;
    const done: CheckStep[] = [];
    const isOn = ({ check, document }: WorkspaceState) => own === generation && check !== null && document.activeStudyId === studyId;
    let step = select.checkStep(opened);
    if (!step) return log({ store }, "Nothing is left that a finer mesh could tell.");
    while (step) {
      done.push(step);
      const check = { studyId, number: done.length, step };
      store.update((state) => ({ ...state, check }));
      const isSolved = await solve(step, studyId, () => own === generation);
      if (own !== generation) return;
      // The rule of the other analyses can still be on its way.
      if (isSolved) await until(store, (state) => !isOn(state) || !select.awaitsRule(state) || state.answerRule.failed);
      if (own !== generation) return;
      if (!isSolved || !isOn(store.getState())) return end();
      step = select.checkStep(store.getState(), done);
    }
    end();
    log({ store }, `The check is done after ${done.length} ${done.length === 1 ? "step" : "steps"}.`);
    if (asksForReason(store.getState())) askForReason();
  }

  function end(): void {
    store.update((state) => (state.check ? { ...state, check: null } : state));
  }

  /** Whether it came to its end, and what it found is about the study as it is now. */
  async function solve(step: CheckStep, studyId: string, isOwn: () => boolean): Promise<boolean> {
    if (step.id === "solve") return run(studyId);
    if (step.id === "refine") return refine(step.sizing, studyId, isOwn);
    const records = () => store.getState().document.project?.convergenceRecords?.length ?? 0;
    const before = records();
    await meshes.runConvergence(step.caseId);
    return records() > before;
  }

  async function run(studyId: string): Promise<boolean> {
    const session = () => store.getState().results[studyId];
    const before = session()?.runId;
    // It returns when the solver has begun.
    await runs.start();
    await until(store, (state) => !state.run.active);
    const now = session();
    return Boolean(now?.data) && now!.runId !== before && !now!.outdatedBy;
  }

  async function refine(sizing: MeshSizing, studyId: string, isOwn: () => boolean): Promise<boolean> {
    const lastEdit = () => store.getState().document.undo.at(-1);
    const before = lastEdit();
    documents.setMeshSizing(sizing);
    const change = lastEdit();
    const isSolved = await run(studyId);
    if (!isSolved && isOwn() && change && change !== before) takeBack(change, studyId);
    return isSolved;
  }

  /** The finer mesh goes again where it was not solved, so that the answer before it stands. An edit made meanwhile keeps it. */
  function takeBack(change: HistoryEntry, studyId: string): void {
    store.update((state) => {
      const { document, run: { failure } } = state;
      // A new name for the project makes other entries of the same studies.
      if (document.undo.at(-1)?.project.studies !== change.project.studies) return state;
      const back = { ...state, check: null, document: { ...undoDocument(document), activeStudyId: document.activeStudyId } };
      if (failure?.studyId !== studyId) return withNews(back, "The check was stopped. The answer is the one before the finer mesh.");
      const message = `${failure.message} The answer is the one before it.`;
      return withMessage(patchSlice(back, "notices", { failed: { title: "The finer mesh could not be solved", message }, dismissedKey: null }), `The finer mesh could not be solved. ${message}`);
    });
  }

  /** Not over what somebody types or looks at meanwhile: the answer asks it too. */
  function asksForReason(state: WorkspaceState): boolean {
    const isFree = !edits.any() && !isEditableShortcutTarget(document.activeElement as HTMLElement | null) && !state.popover && !state.comparison && !state.navigation.homeRequested;
    return isFree && Boolean(select.staticAnswer(state)?.next.some(({ id }) => id === "accept"));
  }

  return {
    start,

    /** Ends the solve that is going on, and the check with it. */
    stop(): void {
      const { run: { active }, mesh: { convergence } } = store.getState();
      if (active) void runs.stop();
      else if (convergence) meshes.cancelConvergence();
      else end();
    },

    /** Forgets it because its project or part goes. Nothing of it is taken back, which would be an edit. */
    abandon(): void {
      generation += 1;
      end();
    }
  };
}

function until(store: WorkspaceStore, isMet: (state: WorkspaceState) => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (isMet(store.getState())) return resolve();
    const leave = store.subscribe(() => {
      if (!isMet(store.getState())) return;
      leave();
      resolve();
    });
  });
}
