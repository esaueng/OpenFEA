import type { OcctImportResult, OcctMesh } from "occt-import-js";
import { displayMeshOf } from "@openfea/cad/agreement";
import { loadModule } from "./lib/loadModule";
import { stepDisplayCacheKey, type StepDisplayLod } from "./stepDisplayTessellation";
import { activeStepReader, setStepReaderReport, type StepReaderReport } from "./stepReaderChoice";
import { readStepFileWithRemus } from "./workers/stepRemusWorkerClient";
import { readStepFileInDisplayWorker, StepReaderStopped } from "./workers/stepDisplayWorkerClient";

/** What read each file on this page. The view and the faces to pick have to come from the same reader. */
const decided = new Map<string, StepReaderReport>();
/** Reads that are not finished, and the last one that is. The view and the faces to pick share them. */
const running = new Map<string, Promise<OcctImportResult>>();
let latest: { key: string; result: Promise<OcctImportResult> } | null = null;
/** Reads in the order they were asked for, and the one the menu is about. */
let asked = 0;
let reported = 0;

/** The bodies of a STEP file for the 3D view and for picking, with the reader this page uses. */
export async function readStepFile(contentBase64: string, content: Uint8Array, lod: StepDisplayLod = "detailed", reader = activeStepReader): Promise<OcctImportResult> {
  if (reader === "opencascade") return readStepFileInDisplayWorker(content, lod);
  const key = stepDisplayCacheKey(contentBase64, lod);
  const order = (asked += 1);
  const result = await sharedRead(key, content, lod);
  const report = decided.get(key);
  // The menu is about the part that was opened last, not about the one that
  // took longest, nor about a file that no part came from.
  if (report && order > reported && result.success && result.meshes?.length) {
    reported = order;
    setStepReaderReport(report);
  }
  return result;
}

function sharedRead(key: string, content: Uint8Array, lod: StepDisplayLod): Promise<OcctImportResult> {
  const shared = running.get(key) ?? (latest?.key === key ? latest.result : undefined);
  if (shared) return shared;
  // A read that failed is tried again.
  const result: Promise<OcctImportResult> = readWithBoth(key, content, lod)
    .then((meshes) => { latest = { key, result }; return meshes; })
    .finally(() => running.delete(key));
  running.set(key, result);
  return result;
}

async function readWithBoth(key: string, content: Uint8Array, lod: StepDisplayLod): Promise<OcctImportResult> {
  const before = decided.get(key)?.reader;
  if (before === "opencascade") return readStepFileInDisplayWorker(content, lod);

  const remus = readStepFileWithRemus(content, lod).then((bodies) => ({ meshes: bodies.map(displayMeshOf) }), (error: unknown) => ({ reason: messageOf(error) }));
  if (before === "remus") {
    // Compared the first time. The same bytes give the same triangles.
    const again = await remus;
    if ("meshes" in again) return { success: true, meshes: again.meshes };
    throw new StepReaderStopped("The STEP file was read with Remus before, and now it was not. Load the page again.");
  }
  // OpenCASCADE says whether the file can be read at all, as without the trial.
  const reference = await readStepFileInDisplayWorker(content, lod);
  const found = await remus;
  const reason = "reason" in found
    ? `Remus did not read the file: ${found.reason}`
    : await whyNotRemus(reference, found.meshes);

  if (reason === null && "meshes" in found) {
    decided.set(key, { reader: "remus", lod });
    return { success: true, meshes: found.meshes };
  }
  decided.set(key, { reader: "opencascade", reason: reason ?? "", lod });
  return reference;
}

async function whyNotRemus(reference: OcctImportResult, meshes: OcctMesh[]): Promise<string | null> {
  if (!reference.success || !reference.meshes?.length) return "OpenCASCADE did not read the file, so there is nothing to compare with";
  try {
    const { stepReadersDiffer } = await loadModule(() => import("./stepReaderCheck"));
    return stepReadersDiffer(reference.meshes, meshes);
  } catch (error) {
    return `Remus and OpenCASCADE could not be compared: ${messageOf(error)}`;
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
