import type { DisplayModel, Study } from "@openfea/schema";
import { STUDY_TYPES, type StudyDiagnostic, type StudyGap } from "@openfea/study-core";
import { studyDiagnostics } from "../runReadiness";
import type { MovementNote } from "../setupFindings";
import { loadDisplayLabels, supportDisplayLabels } from "../supportLabels";
import { lowerFirst } from "../textCase";
import type { EntryKind } from "./outline";
import type { StepId } from "./steps";

/** Something the study needs before it can run. */
export interface Gap {
  id: string;
  /** Absent for something that is there but wrong. */
  missing?: StudyGap | "hold" | "part";
  /** What to do, for lists: "Choose a material". */
  task: string;
  /** The same as the app asks for it. */
  question: string;
  detail: string;
  /** Where it is closed. */
  step: StepId;
  entry?: { kind: EntryKind; id: string };
}

interface GapInput {
  study: Study;
  displayModel: DisplayModel;
  diagnostics: ReturnType<typeof studyDiagnostics>;
  /** Why the part cannot be meshed as it is. */
  geometryProblems?: readonly string[];
  /** How the part can still move, once that is known. */
  movement?: MovementNote | null;
}

const ASKED_IN_ORDER: readonly StudyGap[] = ["material", "support", "load", "size"];
const SETUP_ORDER: readonly StepId[] = ["material", "supports", "loads", "connections", "mesh", "run"];

/** All that keeps the study from running, in the order the app asks for it. */
export function gapsOf({ study, displayModel, diagnostics, geometryProblems = [], movement }: GapInput): Gap[] {
  const missing = ASKED_IN_ORDER.flatMap((kind) => missingGaps(study, kind, diagnostics.filter((item) => item.missing === kind)));
  // An empty load case is no second gap while there is no load at all.
  const isEmpty = (step: StepId) => missing.some((gap) => gap.step === step && !gap.entry);
  const gaps = [
    ...partGaps(displayModel, geometryProblems),
    ...missing,
    ...SETUP_ORDER.flatMap((step) => wrongGaps(study, step, diagnostics.filter((item) => !item.missing && stepOf(item) === step && (item.entryId !== undefined || !isEmpty(step)))))
  ];
  const isHoldKnown = !gaps.some(({ step }) => step === "supports" || step === "connections");
  if (isHoldKnown && movement?.isRefused) {
    gaps.push({ id: "hold", missing: "hold", task: movement.title.replace(/\.$/u, ""), question: movement.title, detail: movement.detail, step: movement.step });
  }
  return gaps;
}

/** Such as "choose a material, hold the part." With what is wrong, where something is. */
export function missingText(gaps: readonly Gap[]): string {
  return `${gaps.map(({ missing, task, detail }) => (missing ? lowerFirst(task) : `${lowerFirst(task)} (${lowerFirst(detail.replace(/\.$/u, ""))})`)).join(", ")}.`;
}

/** A mesh needs all of the setup, but not that the part is held. */
export const meshGaps = (gaps: readonly Gap[]): Gap[] => gaps.filter(({ missing }) => missing !== "hold");

function partGaps(displayModel: DisplayModel, problems: readonly string[]): Gap[] {
  if (!displayModel.bodyCount) return [{ id: "part", missing: "part", task: "Add a part", question: "Which part do you want to check?", detail: "Upload one, or build it from a few dimensions.", step: "model" }];
  return problems.length ? [{ id: "part", task: "Check the part", question: "Check the part.", detail: problems.join(" "), step: "model" }] : [];
}

function missingGaps(study: Study, missing: StudyGap, found: readonly StudyDiagnostic[]): Gap[] {
  if (!found.length) return [];
  const { terms, physics } = STUDY_TYPES[study.type];
  switch (missing) {
    case "material": return [{
      id: missing,
      missing,
      task: "Choose a material",
      question: !study.materialAssignments.length ? "What is it made of?" : found.length > 1 ? "What are the other bodies made of?" : found[0]!.message,
      detail: physics === "thermal" ? "This sets how well it carries heat." : "This sets how much it bends and how much it can take.",
      step: "material"
    }];
    case "support":
    case "load": {
      const { question, hint, task } = missing === "support" ? terms.askSupport : terms.askLoad;
      return [{ id: missing, missing, task, question, detail: hint, step: missing === "support" ? "supports" : "loads" }];
    }
    case "size": return [...new Set(found.map(({ entryId }) => entryId))].map((entryId) => {
      const entry = entryOf(study, entryId!);
      const task = `Give ${entry.name} a ${entry.kind === "load" ? "size" : "value"}`;
      return { id: `size:${entryId}`, missing, task, question: `${task}.`, detail: `Type it with its unit${entry.isForce ? ", such as 1.5 kN or 300 lbf" : ""}.`, step: entry.step, entry: { kind: entry.kind, id: entryId! } };
    });
  }
}

/** One for each support or load with a problem, and one for the rest of a section. */
function wrongGaps(study: Study, step: StepId, found: readonly StudyDiagnostic[]): Gap[] {
  const messages = new Map<string | undefined, string[]>();
  for (const { entryId, message } of found) messages.set(entryId, [...(messages.get(entryId) ?? []), message]);
  return [...messages].map(([entryId, texts]) => {
    const entry = entryId === undefined ? undefined : entryOf(study, entryId);
    const task = `Check ${entry?.name ?? sectionName(step, study)}`;
    return { id: `check:${entryId ?? step}`, task, question: `${task}.`, detail: texts.join(" "), step, ...(entry ? { entry: { kind: entry.kind, id: entryId! } } : {}) };
  });
}

/** What a study of an unknown type needs is no section of its own. */
const stepOf = ({ step }: StudyDiagnostic): StepId => (SETUP_ORDER.includes(step) ? step : "run");

function entryOf(study: Study, id: string): { kind: EntryKind; name: string; step: StepId; isForce?: boolean } {
  const load = study.loads.find((item) => item.id === id);
  return load
    ? { kind: "load", name: loadDisplayLabels(study.loads).get(id)!, step: "loads", isForce: load.type === "force" }
    : { kind: "support", name: supportDisplayLabels(study.constraints).get(id) ?? id, step: "supports" };
}

function sectionName(step: StepId, study: Study): string {
  const { terms } = STUDY_TYPES[study.type];
  switch (step) {
    case "supports": return `the ${terms.supports}`;
    case "loads": return `the ${terms.loads}`;
    case "run": return "the solver settings";
    default: return `the ${step}`;
  }
}
