import { parseAutosavedWorkspacePayload } from "../appPersistence";
import { resultBundlesByStudy, type LocalResultBundle } from "../projectFile";
import { resultSessionReducer, resultsCameWithFile, type ResultSession } from "./resultSession";
import { studyById } from "./projectDocument";
import { errorMessage, type WorkspaceRuntime } from "./runtime";
import type { WorkspaceServices } from "./services";
import { shallowEqual, watch } from "./store";
import { patchSlice, sessionOf, withMessage, type WorkspaceState } from "./workspaceState";

export interface ResultSources {
  getResults: WorkspaceServices["getResults"];
  /** Results stored under a key of their own, because they came with a file. */
  loadStored: (key: string) => Promise<LocalResultBundle | null>;
  /** The encrypted recovery copy, when the user keeps one. */
  restoreBackup: (runId: string) => Promise<unknown>;
}

export type ResultLoader = ReturnType<typeof createResultLoader>;

/** Reads the fields of stored results back when they are first needed, one study at a time. */
export function createResultLoader({ store }: WorkspaceRuntime, sources: ResultSources, showVariant: (variantId: string) => Promise<void>) {
  async function readBundle(studyId: string, session: ResultSession, projectId: string): Promise<{ bundle: LocalResultBundle; restored: boolean }> {
    try {
      const bundle = session.storedAs
        ? await sources.loadStored(session.storedAs)
        : await sources.getResults(session.runId, { projectId, studyId });
      if (!bundle) throw new Error(resultsCameWithFile(session)
        ? "The results that came with the project file are not in browser storage. Open the file again, or run the simulation again."
        : "The results saved with this project are no longer in browser storage. Run the simulation again.");
      return { bundle, restored: false };
    } catch (storageError) {
      const backup = await sources.restoreBackup(session.runId).catch(() => null);
      const parsed = backup ? parseAutosavedWorkspacePayload(JSON.stringify(backup)) : null;
      const bundle = parsed && Object.values(resultBundlesByStudy(parsed.projectFile)).find((candidate) => (candidate.completedRunId ?? candidate.activeRunId) === session.runId);
      if (!bundle?.fields.length) throw storageError;
      return { bundle, restored: true };
    }
  }

  return {
    /** Reads a study's results as of the given state without showing them, for a file that includes every study's. */
    async read(studyId: string, { results, document }: Pick<WorkspaceState, "results" | "document">): Promise<LocalResultBundle | null> {
      const session = results[studyId];
      return session && document.project ? (await readBundle(studyId, session, document.project.id)).bundle : null;
    },

    start(): () => void {
      return watch(store, pendingResults, (pending) => {
        if (!pending) return undefined;
        const { studyId, runId, storedAs } = pending;
        const { results, document } = store.getState();
        const session = results[studyId];
        if (!session || !document.project) return undefined;
        let cancelled = false;
        readBundle(studyId, session, document.project.id).then(({ bundle, restored }) => {
          if (cancelled) return;
          const shownVariant = store.getState().results[studyId]?.activeVariantId;
          store.update((state) => {
            const next = { ...state, results: resultSessionReducer(state.results, { type: "loaded", studyId, runId, bundle }) };
            return restored ? withMessage(next, "Simulation results restored from the encrypted cloud recovery backup.") : next;
          });
          if (shownVariant && store.getState().document.activeStudyId === studyId && store.getState().results[studyId]?.data?.variantRefs.some((reference) => reference.id === shownVariant)) return showVariant(shownVariant);
        }).catch((error: unknown) => {
          if (cancelled) return;
          const message = errorMessage(error, "Could not read the stored simulation results.");
          store.update((state) => withMessage(patchSlice(state, "run", { failure: { studyId, title: "The stored results could not be opened", message } }), message));
        });
        return () => {
          // A finished run or another project replaced these results. Leaving
          // for another study does not: the fields still belong to this one.
          const current = store.getState().results[studyId];
          cancelled = !current || current.runId !== runId || current.storedAs !== storedAs || current.data !== null;
        };
      }, shallowEqual);
    }
  };
}

function pendingResults(state: WorkspaceState): { studyId: string; runId: string; storedAs: string | undefined } | null {
  const session = sessionOf(state);
  const studyId = state.document.activeStudyId;
  if (!session || session.data || !studyId || !studyById(state.document.project, studyId)) return null;
  return { studyId, runId: session.runId, storedAs: session.storedAs };
}
