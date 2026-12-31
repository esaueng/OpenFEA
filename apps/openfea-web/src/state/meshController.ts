import { durationBucket, isAnalyticsEnabled, trackDetail, trackUsage } from "../analytics";
import type { ConvergenceProbe } from "../meshConvergence";
import { amendProject, replaceStudy, studyById } from "./projectDocument";
import { meshInputsSignature, runInputsSignature } from "./runInputs";
import { errorMessage, isAbortError, log, say, type WorkspaceRuntime } from "./runtime";
import type { WorkspaceServices } from "./services";
import { isSolverRunning, isSolving, patchSlice, reasonAfterMeshing, studyOf, withLogNote, withMessage, withNews } from "./workspaceState";

export type MeshController = ReturnType<typeof createMeshController>;

type MeshServices = Pick<WorkspaceServices, "generateMesh" | "cancelMeshing" | "runMeshConvergence">;

export const MESH_INPUTS_CHANGED_MESSAGE = "The study changed while the mesh was being generated, so that mesh was not used. Generate the mesh again.";

/** The mesher is a download of 12 MB. Somebody who pays for each one gets it when they ask for it. */
const savesData = () => Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);

export function createMeshController(runtime: WorkspaceRuntime, services: MeshServices, hooks: { /** Makes a change to the project that is none of the user's. */ amend?: (change: () => void) => void } = {}) {
  const { store, select, edits } = runtime;
  let convergenceAbort: AbortController | null = null;
  // Each mesh made ahead takes a new number. One that holds an old number is not used.
  let aheadGeneration = 0;

  function dropAhead(): void {
    aheadGeneration += 1;
    store.update((state) => (state.mesh.ahead ? patchSlice(state, "mesh", { ahead: null }) : state));
  }

  function fail(studyId: string, message: string, logMessage = message): void {
    store.update((state) => withMessage(patchSlice(state, "mesh", { active: null, failure: { studyId, message } }), logMessage));
  }

  return {
    /**
     * Meshes the open study before anybody asks for it, so that its answer can follow a load before the first run.
     * A run and a mesh that somebody asks for stop it and make their own. Only the log says how it went: they will say it themselves.
     */
    async prepare(): Promise<void> {
      const state = store.getState();
      const { project, displayModel } = state.document;
      const study = studyOf(state);
      if (!project || !displayModel || !study || select.isMeshed(state) || isSolving(state) || state.mesh.active || select.meshObstacle(state) || savesData()) return;
      const own = ++aheadGeneration;
      store.update((current) => patchSlice(current, "mesh", { ahead: { studyId: study.id } }));
      try {
        const meshed = await services.generateMesh(study.id, study.meshSettings.preset, study, displayModel);
        if (own !== aheadGeneration) return;
        const { document } = store.getState();
        const latest = studyById(document.project, study.id);
        // A run that started meanwhile has a mesh of its own, and its results would be outdated with this one.
        if (!document.project || latest?.meshSettings !== study.meshSettings || isSolving(store.getState()) || meshInputsSignature(document.project, latest) !== meshInputsSignature(project, study)) return;
        const amend = hooks.amend ?? ((change) => change());
        amend(() => store.update((current) => withLogNote({
          ...current,
          document: amendProject(current.document, reasonAfterMeshing(current, study.id), (latestProject) => replaceStudy(latestProject, { ...latest, meshSettings: meshed.study.meshSettings }))
        }, meshed.message)));
      } catch (error) {
        if (own === aheadGeneration && !isAbortError(error)) store.update((current) => withLogNote(current, `The part could not be meshed before a run: ${errorMessage(error, "unknown reason")}`));
      } finally {
        if (own === aheadGeneration) dropAhead();
      }
    },

    /** Meshes the open study at its stored size. */
    async generate(): Promise<void> {
      if (!edits.commit()) return;
      const state = store.getState();
      const { project, displayModel } = state.document;
      const study = studyOf(state);
      if (!project || !study || state.mesh.active) return;
      // Nothing has failed where the mesher never started.
      const obstacle = select.meshObstacle(state);
      if (obstacle) return say(runtime, obstacle);

      const startedAt = isAnalyticsEnabled() ? performance.now() : null;
      trackDetail("feature_category", "mesh");
      dropAhead();
      store.update((current) => patchSlice(current, "mesh", {
        failure: null,
        active: { studyId: study.id, progress: { phase: "load", phaseIndex: 0, phaseCount: 8, message: "Loading the mesher (Gmsh)." } }
      }));
      try {
        const meshed = await services.generateMesh(
          study.id,
          study.meshSettings.preset,
          study,
          displayModel ?? undefined,
          (message) => log(runtime, message),
          (progress) => store.update((current) => (current.mesh.active ? patchSlice(current, "mesh", { active: { studyId: study.id, progress } }) : current))
        );
        let used = false;
        store.update((current) => {
          const latest = studyById(current.document.project, study.id);
          const idle = patchSlice(current, "mesh", { active: null });
          if (!current.document.project || !latest) return idle;
          const inputsChanged = meshInputsSignature(current.document.project, latest) !== meshInputsSignature(project, study);
          if (inputsChanged) return withMessage(patchSlice(idle, "mesh", { failure: { studyId: study.id, message: MESH_INPUTS_CHANGED_MESSAGE } }), MESH_INPUTS_CHANGED_MESSAGE);
          used = true;
          return withMessage({
            ...idle,
            document: amendProject(current.document, reasonAfterMeshing(current, study.id), (latestProject) => replaceStudy(latestProject, { ...latest, meshSettings: meshed.study.meshSettings }))
          }, meshed.message);
        });
        if (!used) return;
        trackUsage("feature_used");
        const bucket = startedAt === null ? null : durationBucket(performance.now() - startedAt);
        if (bucket) trackDetail("mesh_latency", bucket);
      } catch (error) {
        if (isAbortError(error)) {
          store.update((current) => withMessage(patchSlice(current, "mesh", { active: null }), error.message || "Mesh generation stopped."));
          return;
        }
        trackDetail("error_mesh");
        const message = error instanceof Error ? error.message : String(error);
        fail(study.id, message, `Mesh generation failed: ${message}`);
      }
    },

    cancel(): void {
      services.cancelMeshing("Mesh generation stopped.");
    },

    /** Without `commits` what somebody types at the moment stays in its field. */
    async runConvergence(caseId: string, probe?: ConvergenceProbe, { commits = true } = {}): Promise<void> {
      if (commits && !edits.commit()) return;
      const state = store.getState();
      const { project, displayModel } = state.document;
      const study = studyOf(state);
      if (!project || !displayModel || study?.type !== "static_stress" || state.mesh.convergence || isSolverRunning(state)) return;
      const abort = new AbortController();
      convergenceAbort = abort;
      const setProgress = (progress: string) => store.update((current) => (current.mesh.convergence ? patchSlice(current, "mesh", { convergence: { ...current.mesh.convergence, progress } }) : current));
      store.update((current) => withMessage(
        patchSlice(patchSlice(current, "notices", { failed: null }), "mesh", { convergence: { studyId: study.id, caseId, progress: "Mesh 1 of 3: meshing." } }),
        "Mesh check: coarse, medium, then fine."
      ));
      try {
        const record = await services.runMeshConvergence(study, caseId, probe, displayModel, {
          project,
          onProgress: setProgress,
          signal: abort.signal
        });
        store.update((current) => {
          const latest = studyById(current.document.project, study.id);
          const solved = runInputsSignature(project, study, displayModel);
          if (!current.document.project || !latest || runInputsSignature(current.document.project, latest, current.document.displayModel) !== solved) {
            return withNews(current, "The mesh check is not stored, because the study changed while it ran.");
          }
          const document = amendProject(current.document, "Mesh check recorded.", (latestProject) => ({
            ...latestProject,
            convergenceRecords: [...(latestProject.convergenceRecords ?? []), record],
            updatedAt: new Date().toISOString()
          }));
          return withMessage({ ...current, document }, "The mesh check is complete. The mesh and the results stay as they are.");
        });
      } catch (error) {
        if (abort.signal.aborted) {
          say(runtime, "The mesh check was stopped. The mesh and the results stay as they are.");
        } else {
          const message = error instanceof Error ? error.message : String(error);
          store.update((current) => withMessage(patchSlice(current, "notices", { failed: { title: `The mesh check failed for ${study.name}`, message }, dismissedKey: null }), `The mesh check failed: ${message}`));
        }
      } finally {
        if (convergenceAbort === abort) convergenceAbort = null;
        store.update((current) => patchSlice(current, "mesh", { convergence: null }));
      }
    },

    cancelConvergence(): void {
      convergenceAbort?.abort();
    },

    /** Stops everything because the project was closed. */
    abandon(reason: string): void {
      convergenceAbort?.abort();
      dropAhead();
      services.cancelMeshing(reason);
    }
  };
}
