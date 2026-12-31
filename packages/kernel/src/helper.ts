/**
 * Body of a kernel helper thread.
 *
 * The host owns thread creation because it differs per platform: a Web Worker
 * in the browser, `worker_threads` in Node. Either way the worker receives one
 * `KernelHelperStart` message and passes it here. The call blocks for the life
 * of the kernel, so the worker must do nothing else.
 */
export type KernelHelperStart = {
  module: WebAssembly.Module;
  memory: WebAssembly.Memory;
  /** Top of this thread's stack in shared memory. */
  stackTop: number;
  /** Base of this thread's thread-local storage in shared memory. */
  tlsBase: number;
};

type HelperExports = {
  __stack_pointer: WebAssembly.Global;
  __wasm_init_tls(base: number): void;
  pool_helper_main(): void;
  pool_helper_failed(): void;
};

export function runKernelHelper(start: KernelHelperStart): void {
  const instance = new WebAssembly.Instance(start.module, {
    // Only the calling thread reports progress; helpers still need the import.
    env: { memory: start.memory, host_progress: () => 0 }
  });
  const exports = instance.exports as unknown as HelperExports;
  exports.__stack_pointer.value = start.stackTop;
  exports.__wasm_init_tls(start.tlsBase);
  try {
    exports.pool_helper_main();
  } catch {
    // The calling thread waits for this one. Told so, it reports the cause.
    exports.__stack_pointer.value = start.stackTop;
    exports.pool_helper_failed();
  }
}
