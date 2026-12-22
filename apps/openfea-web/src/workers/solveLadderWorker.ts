// Dedicated worker for the ?solveLadder harness: generates one deterministic
// ladder fixture and solves it with the production CPU solver, off the main
// thread like a real browser solve.
import { acquireSolveKernel } from "./solveKernel";
import { runLadderCase, type LadderCaseRequest, type LadderCaseResult } from "./solveLadderRun";

type WorkerScope = {
  addEventListener(type: "message", listener: (event: MessageEvent<{ kind: "run"; request: LadderCaseRequest }>) => void): void;
  postMessage(message: { kind: "result"; result: LadderCaseResult }): void;
};

const workerScope = self as unknown as WorkerScope;

workerScope.addEventListener("message", (event) => {
  if (event.data?.kind === "run") void run(event.data.request);
});

async function run(request: LadderCaseRequest): Promise<void> {
  let result: LadderCaseResult;
  try {
    result = runLadderCase(request, await acquireSolveKernel());
  } catch (error) {
    result = {
      ok: false,
      caseId: `${request.shape}-${request.order.toLowerCase()}-${request.rung}-${request.analysis}`,
      analysis: request.analysis,
      error: error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error)
    };
  }
  workerScope.postMessage({ kind: "result", result });
}
