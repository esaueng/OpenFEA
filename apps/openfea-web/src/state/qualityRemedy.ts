import type { QualityRemedy } from "../resultQuality";
import { finerMeshSizing } from "./meshCommands";
import type { Workspace } from "./workspace";
import { studyOf } from "./workspaceState";

/** Does what the result-quality card offers: solves again on a finer mesh, or opens the Mesh step. */
export function applyQualityRemedy({ store, select, documents, selection, runs }: Pick<Workspace, "store" | "select" | "documents" | "selection" | "runs">, remedy: QualityRemedy): void {
  const state = store.getState();
  const study = studyOf(state);
  const finer = remedy === "finer_mesh" && study ? finerMeshSizing(study.meshSettings) : null;
  if (!finer) return void selection.goToStep("mesh");
  // Without a run the new size would only take the mesh and the current results away.
  if (!select.canRun(state)) return;
  documents.setMeshSizing(finer);
  void runs.start();
}
