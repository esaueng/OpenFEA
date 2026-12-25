import type { DisplayModel, Study } from "@openfea/schema";
import { loadColumns, missingQuantity, STUDY_TYPES, type QuantityInput, type StudyDiagnostic, type StudyGap } from "@openfea/study-core";
import { studyDiagnostics } from "../runReadiness";
import { COARSE_POINTER_QUERY, inPointerWords, matchesMedia } from "../hooks/useMediaQuery";
import type { MovementNote } from "../setupFindings";
import type { SupportConflict } from "../supportConflicts";
import { lowerFirst } from "../textCase";
import { entryName, entryOf, STEP_OF, type EntryRef } from "./entryCommands";
import type { StepId } from "./steps";

/** Something the study needs before it can run. */
export interface Gap {
  id: string;
  /** Absent for something that is there but wrong. */
  missing?: StudyGap | "hold" | "part";
  /** What to do, for lists: "Choose a material". */
  task: string;
  /** The same beside the name of the support or load it is about. */
  taskOfEntry?: string;
  /** The same as the app asks for it. */
  question: string;
  detail: string;
  /** Where it is closed. */
  step: StepId;
  entry?: EntryRef;
  /** The load case it is about, which the table of loads and cases shows. */
  caseId?: string;
}

interface GapInput {
  study: Study;
  displayModel: DisplayModel;
  diagnostics: ReturnType<typeof studyDiagnostics>;
  /** Why the part cannot be meshed as it is. */
  geometryProblems?: readonly string[];
  /** How the part can still move, once that is known. */
  movement?: MovementNote | null;
  /** Two supports that contradict each other. */
  conflict?: SupportConflict | null;
}

/** What a support or load lacks when it has no number of this kind yet. */
export const numberTask = ({ label }: Pick<QuantityInput, "label">) => `Type the ${lowerFirst(label)}`;
export const OPPOSING_FACE_TASK = "Choose the face it pulls against";

const ASKED_IN_ORDER: readonly StudyGap[] = ["material", "support", "load", "case_loads", "size", "face"];
const SETUP_ORDER: readonly StepId[] = ["material", "supports", "loads", "connections", "mesh", "run"];

/** All that keeps the study from running, in the order the app asks for it. */
export function gapsOf({ study, displayModel, diagnostics, geometryProblems = [], movement, conflict }: GapInput): Gap[] {
  // A support that lacks its number comes before the question what loads the part.
  const missing = ASKED_IN_ORDER.flatMap((kind) => missingGaps(study, kind, diagnostics.filter((item) => item.missing === kind)))
    .sort((left, right) => SETUP_ORDER.indexOf(left.step) - SETUP_ORDER.indexOf(right.step));
  // An empty load case is no second gap while there is no load at all.
  const isEmpty = (step: StepId) => missing.some((gap) => gap.step === step && !gap.entry && !gap.caseId);
  const gaps = [
    ...partGaps(displayModel, geometryProblems),
    ...missing,
    ...SETUP_ORDER.flatMap((step) => wrongGaps(study, step, diagnostics.filter((item) => !item.missing && stepOf(item) === step && (item.entryId !== undefined || !isEmpty(step)))))
  ];
  if (conflict) gaps.push(conflictGap(study, conflict));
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

const CONFLICT = "conflict";

/** A mesh needs all of the setup, but not that the part is held, nor that its supports agree. */
export const meshGaps = (gaps: readonly Gap[]): Gap[] => gaps.filter(({ id, missing }) => missing !== "hold" && id !== CONFLICT);

function conflictGap(study: Study, { supportIds, component }: SupportConflict): Gap {
  const [one, other] = supportIds.map((id) => entryName(study, { kind: "support", id }));
  const task = `Check ${one} and ${other}`;
  return {
    id: CONFLICT,
    task,
    question: `${task}.`,
    detail: `They move the same place along ${component.toUpperCase()} by different distances. Give them the same distance, or put them on faces that do not touch.`,
    step: "supports",
    entry: { kind: "support", id: supportIds[1] }
  };
}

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
      return [{ id: missing, missing, task, question: inPointerWords(question), detail: hint, step: missing === "support" ? "supports" : "loads" }];
    }
    case "case_loads": return found.map(({ caseId }) => {
      const { name } = loadColumns(study).find(({ id }) => id === caseId)!;
      return { id: `case:${caseId}`, missing, task: `Give ${name} a load or switch it off`, question: `${name} has no loads.`, detail: "Give it a factor in the table or switch it off.", step: "loads", caseId };
    });
    case "size": return [...new Set(found.map(({ entryId }) => entryId!))].map((id) => {
      const { ref, name, step } = entryPlace(study, id);
      const quantity = missingQuantity(entryOf(study, ref)!)!;
      const task = `${numberTask(quantity)} of ${name}`;
      return { id: `size:${id}`, missing, task, taskOfEntry: numberTask(quantity), question: `${task}.`, detail: `With its unit, such as ${quantity.example.SI} or ${quantity.example.US}.`, step, entry: ref };
    });
    case "face": return found.map(({ entryId }) => {
      const { ref, name, step } = entryPlace(study, entryId!);
      const task = `Choose the face ${name} pulls against`;
      return { id: `face:${entryId}`, missing, task, taskOfEntry: OPPOSING_FACE_TASK, question: `${task}.`, detail: matchesMedia(COARSE_POINTER_QUERY) ? "Choose it in the form." : `Ctrl/Cmd-click that face while ${name} is open, or choose it in the form.`, step, entry: ref };
    });
  }
}

/** One for each support or load with a problem, and one for the rest of a section. */
function wrongGaps(study: Study, step: StepId, found: readonly StudyDiagnostic[]): Gap[] {
  const messages = new Map<string | undefined, string[]>();
  for (const { entryId, message } of found) messages.set(entryId, [...(messages.get(entryId) ?? []), message]);
  return [...messages].map(([entryId, texts]) => {
    const entry = entryId === undefined ? undefined : entryPlace(study, entryId);
    const task = `Check ${entry?.name ?? sectionName(step, study)}`;
    return { id: `check:${entryId ?? step}`, task, question: `${task}.`, detail: texts.join(" "), step, ...(entry ? { entry: entry.ref } : {}) };
  });
}

/** What a study of an unknown type needs is no section of its own. */
const stepOf = ({ step }: StudyDiagnostic): StepId => (SETUP_ORDER.includes(step) ? step : "run");

function entryPlace(study: Study, id: string): { ref: EntryRef; name: string; step: StepId } {
  const ref: EntryRef = { kind: study.loads.some((load) => load.id === id) ? "load" : "support", id };
  return { ref, name: entryName(study, ref), step: STEP_OF[ref.kind] };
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
