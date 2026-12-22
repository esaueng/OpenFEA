import { cancelRun, createProject, generateMesh, getResults, getRunVariant, importLocalProject, loadSampleProject, repairUploadedStepModel, runMeshConvergence, runSimulation, saveRunReportCaptures, subscribeToRun, uploadModel } from "../lib/api";
import { prepareBlobSaveToDisk } from "../lib/fileSave";
import { cancelWasmMeshing } from "../lib/wasmMeshing";
import { captureResultViews } from "../report/captureResultViews";
import { preparePlaybackFramesInWorker } from "../workers/performanceClient";

/** Work the workspace hands to the solver, the mesher, the workers and the disk. Tests replace it. */
export const defaultWorkspaceServices = {
  runSimulation,
  subscribeToRun,
  getResults,
  getRunVariant,
  cancelRun,
  saveRunReportCaptures,
  generateMesh,
  cancelMeshing: cancelWasmMeshing,
  runMeshConvergence,
  loadSampleProject,
  createProject,
  importLocalProject,
  uploadModel,
  repairUploadedStepModel,
  preparePlaybackFrames: preparePlaybackFramesInWorker,
  captureResultViews,
  prepareBlobSaveToDisk
};

export type WorkspaceServices = typeof defaultWorkspaceServices;
