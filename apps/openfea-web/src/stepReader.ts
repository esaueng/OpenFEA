import type { OcctImportResult } from "occt-import-js";
import { displayMeshOf, stepReaderDifference } from "@openfea/cad/agreement";
import { stepDisplayCacheKey, type StepDisplayLod } from "./stepDisplayTessellation";
import { activeStepReader, setStepReaderReport, type StepReader } from "./stepReaderChoice";
import { readStepFileWithRemus } from "./workers/stepRemusWorkerClient";
import { readStepFileInDisplayWorker, StepReaderStopped } from "./workers/stepDisplayWorkerClient";

/** What read a file on this page. The view and the faces to pick have to come from the same reader. */
const decided = new Map<string, StepReader>();
/** The last read, which the view and the faces to pick share. */
let latest: { key: string; result: Promise<OcctImportResult> } | null = null;

/** The bodies of a STEP file for the 3D view and for picking, with the reader this page uses. */
export function readStepFile(contentBase64: string, content: Uint8Array, lod: StepDisplayLod = "detailed", reader = activeStepReader): Promise<OcctImportResult> {
  if (reader === "opencascade") return readStepFileInDisplayWorker(content, lod);
  const key = stepDisplayCacheKey(contentBase64, lod);
  if (latest?.key === key) return latest.result;
  const result = readWithBoth(key, content, lod);
  latest = { key, result };
  // A read that failed is tried again.
  result.catch(() => { if (latest?.result === result) latest = null; });
  return result;
}

async function readWithBoth(key: string, content: Uint8Array, lod: StepDisplayLod): Promise<OcctImportResult> {
  const before = decided.get(key);
  if (before === "opencascade") return readStepFileInDisplayWorker(content, lod);

  const remus = readStepFileWithRemus(content, lod).then((bodies) => ({ meshes: bodies.map(displayMeshOf) }), (error: unknown) => ({ reason: messageOf(error) }));
  // OpenCASCADE says whether the file can be read at all, as without the trial.
  const reference = await readStepFileInDisplayWorker(content, lod);
  const found = await remus;
  const reason = "reason" in found
    ? `Remus did not read the file: ${found.reason}`
    : differenceTo(reference, found.meshes);

  if (reason === null && "meshes" in found) {
    decided.set(key, "remus");
    setStepReaderReport({ reader: "remus", lod });
    return { success: true, meshes: found.meshes };
  }
  if (before === "remus") throw new StepReaderStopped("The STEP file was read with Remus before, and now it was not. Load the page again.");
  decided.set(key, "opencascade");
  setStepReaderReport({ reader: "opencascade", reason: reason ?? "", lod });
  return reference;
}

function differenceTo(reference: OcctImportResult, meshes: ReturnType<typeof displayMeshOf>[]): string | null {
  if (!reference.success || !reference.meshes?.length) return "OpenCASCADE did not read the file, so there is nothing to compare with";
  const difference = stepReaderDifference(reference.meshes, meshes);
  return difference && `Remus and OpenCASCADE differ: ${difference}`;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
