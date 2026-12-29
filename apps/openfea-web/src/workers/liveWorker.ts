import { outOfMemoryError } from "@openfea/core-adapter/solve";
import { transferablesOf, createLiveSolver } from "./liveSolve";
import type { LiveOutcome, LiveRequest, LiveResponse } from "./liveProtocol";
import { acquireSolveKernel } from "./solveKernel";

/**
 * Keeps the factorization of the open study, so that the answer can follow a
 * load. It has a kernel of its own: a run has the solve worker to itself, and
 * the page ends this worker when the memory is needed.
 */
type WorkerScope = {
  addEventListener(type: "message", listener: (event: MessageEvent<LiveRequest>) => void): void;
  postMessage(message: LiveResponse, transfer: Transferable[]): void;
};

const workerScope = self as unknown as WorkerScope;
const solver = createLiveSolver(async () => ({ kernel: await acquireSolveKernel() }));
let queue: Promise<void> = Promise.resolve();

workerScope.addEventListener("message", ({ data: { id, ...request } }) => {
  queue = queue.then(async () => {
    const outcome = await solver.solve(request).catch((error: unknown): LiveOutcome => ({ ok: false, refusal: "failed", message: outOfMemoryError(error)?.message ?? (error instanceof Error ? error.message : String(error)) }));
    workerScope.postMessage({ id, ...outcome }, transferablesOf(outcome));
  });
});
