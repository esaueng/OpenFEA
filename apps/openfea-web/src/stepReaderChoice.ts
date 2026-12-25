// Which kernel reads STEP files for the 3D view and for picking faces.
//
// OpenCASCADE is the default. With Remus switched on both read the file, and
// the bodies of Remus are used only when they have the same faces in the same
// order. So a trial can not move a support or a load of a saved project.
import type { StepDisplayLod } from "./stepDisplayTessellation";

export type StepReader = "opencascade" | "remus";

/** What read a file, and why it was not Remus although it is switched on. */
export type StepReaderReport = { reader: StepReader; reason?: string; lod: StepDisplayLod };

const STORAGE_KEY = "opencae.step.reader";

export function readStepReaderChoice(): StepReader {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "remus" ? "remus" : "opencascade";
  } catch {
    return "opencascade";
  }
}

export function rememberStepReaderChoice(reader: StepReader): void {
  try {
    if (reader === "remus") window.localStorage.setItem(STORAGE_KEY, reader);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Without storage the choice can not outlive the page, and it takes effect only on the next one.
  }
}

/**
 * The choice of this page, which stays until the page is loaded again. The
 * view and the faces to pick are made at different times and count the same
 * triangles, so a change between the two would pick wrong faces.
 */
export const activeStepReader: StepReader = readStepReaderChoice();

let report: StepReaderReport | null = null;
const listeners = new Set<() => void>();

/** About the STEP file that was read last. */
export const stepReaderReport = () => report;

export function setStepReaderReport(next: StepReaderReport): void {
  report = next;
  listeners.forEach((listener) => listener());
}

export function onStepReaderReport(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
