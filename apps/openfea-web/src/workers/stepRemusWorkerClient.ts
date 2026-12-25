import type { CadBody } from "@openfea/cad";
import type { StepDisplayLod } from "../stepDisplayTessellation";

const STEP_REMUS_TIMEOUT_MS = 20_000;
let requestId = 0;

type WorkerResponse = { id: number; bodies?: CadBody[]; refusal?: string };

/** The bodies of a STEP file as Remus reads them. Rejects with the reason when it does not read all of it. */
export async function readStepFileWithRemus(content: Uint8Array, lod: StepDisplayLod): Promise<CadBody[]> {
  const worker = new Worker(new URL("./stepRemusWorker.ts", import.meta.url), { type: "module" });
  const id = ++requestId;
  try {
    return await new Promise<CadBody[]>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => reject(new Error("it took longer than 20 seconds")), STEP_REMUS_TIMEOUT_MS);
      worker.onerror = () => {
        globalThis.clearTimeout(timer);
        reject(new Error("it did not start"));
      };
      worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
        if (data.id !== id) return;
        globalThis.clearTimeout(timer);
        if (data.bodies) resolve(data.bodies);
        else reject(new Error(data.refusal ?? "it gave no reason"));
      };
      const transferred = content.slice().buffer as ArrayBuffer;
      worker.postMessage({ id, content: transferred, lod }, [transferred]);
    });
  } finally {
    worker.terminate();
  }
}
