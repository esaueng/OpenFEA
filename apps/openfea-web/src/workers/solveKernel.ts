import { createKernel, type Kernel } from "@openfea/kernel";
import { solveThreadCount } from "../lib/solveThreads";

/** WebAssembly memory never shrinks, so a kernel that grew past this is dropped after the solve. */
const RETAINED_BYTES = 512 * 2 ** 20;

let current: Promise<Kernel> | undefined;

/** The kernel in use, or a new one. One that failed to start is not remembered, so the next solve tries again. */
function startedKernel(): Promise<Kernel> {
  if (current) return current;
  const starting = start();
  current = starting;
  starting.catch(() => {
    if (current === starting) current = undefined;
  });
  return starting;
}

/**
 * The solve worker's numerical kernel, with one helper thread per spare core
 * where the browser allows shared memory and single-threaded elsewhere.
 */
export async function acquireSolveKernel(): Promise<Kernel> {
  const kernel = await startedKernel();
  if (kernel.usable) return kernel;
  current = undefined;
  return startedKernel();
}

/** Gives the memory of a large solve back to the browser. */
export async function releaseSolveKernel(): Promise<void> {
  const kernel = await current?.catch(() => undefined);
  if (!kernel || (kernel.usable && kernel.memoryBytes <= RETAINED_BYTES)) return;
  current = undefined;
  if (kernel.usable) kernel.dispose();
}

function start(): Promise<Kernel> {
  return createKernel({
    threads: solveThreadCount(),
    spawnHelper: (start) => {
      const helper = new Worker(new URL("./kernelHelperWorker.ts", import.meta.url), { type: "module", name: "openfea-kernel-helper" });
      helper.postMessage(start);
      return helper;
    }
  });
}
