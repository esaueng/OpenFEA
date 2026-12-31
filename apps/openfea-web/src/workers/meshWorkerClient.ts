// Main-thread client for the meshing worker (plan A-M1 spike skeleton).
// Mirrors performanceClient.ts, with three additions:
//   - phase-based progress callbacks per request,
//   - hard cancel via terminate + respawn (gmsh has no cooperative cancel), and
//   - eager teardown: the worker is terminated as soon as its request queue
//     drains, returning the several-hundred-MB gmsh wasm arena to the OS.
//     wasmMesher.ts must instantiate a fresh gmsh module per mesh anyway
//     (module reuse crashes gmsh-wasm 0.1.2), so a kept-alive worker only
//     saved ~100 ms of spawn + a service-worker-cached wasm fetch while
//     pinning the dead arena in the tab's footprint (measured ~1.1 GB during
//     meshing on the 100k-DOF bench) — a bad trade on iOS-class devices.
import type { MeshAttemptContext } from "@openfea/mesh-intake";
import {
  createMeshWorkerRequest,
  isMeshWorkerFailure,
  isMeshWorkerProgress,
  isMeshWorkerSuccess,
  transferablesForMeshWorkerRequest,
  type MeshWorkerOperation,
  type MeshWorkerPayloads,
  type MeshWorkerPhase,
  type MeshWorkerResponse,
  type MeshWorkerResults
} from "./meshProtocol";
import { redactLocalPaths } from "./redactLocalPaths";
import { isAllocationFailure, reportFailureDiagnostic } from "../diagnosticSink";
import { workerClientError } from "./workerClientError";

export type MeshProgressListener = (progress: { phase: MeshWorkerPhase; elapsedMs: number; attempt?: MeshAttemptContext }) => void;

type PendingRequest<Operation extends MeshWorkerOperation = MeshWorkerOperation> = {
  operation: Operation;
  resolve: (result: MeshWorkerResults[Operation]) => void;
  reject: (error: Error) => void;
  onProgress?: MeshProgressListener;
  timeoutId: ReturnType<typeof globalThis.setTimeout>;
};

/** The `code` of the error when the time ran out, and nobody stopped the mesher. */
const MESH_TIMEOUT_CODE = "timeout";

let workerInstance: Worker | null = null;
const pendingRequests = new Map<string, PendingRequest>();

export function wasmMeshingEnabled(): boolean {
  // Default ON (plan A-M4): only an explicit VITE_WASM_MESHING=0 opt-out
  // build disables in-browser meshing (that build swaps this module for
  // meshWorkerClient.disabled.ts at bundle time anyway).
  return import.meta.env.VITE_WASM_MESHING !== "0";
}

export async function meshGeoScriptInWorker(
  payload: MeshWorkerPayloads["meshGeoScript"],
  onProgress?: MeshProgressListener
): Promise<MeshWorkerResults["meshGeoScript"]> {
  return postMeshWorkerRequest("meshGeoScript", payload, onProgress);
}

export async function meshStepFileInWorker(
  payload: MeshWorkerPayloads["meshStepFile"],
  onProgress?: MeshProgressListener
): Promise<MeshWorkerResults["meshStepFile"]> {
  return postMeshWorkerRequest("meshStepFile", payload, onProgress);
}

export async function inspectStepFileInWorker(
  payload: MeshWorkerPayloads["inspectStepFile"],
  onProgress?: MeshProgressListener
): Promise<MeshWorkerResults["inspectStepFile"]> {
  return postMeshWorkerRequest("inspectStepFile", payload, onProgress);
}

export async function repairStepFileInWorker(
  payload: MeshWorkerPayloads["repairStepFile"],
  onProgress?: MeshProgressListener
): Promise<MeshWorkerResults["repairStepFile"]> {
  return postMeshWorkerRequest("repairStepFile", payload, onProgress);
}

export async function postMeshWorkerRequest<Operation extends MeshWorkerOperation>(
  operation: Operation,
  payload: MeshWorkerPayloads[Operation],
  onProgress?: MeshProgressListener
): Promise<MeshWorkerResults[Operation]> {
  if (!wasmMeshingEnabled()) {
    throw new Error("Parts cannot be meshed here.");
  }
  const worker = getMeshWorker();
  if (!worker) {
    throw new Error("This browser cannot mesh parts.");
  }
  const request = createMeshWorkerRequest(operation, payload);
  return new Promise((resolve, reject) => {
    const timeoutMs = operation === "inspectStepFile" ? 30_000 : operation === "repairStepFile" ? 120_000 : 180_000;
    const timeoutId = globalThis.setTimeout(() => cancelMeshWork(`The mesher took longer than ${timeoutMs / 1000} seconds and was stopped. Use a coarser mesh.`, MESH_TIMEOUT_CODE), timeoutMs);
    pendingRequests.set(request.id, { operation, resolve, reject, onProgress, timeoutId } as PendingRequest);
    try {
      worker.postMessage(request, transferablesForMeshWorkerRequest(request));
    } catch (error) {
      pendingRequests.delete(request.id);
      globalThis.clearTimeout(timeoutId);
      releaseMeshWorkerIfIdle();
      reject(workerClientError(error, "The mesher could not start. Reload the page and try again."));
    }
  });
}

/**
 * Hard-cancel all in-flight meshing work. gmsh-wasm runs synchronously inside
 * the worker, so the only reliable cancel is terminating the worker; the next
 * request spawns a fresh one (paying WASM init again, ~100 ms plus fetch).
 */
export function cancelMeshWork(reason = "Meshing was stopped.", code?: string): void {
  const error = Object.assign(new Error(reason), code ? { code } : {});
  error.name = "AbortError";
  for (const pending of pendingRequests.values()) {
    globalThis.clearTimeout(pending.timeoutId);
    pending.reject(error);
  }
  pendingRequests.clear();
  workerInstance?.terminate();
  workerInstance = null;
}

function getMeshWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  if (workerInstance) return workerInstance;
  workerInstance = new Worker(new URL("./meshWorker.ts", import.meta.url), { type: "module", name: "openfea-mesh-worker" });
  workerInstance.addEventListener("message", handleMeshWorkerMessage);
  workerInstance.addEventListener("error", handleMeshWorkerError);
  return workerInstance;
}

function handleMeshWorkerMessage(event: MessageEvent<MeshWorkerResponse>) {
  const response = event.data;
  if (isMeshWorkerProgress(response)) {
    pendingRequests.get(response.id)?.onProgress?.({ phase: response.phase, elapsedMs: response.elapsedMs, ...(response.attempt ? { attempt: response.attempt } : {}) });
    return;
  }
  if (!isMeshWorkerSuccess(response) && !isMeshWorkerFailure(response)) return;
  const pending = pendingRequests.get(response.id);
  if (!pending) return;
  pendingRequests.delete(response.id);
  globalThis.clearTimeout(pending.timeoutId);
  if (isMeshWorkerFailure(response)) {
    const error = new Error(userFacingMeshWorkerMessage(response.error.message));
    // Preserve the error identity across the worker boundary so callers can
    // distinguish quality-gate rejections (MeshQualityError) from transient
    // meshing failures.
    if (response.error.name) error.name = response.error.name;
    if (response.error.code) Object.assign(error, { code: response.error.code });
    // Classified locally from the reply; only the fixed code is reported.
    if (isAllocationFailure(response.error)) reportFailureDiagnostic("error_out_of_memory");
    pending.reject(error);
    releaseMeshWorkerIfIdle();
    return;
  }
  pending.resolve(response.result as never);
  releaseMeshWorkerIfIdle();
}

/**
 * Terminate the worker once no requests are in flight. The mesh result has
 * already been transferred to the main thread at this point; keeping the
 * worker alive would only pin the dead gmsh module arena (fresh module per
 * mesh is mandatory regardless). The next request respawns via getMeshWorker.
 */
function releaseMeshWorkerIfIdle(): void {
  if (pendingRequests.size > 0) return;
  workerInstance?.terminate();
  workerInstance = null;
}

function handleMeshWorkerError(event: ErrorEvent) {
  // Fixed code only: the event's message, filename and line never leave the page.
  reportFailureDiagnostic("error_worker");
  const error = new Error(event.message ? userFacingMeshWorkerMessage(event.message) : "The mesher stopped. Try again.");
  for (const pending of pendingRequests.values()) {
    globalThis.clearTimeout(pending.timeoutId);
    pending.reject(error);
  }
  pendingRequests.clear();
  workerInstance?.terminate();
  workerInstance = null;
}

/**
 * Worker failures surface verbatim in the mesh step ("Needs attention"); a
 * module-load failure would otherwise show the dev server's /@fs/<home dir>/...
 * URL. Dev builds keep the full text in the console for contributors; the UI shows file names only.
 */
function userFacingMeshWorkerMessage(message: string): string {
  const redacted = redactLocalPaths(message);
  if (import.meta.env.DEV && redacted !== message) console.warn("[OpenFEA mesh worker]", message);
  return redacted;
}
