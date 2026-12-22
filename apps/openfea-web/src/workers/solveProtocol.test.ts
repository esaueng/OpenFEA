import { describe, expect, test } from "vitest";
import type { ResultSummary, RunVariantResult } from "@openfea/schema";
import {
  createSolveWorkerRequestId,
  isSolveWorkerProgress,
  isSolveWorkerResult,
  isSolveWorkerVariant,
  normalizeSolveWorkerError,
  transferablesForSolveResult,
  transferablesForVariant
} from "./solveProtocol";
import type { LocalSolveResult } from "./performanceProtocol";

describe("solve worker protocol", () => {
  test("generates unique solve request ids", () => {
    const first = createSolveWorkerRequestId();
    const second = createSolveWorkerRequestId();
    expect(first).toMatch(/^solve-/);
    expect(second).not.toBe(first);
  });

  test("recognizes progress and result envelopes", () => {
    expect(isSolveWorkerProgress({ kind: "progress", id: "solve-1", event: { phase: "assemble", completed: 1, total: 2 } })).toBe(true);
    expect(isSolveWorkerProgress({ kind: "result", id: "solve-1" })).toBe(false);
    expect(isSolveWorkerResult({ kind: "result", id: "solve-1", ok: true, solverBackend: "opencae-core-sparse-tet", result: { summary: {}, fields: [] } })).toBe(true);
    expect(isSolveWorkerResult({ kind: "result", id: "solve-1", ok: false, error: { name: "Error", message: "nope" } })).toBe(true);
    expect(isSolveWorkerResult({ kind: "result", id: "solve-1", ok: false, error: {} })).toBe(false);
    expect(isSolveWorkerResult({ kind: "progress", id: "solve-1" })).toBe(false);
    expect(isSolveWorkerVariant({ kind: "variant", id: "solve-1", variant: { id: "case:gust" } })).toBe(true);
    expect(isSolveWorkerVariant({ kind: "variant", id: "solve-1", variant: null })).toBe(false);
  });

  test("normalizes errors with optional machine-readable codes", () => {
    expect(normalizeSolveWorkerError(new Error("boom"), "cancelled")).toEqual({ name: "Error", message: "boom", code: "cancelled" });
    expect(normalizeSolveWorkerError("plain reason")).toEqual({ name: "Error", message: "plain reason" });
  });

  test("collects typed-array field buffers as transferables", () => {
    const typed = new Float64Array([1, 2, 3]);
    const result = {
      summary: {} as ResultSummary,
      fields: [
        { id: "a", values: [1, 2, 3] },
        { id: "b", values: typed }
      ]
    } as unknown as LocalSolveResult;
    expect(transferablesForSolveResult(result)).toEqual([typed.buffer]);
  });

  test("collects streamed variant buffers independently", () => {
    const typed = new Float32Array([4, 5, 6]);
    const variant = {
      id: "case:gust",
      name: "Gust",
      kind: "case",
      caseId: "gust",
      summary: {} as ResultSummary,
      fields: [{ id: "field-gust", values: typed }]
    } as unknown as RunVariantResult;

    expect(transferablesForVariant(variant)).toEqual([typed.buffer]);
  });

  test("hands over the values inside the part once each, and copies those of a streamed case", () => {
    const volumeMesh = { nodePositions: new Float32Array(12), connectivity: new Uint32Array(4), nodesPerElement: 4 as const };
    const stateWith = (...arrays: Float32Array[]) => ({ displacement: arrays[0], fields: [{ type: "displacement" as const, units: "mm", values: arrays[1]! }] });
    const [first, second] = [stateWith(new Float32Array(12), new Float32Array(4)), stateWith(new Float32Array(12), new Float32Array(4))];
    const variants = [first, second].map((state, index) => ({ id: `case:${index}`, fields: [], volumeStates: [state] })) as unknown as RunVariantResult[];
    const result = { summary: {} as ResultSummary, fields: [], variants, volumeMesh, volumeStates: [first] } as unknown as LocalSolveResult;

    const buffers = transferablesForSolveResult(result);
    expect(new Set(buffers).size).toBe(buffers.length);
    expect(buffers).toHaveLength(6);
    // The first streamed case is part of the final result, so its buffers must still be there.
    expect(transferablesForVariant(variants[0]!)).toEqual([]);
    const received = structuredClone(result, { transfer: buffers });
    expect(received.volumeStates![0]!.displacement).toHaveLength(12);
    expect(volumeMesh.nodePositions).toHaveLength(0);
  });
});
