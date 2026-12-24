import type { ValidationBenchmarkId } from "../validation/benchmarkRegistry";
import { loadModule } from "../lib/loadModule";

self.onmessage = async (event: MessageEvent<{ id: ValidationBenchmarkId }>) => {
  try {
    const { configureValidationGmshWasm } = await loadModule(() => import("../validation/validationWasmRuntime"));
    configureValidationGmshWasm();
    const { runValidationBenchmark } = await loadModule(() => import("../validation/runValidationBenchmark"));
    const result = await runValidationBenchmark(event.data.id);
    self.postMessage({ ok: true, result });
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : "Validation benchmark failed." });
  }
};
