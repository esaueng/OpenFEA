import { createKernel, type Kernel } from "@openfea/kernel";

/** Beyond this the factorization gains little and a laptop has no core left for the page. */
const MAX_THREADS = 8;
/** WebAssembly memory never shrinks, so a kernel that grew past this is dropped after the solve. */
const RETAINED_BYTES = 512 * 2 ** 20;

let current: Promise<Kernel> | undefined;

/**
 * The solve worker's numerical kernel, with one helper thread per spare core
 * where the browser allows shared memory and single-threaded elsewhere.
 */
export async function acquireSolveKernel(): Promise<Kernel> {
  const kernel = await (current ??= start());
  return kernel.usable ? kernel : (current = start());
}

/** Gives the memory of a large solve back to the browser. */
export async function releaseSolveKernel(): Promise<void> {
  const kernel = await current;
  if (!kernel || (kernel.usable && kernel.memoryBytes <= RETAINED_BYTES)) return;
  current = undefined;
  if (kernel.usable) kernel.dispose();
}

function start(): Promise<Kernel> {
  return createKernel({
    // Leave a core for the page, which keeps rendering during the solve.
    threads: Math.min(MAX_THREADS, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)),
    spawnHelper: (start) => {
      const helper = new Worker(new URL("./kernelHelperWorker.ts", import.meta.url), { type: "module", name: "openfea-kernel-helper" });
      helper.postMessage(start);
      return helper;
    }
  });
}
