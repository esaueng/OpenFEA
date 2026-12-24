import type { CustomMaterial, DisplayModel, RunVariantResult, Study } from "@openfea/schema";
import type { SolveProgressEvent } from "@openfea/solve-pipeline";
import { volumeBuffers } from "../resultVolume";
import type { LocalSolveResult } from "./performanceProtocol";

/**
 * Message protocol for the dedicated solve worker (solveWorker.ts). Mirrors the
 * performanceProtocol conventions (id-correlated request/response envelopes),
 * plus interim progress messages and a cooperative cancel request.
 *
 * The solve worker is separate from the shared performance worker on purpose:
 * cancelling a solve may terminate the worker outright, which must never kill
 * unrelated STL decode or playback preparation work.
 */

export type SolveWorkerSolvePayload = {
  runId: string;
  study: Study;
  /** The thermal studies that temperature loads of `study` read, without their meshes. */
  sourceStudies?: Study[];
  displayModel?: DisplayModel;
  customMaterials?: CustomMaterial[];
  debugResults?: boolean;
};

export type SolveWorkerRequest =
  | { kind: "solve"; id: string; payload: SolveWorkerSolvePayload }
  | { kind: "cancel"; id: string };

export type SolveWorkerProgressMessage = {
  kind: "progress";
  id: string;
  event: SolveProgressEvent;
};

export type SolveWorkerVariantMessage = {
  kind: "variant";
  id: string;
  variant: RunVariantResult;
  surfaceMesh?: unknown;
};

export type SolveWorkerErrorShape = {
  name: string;
  message: string;
  /** Machine-readable failure code (e.g. "cancelled", "max-dofs-exceeded"). */
  code?: string;
};

export type SolveWorkerResultMessage =
  | {
      kind: "result";
      id: string;
      ok: true;
      solverBackend: string;
      result: LocalSolveResult;
      /**
       * Peak worker-heap bytes observed via performance.memory samples taken
       * inside the solver progress hook (Chrome-only, non-standard API; absent
       * on WebKit/Firefox). Measurement telemetry for the ?solveBench=1
       * harness — never a result value.
       */
      workerPeakHeapBytes?: number;
    }
  | { kind: "result"; id: string; ok: false; error: SolveWorkerErrorShape };

export type SolveWorkerResponse = SolveWorkerProgressMessage | SolveWorkerVariantMessage | SolveWorkerResultMessage;

let solveRequestCounter = 0;

export function createSolveWorkerRequestId(): string {
  solveRequestCounter += 1;
  const uniquePart = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${solveRequestCounter.toString(36)}`;
  return `solve-${uniquePart}`;
}

export function isSolveWorkerProgress(value: unknown): value is SolveWorkerProgressMessage {
  return isRecord(value) && value.kind === "progress" && typeof value.id === "string" && isRecord(value.event);
}

export function isSolveWorkerVariant(value: unknown): value is SolveWorkerVariantMessage {
  return isRecord(value) && value.kind === "variant" && typeof value.id === "string" && isRecord(value.variant);
}

export function isSolveWorkerResult(value: unknown): value is SolveWorkerResultMessage {
  if (!isRecord(value) || value.kind !== "result" || typeof value.id !== "string") return false;
  if (value.ok === true) return isRecord(value.result);
  return value.ok === false && isRecord(value.error) && typeof (value.error as { message?: unknown }).message === "string";
}

export function normalizeSolveWorkerError(error: unknown, code?: string): SolveWorkerErrorShape {
  if (error instanceof Error) {
    return {
      name: error.name || "Error",
      message: error.message || "The solver stopped. Run it again.",
      ...(code ? { code } : {})
    };
  }
  return {
    name: "Error",
    message: typeof error === "string" ? error : "The solver stopped. Run it again.",
    ...(code ? { code } : {})
  };
}

/**
 * Big numeric buffers move instead of being copied. Surface fields are plain
 * arrays today; the values inside the part are typed arrays.
 */
export function transferablesForSolveResult(result: LocalSolveResult): Transferable[] {
  return [...transferablesForFields(result.fields ?? []), ...volumeBuffers(result)];
}

/** The values inside the part are copied: the first streamed case is also part of the final result. */
export function transferablesForVariant(variant: RunVariantResult): Transferable[] {
  return transferablesForFields(variant.fields);
}

function transferablesForFields(fields: RunVariantResult["fields"]): Transferable[] {
  const buffers = new Set<ArrayBuffer>();
  for (const field of fields) {
    const values = (field as { values?: unknown }).values;
    if (values instanceof Float64Array || values instanceof Float32Array) buffers.add(values.buffer as ArrayBuffer);
  }
  return [...buffers];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
