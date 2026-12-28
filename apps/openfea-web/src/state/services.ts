import { cancelRun, createProject, generateMesh, getResults, getRunVariant, importLocalProject, loadSampleProject, repairUploadedStepModel, runMeshConvergence, runSimulation, subscribeToRun, uploadModel } from "../lib/api";
import { prepareBlobSaveToDisk } from "../lib/fileSave";
import { cancelWasmMeshing } from "../lib/wasmMeshing";
import type { captureResultViews } from "../report/captureResultViews";
import { startLiveSolver } from "../workers/liveWorkerClient";
import { preparePlaybackFramesInWorker } from "../workers/performanceClient";
import { loadModule } from "../lib/loadModule";

/** Work the workspace hands to the solver, the mesher, the workers and the disk. Tests replace it. */
export const defaultWorkspaceServices = {
  runSimulation,
  subscribeToRun,
  getResults,
  getRunVariant,
  cancelRun,
  generateMesh,
  cancelMeshing: cancelWasmMeshing,
  runMeshConvergence,
  startLiveSolver,
  loadSampleProject,
  createProject,
  importLocalProject,
  uploadModel,
  repairUploadedStepModel,
  preparePlaybackFrames: preparePlaybackFramesInWorker,
  captureResultViews: (async (options) => (await loadModule(() => import("./exportTools"))).captureResultViews(options)) as typeof captureResultViews,
  prepareBlobSaveToDisk
};

export type WorkspaceServices = typeof defaultWorkspaceServices;
