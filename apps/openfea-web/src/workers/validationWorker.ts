import type { CadReader } from "@openfea/cad";
import type { ValidationBenchmarkId } from "../validation/benchmarkRegistry";
import { loadModule } from "../lib/loadModule";

self.onmessage = async (event: MessageEvent<{ id: ValidationBenchmarkId }>) => {
  try {
    const { runValidationBenchmark } = await loadModule(() => import("../validation/runValidationBenchmark"));
    const result = await runValidationBenchmark(event.data.id, loadCadReader);
    self.postMessage({ ok: true, result });
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : "The check could not run." });
  }
};

async function loadCadReader(): Promise<CadReader> {
  const [{ createCadReader }, { cadWasmBinary }] = await Promise.all([loadModule(() => import("@openfea/cad")), loadModule(() => import("./cadWasmBinary"))]);
  return createCadReader(await cadWasmBinary());
}
