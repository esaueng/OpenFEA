// In-browser meshing worker, with our own mesher and gmsh-wasm (plan A-M1 spike skeleton).
// Mirrors performanceWorker.ts conventions. gmsh-wasm (and the whole
// @openfea/mesh-intake meshing path) is loaded via dynamic import inside the
// worker so the initial app bundle never pays for the ~44 MB WASM asset.
import { runMeshOperation, type ReportMeshPhase } from "./meshOperations";
import {
  normalizeMeshWorkerError,
  transferablesForMeshWorkerResult,
  type MeshWorkerRequest,
  type MeshWorkerResponse
} from "./meshProtocol";
import type { CadReader } from "@openfea/cad";
import { loadModule } from "../lib/loadModule";

type WorkerScope = {
  addEventListener(type: "message", listener: (event: MessageEvent<MeshWorkerRequest>) => void): void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

const workerScope = self as unknown as WorkerScope;

workerScope.addEventListener("message", (event) => {
  void handleRequest(event.data);
});

/** Our own mesher, 1.6 MB instead of the 11 MB of Gmsh. */
async function loadCadReader(): Promise<CadReader> {
  const [{ createCadReader }, { cadWasmBinary }] = await Promise.all([loadModule(() => import("@openfea/cad")), loadModule(() => import("./cadWasmBinary"))]);
  return createCadReader(await cadWasmBinary());
}

async function handleRequest(request: MeshWorkerRequest): Promise<void> {
  const started = Date.now();
  const reportPhase: ReportMeshPhase = (phase, elapsedMs, attempt) => {
    workerScope.postMessage({
      id: request.id,
      operation: request.operation,
      kind: "progress",
      phase,
      elapsedMs: elapsedMs ?? Date.now() - started,
      ...(attempt ? { attempt } : {})
    } satisfies MeshWorkerResponse);
  };
  try {
    // Lazy-load the meshing library (which itself lazy-loads the gmsh WASM
    // module) only when the first meshing request arrives.
    // Production deploys serve gmsh-core.wasm gzip-precompressed (Cloudflare's
    // 25 MiB per-asset cap); hand the intake loader the browser-side fetch +
    // gunzip strategy before any gmsh module is instantiated.
    const [intake, { gmshWasmModuleOptions }] = await Promise.all([loadModule(() => import("@openfea/mesh-intake")), loadModule(() => import("./gmshWasmBinary"))]);
    intake.configureGmshWasmModuleOptions(gmshWasmModuleOptions);
    const result = await runMeshOperation(intake, request, reportPhase, loadCadReader);
    const response = {
      id: request.id,
      operation: request.operation,
      ok: true,
      result
    } as MeshWorkerResponse;
    workerScope.postMessage(response, transferablesForMeshWorkerResult(result));
  } catch (error) {
    workerScope.postMessage({
      id: request.id,
      operation: request.operation,
      ok: false,
      error: normalizeMeshWorkerError(error)
    } satisfies MeshWorkerResponse);
  }
}
