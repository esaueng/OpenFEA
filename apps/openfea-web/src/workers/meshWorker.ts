// The mesh worker: our own reader and mesher, off the main thread. Both, and the
// whole of @openfea/mesh-intake, are loaded when the first request arrives, so
// that the page does not pay for them.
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

async function loadCadReader(): Promise<CadReader> {
  const [{ createCadReader }, { cadWasmBinary }] = await Promise.all([loadModule(() => import("@openfea/cad")), loadModule(() => import("./cadWasmBinary"))]);
  return createCadReader(await cadWasmBinary());
}

async function handleRequest(request: MeshWorkerRequest): Promise<void> {
  const started = Date.now();
  const reportPhase: ReportMeshPhase = (phase) => {
    workerScope.postMessage({
      id: request.id,
      operation: request.operation,
      kind: "progress",
      phase,
      elapsedMs: Date.now() - started
    } satisfies MeshWorkerResponse);
  };
  try {
    const intake = await loadModule(() => import("@openfea/mesh-intake"));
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
