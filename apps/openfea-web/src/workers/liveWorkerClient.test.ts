import { afterEach, describe, expect, test, vi } from "vitest";
import type { LiveRequest } from "./liveProtocol";
import { startLiveSolver } from "./liveWorkerClient";

class FakeWorker {
  static made: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  readonly postMessage = vi.fn<(message: LiveRequest) => void>();
  readonly terminate = vi.fn();
  constructor() {
    FakeWorker.made.push(this);
  }
}

const request = { stiffnessKey: "a" } as Omit<LiveRequest, "id">;
afterEach(() => {
  FakeWorker.made = [];
  vi.unstubAllGlobals();
});

describe("the worker of the live answer", () => {
  test("is kept for the next request, and answers each by its number", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const solver = startLiveSolver();
    const [first, second] = [solver.solve(request), solver.solve(request)];
    expect(FakeWorker.made).toHaveLength(1);
    const [worker] = FakeWorker.made;
    const ids = worker!.postMessage.mock.calls.map(([{ id }]) => id);
    worker!.onmessage!({ data: { id: ids[1], ok: true, fields: [] } });
    worker!.onmessage!({ data: { id: ids[0], ok: false, refusal: "nonlinear", message: "" } });
    expect(await second).toEqual({ ok: true, fields: [] });
    expect(await first).toMatchObject({ refusal: "nonlinear" });
  });

  test("says that it failed when the worker breaks, and starts another for the next request", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const solver = startLiveSolver();
    const asked = solver.solve(request);
    FakeWorker.made[0]!.onerror!();
    expect(await asked).toMatchObject({ ok: false, refusal: "failed" });
    expect(FakeWorker.made[0]!.terminate).toHaveBeenCalledOnce();
    void solver.solve(request);
    expect(FakeWorker.made).toHaveLength(2);
    solver.end();
    expect(FakeWorker.made[1]!.terminate).toHaveBeenCalledOnce();
  });

  test("says that it failed where there are no workers", async () => {
    vi.stubGlobal("Worker", undefined);
    expect(await startLiveSolver().solve(request)).toMatchObject({ ok: false, refusal: "failed" });
  });
});
