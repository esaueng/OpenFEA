import type { LiveOutcome, LiveRequest, LiveResponse } from "./liveProtocol";

export interface LiveSolver {
  solve(request: Omit<LiveRequest, "id">): Promise<LiveOutcome>;
  /** Ends the worker and gives its memory back. A request that is open is never answered. */
  end(): void;
}

const NOT_STARTED: LiveOutcome = { ok: false, refusal: "failed", message: "The live answer could not start." };

export function startLiveSolver(): LiveSolver {
  const waiting = new Map<number, (outcome: LiveOutcome) => void>();
  const settle = (id: number, outcome: LiveOutcome) => {
    waiting.get(id)?.(outcome);
    waiting.delete(id);
  };
  let worker: Worker | null = null;
  const fail = () => {
    worker?.terminate();
    worker = null;
    [...waiting.keys()].forEach((id) => settle(id, NOT_STARTED));
  };
  let lastId = 0;
  const start = () => {
    const started = new Worker(new URL("./liveWorker.ts", import.meta.url), { type: "module", name: "openfea-live" });
    started.onerror = fail;
    started.onmessageerror = fail;
    started.onmessage = ({ data: { id, ...outcome } }: MessageEvent<LiveResponse>) => settle(id, outcome);
    return started;
  };
  return {
    solve(request) {
      const id = ++lastId;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        try {
          worker ??= start();
          worker.postMessage({ id, ...request } satisfies LiveRequest);
        } catch {
          settle(id, NOT_STARTED);
        }
      });
    },
    end() {
      worker?.terminate();
      worker = null;
      waiting.clear();
    }
  };
}
