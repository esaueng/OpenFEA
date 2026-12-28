import { isEditableShortcutTarget } from "../appShellState";
import type { DocumentActions } from "./documentActions";
import type { MeshSizing } from "./meshCommands";
import type { MeshController } from "./meshController";
import { withoutMeshSizeEdit, type HistoryEntry } from "./projectDocument";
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

/** Only the press that starts a check stores typed text. A later step would take a number that is half typed. */
const AS_STORED = { commits: false };

/**
 * Solves what the answer still needs, one after the other, until no solve changes it any more.
 * It never accepts a point: `askForReason` puts that question to the user at the end.
 */
export function createAnswerCheck({ store, select, edits }: WorkspaceRuntime, { runs, meshes, documents }: Controllers, askForReason: () => void) {
  // Each check and each closed project takes a new number, and a check that holds an old one leaves everything as it is.
  let generation = 0;
  let isWriting = false;
  /** The finer mesh of the check that is not solved yet, by the entry that leads back from it. */
  let unsolved: { change: HistoryEntry; studyId: string } | null = null;

  async function start(): Promise<void> {
    if (!edits.commit()) return;
    const opened = store.getState();
    const studyId = studyOf(opened)?.id;
    if (studyId === undefined) return;
    // Says why.
    if (!select.canRun(opened)) return runs.start();
    const own = ++generation;
    const done: CheckStep[] = [];
    const isOn = ({ check, document, results }: WorkspaceState) => own === generation && check !== null && document.activeStudyId === studyId && !results[studyId]?.outdatedBy;
    let step = select.checkStep(opened);
    if (!step) return log({ store }, "The check has nothing more to solve.");
    while (step) {
      done.push(step);
      const check = { studyId, number: done.length, step };
      store.update((state) => ({ ...state, check }));
      const isSolved = await solve(step, studyId);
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
  async function solve(step: CheckStep, studyId: string): Promise<boolean> {
    if (step.id === "solve") return (await run(studyId)) === "current";
    if (step.id === "refine") return refine(step.sizing, studyId);
    const records = () => store.getState().document.project?.convergenceRecords ?? [];
    const before = new Set(records().map(({ id }) => id));
    await meshes.runConvergence(step.caseId, undefined, AS_STORED);
    return records().some(({ id }) => !before.has(id));
  }

  function write(change: () => void): void {
    isWriting = true;
    try {
      change();
    } finally {
      isWriting = false;
    }
  }

  /** "outdated": solved, for a study that was edited meanwhile. */
  async function run(studyId: string): Promise<"current" | "outdated" | "none"> {
    const session = () => store.getState().results[studyId];
    const before = session()?.runId;
    // It returns when the solver has begun.
    await runs.start(AS_STORED);
    await until(store, (state) => !state.run.active);
    const now = session();
    if (!now?.data || now.runId === before) return "none";
    return now.outdatedBy ? "outdated" : "current";
  }

  async function refine(sizing: MeshSizing, studyId: string): Promise<boolean> {
    const lastEdit = () => store.getState().document.undo.at(-1);
    const before = lastEdit();
    write(() => documents.setMeshSizing(sizing));
    const change = lastEdit();
    if (!change || change === before) return false;
    const own = generation;
    unsolved = { change, studyId };
    const outcome = await run(studyId);
    if (own !== generation) return false;
    if (outcome === "none") takeBack();
    unsolved = null;
    return outcome === "current";
  }

  /** The finer mesh goes again where it was not solved, so that the answer before it stands. What was edited meanwhile stays. */
  function takeBack(): void {
    if (!unsolved) return;
    const { change, studyId } = unsolved;
    write(() => store.update((state) => {
      const { document, run: { failure } } = state;
      // What outdates the results stays the reason for it, whatever was edited last.
      const lastChange = state.results[studyId]?.outdatedBy ?? document.lastChange;
      const back = { ...state, check: null, document: { ...withoutMeshSizeEdit(document, change, studyId), lastChange } };
      if (failure?.studyId !== studyId) return withNews(back, "The check was stopped. The study has the mesh from before again.");
      const message = `${failure.message} The study has the mesh from before again.`;
      return withMessage(patchSlice(back, "notices", { failed: { title: "The finer mesh could not be solved", message }, dismissedKey: null }), `The finer mesh could not be solved. ${message}`);
    }));
  }

  /** Not over what somebody types or looks at meanwhile: the answer asks it too. */
  function asksForReason(state: WorkspaceState): boolean {
    const isFree = !edits.any() && !isEditableShortcutTarget(document.activeElement as HTMLElement | null) && !state.popover && !state.comparison && !state.navigation.homeRequested;
    return isFree && Boolean(select.staticAnswer(state)?.next.some(({ id }) => id === "accept"));
  }

  return {
    start,

    /** While the check itself changes the project, which is no edit of the user's. */
    isWriting: () => isWriting,

    /** Ends the solve that is going on, and the check with it. */
    stop(): void {
      const { run: { active }, mesh: { convergence } } = store.getState();
      if (active) void runs.stop();
      else if (convergence) meshes.cancelConvergence();
      else end();
    },

    /** Ends it at once because its project or part goes. Where that fails in the end, the study is as it was. */
    abandon(): void {
      generation += 1;
      takeBack();
      unsolved = null;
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
