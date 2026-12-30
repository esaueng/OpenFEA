import { hasActualCoreVolumeMesh, isComplexGeometry, studyOfUnitLoads } from "@openfea/core-adapter";
import type { DisplayModel, Study } from "@openfea/schema";
import type { LiveSolver } from "../workers/liveWorkerClient";
import type { WorkspaceRuntime } from "./runtime";
import { missingLoads, type LiveFields, type LiveNeeds } from "./liveSetup";
import type { WorkspaceServices } from "./services";
import { shallowEqual, watch } from "./store";
import { NO_LIVE, patchSlice, sessionOf, studyOf, type LiveState, type WorkspaceState } from "./workspaceState";

/** Typing and stepping settle before a solve starts. */
const SETTLE_MS = 250;
/** How long the factorization is kept for the next load once none is open. */
const KEEP_MS = 30_000;
/** Beyond this many unknowns a factorization takes about a gigabyte: docs/validation/live-answer.md. */
const MOST_UNKNOWNS = 120_000;
const ROOMY_DEVICE_GB = 8;

function mostUnknowns(): number {
  const { deviceMemory = ROOMY_DEVICE_GB } = navigator as Navigator & { deviceMemory?: number };
  return MOST_UNKNOWNS * Math.min(1, deviceMemory / ROOMY_DEVICE_GB);
}

/**
 * Has the unit loads of the open study solved while one of its loads is open or
 * about to be, so that the answer follows it. The page keeps them. The worker with the
 * factorization goes when a run or the mesher needs the memory, when nobody
 * looks, and a while after the last load was open.
 */
export function createLiveController({ store, select }: WorkspaceRuntime, services: Pick<WorkspaceServices, "startLiveSolver">) {
  let solver: LiveSolver | null = null;
  let isAsking = false;

  const patch = (live: Partial<LiveState>) => store.update((state) => (Object.entries(live).every(([key, value]) => Object.is(state.live[key as keyof LiveState], value)) ? state : patchSlice(state, "live", live)));

  function end(): void {
    solver?.end();
    solver = null;
    isAsking = false;
    patch({ isSolving: false });
  }

  /** Whether an answer that follows the load is wanted now and can be worked out. */
  function wanted(state: WorkspaceState): boolean {
    const study = studyOf(state);
    const { displayModel } = state.document;
    return study?.type === "static_stress" && displayModel !== null && (state.navigation.openEntry?.kind === "load" || state.live.isInvited) && !state.comparison && isMeshed(study, displayModel) && select.gaps(state).length === 0;
  }

  // Looking at a mesh takes milliseconds, and the store changes with every step of a load.
  let looked: { study: Study; displayModel: DisplayModel; isMeshed: boolean } | null = null;
  function isMeshed(study: Study, displayModel: DisplayModel): boolean {
    if (looked?.study !== study || looked.displayModel !== displayModel) looked = { study, displayModel, isMeshed: !isComplexGeometry(displayModel, study) || hasActualCoreVolumeMesh(study, displayModel) };
    return looked.isMeshed;
  }

  /** Results that make no sense have no answer, and must not stop whoever changes the store. */
  function saidBefore(state: WorkspaceState): string | null {
    try {
      return select.answerAtOpenSize(state);
    } catch {
      return null;
    }
  }

  let hidden = false;
  /** The unit loads that are wanted, or whether the factorization is to go at once or after a while. */
  function next(state: WorkspaceState): LiveNeeds | "stop" | "rest" {
    if (hidden || state.run.active || state.mesh.active || state.mesh.convergence) return "stop";
    return (wanted(state) && select.liveNeeds(state)) || "rest";
  }

  async function ask(): Promise<void> {
    if (isAsking) return;
    const state = store.getState();
    const { project, displayModel } = state.document;
    const study = studyOf(state);
    const needs = next(state);
    if (needs === "stop" || needs === "rest" || !project || !displayModel || !study) return patch({ isSolving: false });
    const missing = missingLoads(needs, state.live.fields);
    if (!missing.length || state.live.refused?.stiffnessKey === needs.stiffnessKey) return patch({ isSolving: false });
    isAsking = true;
    patch({ isSolving: true });
    solver ??= services.startLiveSolver();
    const asked = solver;
    const outcome = await asked.solve({
      stiffnessKey: needs.stiffnessKey,
      study: studyOfUnitLoads(study, missing.map(({ unit }) => unit)),
      loadedAs: study,
      displayModel,
      customMaterials: project.customMaterials ?? [],
      maxUnknowns: mostUnknowns()
    });
    if (asked !== solver) return;
    isAsking = false;
    if (!outcome.ok) {
      patch({ refused: { stiffnessKey: needs.stiffnessKey, refusal: outcome.refusal } });
      return end();
    }
    store.update((current) => {
      const kept = current.live.fields?.stiffnessKey === needs.stiffnessKey ? current.live.fields : null;
      const { part, base, fields } = outcome;
      const known = part ?? kept?.part;
      if (!known) return current;
      const wantedKeys = new Set(select.liveNeeds(current)?.loads.map(({ key }) => key));
      const byLoad = [...(kept?.byLoad ?? []), ...missing.map(({ key }, index) => [key, fields[index]!] as const)].filter(([key]) => wantedKeys.has(key));
      const solvedFields: LiveFields = { stiffnessKey: needs.stiffnessKey, part: known, base: base ?? kept?.base, byLoad: new Map(byLoad) };
      return patchSlice(current, "live", { fields: solvedFields });
    });
    // The study may have changed meanwhile.
    void ask();
  }

  return {
    start(): () => void {
      const isHidden = () => document.visibilityState === "hidden";
      hidden = isHidden();
      const act = (what: ReturnType<typeof next>) => {
        if (what === "stop") return end();
        if (what === "rest") {
          patch({ isSolving: false });
          const timer = globalThis.setTimeout(end, KEEP_MS);
          return () => globalThis.clearTimeout(timer);
        }
        const { fields, refused } = store.getState().live;
        if (refused?.stiffnessKey === what.stiffnessKey || !missingLoads(what, fields).length) return patch({ isSolving: false });
        patch({ isSolving: true });
        const timer = globalThis.setTimeout(() => void ask(), SETTLE_MS);
        return () => globalThis.clearTimeout(timer);
      };
      const onVisibility = () => {
        hidden = isHidden();
        // Looks again: nothing in the store has changed.
        store.update((state) => ({ ...state }));
      };
      document.addEventListener("visibilitychange", onVisibility);
      const stops = [
        () => document.removeEventListener("visibilitychange", onVisibility),
        // Nothing of another study or part is worth its memory.
        watch(store, (state) => ({ project: state.document.project?.id, study: state.document.activeStudyId, displayModel: state.document.displayModel }), () => {
          end();
          patch(NO_LIVE);
        }, shallowEqual),
        // What the last run says of the open load, while it is still about that load.
        watch(store, (state) => ({ runId: sessionOf(state)?.runId, text: saidBefore(state), setup: select.openSetup(state) }), ({ runId, text, setup }) => {
          const { before } = store.getState().live;
          if (text !== null) patch({ before: { runId, text, setup } });
          else if (before && before.runId !== runId) patch({ before: null });
        }, shallowEqual),
        // A worker that did not start may start the next time. Before `next`, which looks at the refusal.
        watch(store, (state) => (state.run.active ? null : state.navigation.openEntry?.id), () => {
          if (store.getState().live.refused?.refusal === "failed") patch({ refused: null });
        }),
        watch(store, next, act)
      ];
      return () => {
        stops.reverse().forEach((stop) => stop());
        end();
      };
    }
  };
}
