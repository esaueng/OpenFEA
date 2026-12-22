import { createKernel, type Kernel } from "@openfea/kernel";
import { afterEach, expect, test, vi } from "vitest";
import { acquireSolveKernel, releaseSolveKernel } from "./solveKernel";

vi.mock("@openfea/kernel", () => ({ createKernel: vi.fn() }));

const kernel = () => ({ usable: true, memoryBytes: 2 ** 40, dispose: vi.fn() }) as unknown as Kernel;

afterEach(async () => {
  await releaseSolveKernel();
  vi.mocked(createKernel).mockReset();
});

test("a kernel that could not be loaded is loaded again for the next solve", async () => {
  const started = kernel();
  vi.mocked(createKernel).mockRejectedValueOnce(new Error("The numerical kernel could not be loaded (HTTP 503).")).mockResolvedValueOnce(started);
  await expect(acquireSolveKernel()).rejects.toThrow("HTTP 503");
  await expect(releaseSolveKernel()).resolves.toBeUndefined();
  expect(await acquireSolveKernel()).toBe(started);
  expect(createKernel).toHaveBeenCalledTimes(2);
});

test("a kernel that stopped working is replaced once, and a working one is used again", async () => {
  const [broken, next] = [{ ...kernel(), usable: false } as Kernel, kernel()];
  vi.mocked(createKernel).mockResolvedValueOnce(broken).mockResolvedValueOnce(next);
  expect(await acquireSolveKernel()).toBe(next);
  expect(await acquireSolveKernel()).toBe(next);
  expect(createKernel).toHaveBeenCalledTimes(2);
});
