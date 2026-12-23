import { durationBucket, isAnalyticsEnabled, trackDetail, trackUsage } from "../analytics";
import type { ConvergenceProbe } from "../meshConvergence";
import { convergenceHeadline } from "../meshConvergenceAnalysis";
import { amendProject, replaceStudy, studyById } from "./projectDocument";
import { meshInputsSignature, runInputsSignature } from "./runInputs";
import { isAbortError, say, type WorkspaceRuntime } from "./runtime";
import type { WorkspaceServices } from "./services";
import { isSolverRunning, patchSlice, studyOf, withMessage } from "./workspaceState";

export type MeshController = ReturnType<typeof createMeshController>;

type MeshServices = Pick<WorkspaceServices, "generateMesh" | "cancelMeshing" | "runMeshConvergence">;

export const MESH_INPUTS_CHANGED_MESSAGE = "The study changed while the mesh was being generated, so that mesh was not used. Generate the mesh again.";

export function createMeshController(runtime: WorkspaceRuntime, services: MeshServices) {
  const { store, select, edits } = runtime;
  let convergenceAbort: AbortController | null = null;

  function fail(studyId: string, message: string, logMessage = message): void {
    store.update((state) => withMessage(patchSlice(state, "mesh", { active: null, failure: { studyId, message } }), logMessage));
  }

  return {
    /** Meshes the open study at its stored size. */
    async generate(): Promise<void> {
      if (!edits.commit()) return;
      const state = store.getState();
      const { project, displayModel } = state.document;
      const study = studyOf(state);
      if (!project || !study || state.mesh.active) return;
      if (isSolverRunning(state)) return fail(study.id, "Wait for the running simulation to finish before generating a mesh.");
      store.update((current) => patchSlice(patchSlice(current, "mesh", { failure: null }), "notices", { openNote: null }));
      // The mesh stage builds the whole solver model, so it needs the same
      // setup a run does. Say what is missing instead of letting it fail.
      const blockers = select.readiness(state).filter((item) => !item.done && item.label !== "Mesh generated").flatMap((item) => item.blockers);
      if (blockers.length) return fail(study.id, `Complete the study before meshing: ${blockers.join(" ")}`);

      const startedAt = isAnalyticsEnabled() ? performance.now() : null;
      trackDetail("feature_category", "mesh");
      store.update((current) => patchSlice(current, "mesh", {
        active: { studyId: study.id, progress: { phase: "load", phaseIndex: 0, phaseCount: 8, message: "Loading gmsh WebAssembly module..." } }
      }));
      try {
        const meshed = await services.generateMesh(
          study.id,
          study.meshSettings.preset,
          study,
          displayModel ?? undefined,
          (message) => say(runtime, message),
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
            document: amendProject(current.document, meshed.message, (latestProject) => replaceStudy(latestProject, { ...latest, meshSettings: meshed.study.meshSettings }))
          }, meshed.message);
        });
        if (!used) return;
        trackUsage("feature_used");
        const bucket = startedAt === null ? null : durationBucket(performance.now() - startedAt);
        if (bucket) trackDetail("mesh_latency", bucket);
      } catch (error) {
        if (isAbortError(error)) {
          store.update((current) => withMessage(patchSlice(current, "mesh", { active: null }), error.message || "Mesh generation cancelled."));
          return;
        }
        trackDetail("error_mesh");
        const message = error instanceof Error ? error.message : String(error);
        fail(study.id, message, `Mesh generation failed: ${message}`);
      }
    },

    cancel(): void {
      services.cancelMeshing("Mesh generation cancelled.");
    },

    async runConvergence(caseId: string, probe?: ConvergenceProbe): Promise<void> {
      if (!edits.commit()) return;
      const state = store.getState();
      const { project, displayModel } = state.document;
      const study = studyOf(state);
      if (!project || !displayModel || study?.type !== "static_stress" || state.mesh.convergence || isSolverRunning(state)) return;
      const abort = new AbortController();
      convergenceAbort = abort;
      const setProgress = (progress: string) => store.update((current) => (current.mesh.convergence ? patchSlice(current, "mesh", { convergence: { studyId: study.id, progress } }) : current));
      store.update((current) => withMessage(
        patchSlice(patchSlice(current, "notices", { failed: null }), "mesh", { convergence: { studyId: study.id, progress: "Mesh 1 of 3: meshing." } }),
        "Starting static mesh-convergence study (coarse → medium → fine)."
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
            return withMessage(current, "Convergence finished, but the study changed during the run; the stale record was not attached.");
          }
          const document = amendProject(current.document, "Mesh convergence recorded.", (latestProject) => ({
            ...latestProject,
            convergenceRecords: [...(latestProject.convergenceRecords ?? []), record],
            updatedAt: new Date().toISOString()
          }));
          return withMessage({ ...current, document }, `Mesh-convergence study complete. ${convergenceHeadline(record)}. Working mesh and active results were unchanged.`);
        });
      } catch (error) {
        if (abort.signal.aborted) {
          say(runtime, "Mesh-convergence study cancelled. No record was saved; the working mesh and active results were unchanged.");
        } else {
          const message = error instanceof Error ? error.message : String(error);
          store.update((current) => withMessage(patchSlice(current, "notices", { failed: { title: "The check with finer meshes failed", message }, dismissedKey: null }), `Mesh-convergence study failed: ${message}`));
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
      services.cancelMeshing(reason);
    }
  };
}
