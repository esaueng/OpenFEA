import type { Constraint, CustomMaterial, DisplayModel, Load, Project, Study, StudyGoal } from "@openfea/schema";
import { CONNECTION_DEFINITIONS, CONNECTION_TYPES, CONSTRAINT_DEFINITIONS, LOAD_DEFINITIONS, missingQuantity, STUDY_TYPES, type StudyDiagnostic, type StudyTerms } from "@openfea/study-core";
import { materialCatalog } from "@openfea/materials";
import { sampleOptionFor } from "../components/sampleOptions";
import type { SampleModelId } from "../lib/api";
import { isSampleProject } from "../modelPanelState";
import { studyDiagnostics, studyHasGeneratedMesh } from "../runReadiness";
import { loadDisplayLabels, supportDisplayLabels } from "../supportLabels";
import { capitalize } from "../textCase";
import { formatDisplayNumber, formatLength, storedLoadValue, type UnitSystem } from "../unitDisplay";
import { goalOf, type Answer, type AnswerKind } from "./answer";
import { resultsCameWithFile, type ResultSession, type ResultSessions } from "./resultSession";
import { stepLabel, visibleSteps, type StepId } from "./steps";

/**
 * `todo` is something still to add, `problem` something present but wrong.
 * `probable`, `missed` and `undecided` are answers to the goal, so they leave nothing to complete.
 * `current` is a result nothing is asked of. `none` carries no mark either: nothing is wrong and nothing is expected yet.
 */
export type OutlineStatus = "done" | "todo" | "problem" | "probable" | "missed" | "undecided" | "current" | "outdated" | "busy" | "none";
export type EntryKind = "support" | "load";

export type OutlineTarget =
  | { kind: "step"; step: StepId }
  | { kind: "study"; studyId: string }
  | { kind: EntryKind; entryId: string };

export interface OutlineRow {
  id: string;
  level: 1 | 2 | 3;
  label: string;
  /** The value of the item: a material's name, a load's magnitude, the mesh size. */
  detail?: string;
  status: OutlineStatus;
  /** What the status means here, in words. */
  note?: string;
  target: OutlineTarget;
}

export interface OutlineInput {
  project: Project;
  displayModel: DisplayModel;
  activeStudyId: string | null;
  bodyIds?: string[];
  /** Why the part cannot be meshed as it is. */
  geometryProblems?: readonly string[];
  unitSystem: UnitSystem;
  results: ResultSessions;
  running: { studyId: string } | null;
  meshing: { studyId: string } | null;
  runFailure: { studyId: string; message: string } | null;
  meshFailure: { studyId: string; message: string } | null;
  /** What each static study says of its goal. */
  answers: ReadonlyMap<string, Answer>;
}

type SectionRow = OutlineRow & { level: 2 };

/** The project as rows: its geometry, then each study. Only the open study shows what it holds. */
export function outlineRows(input: OutlineInput): OutlineRow[] {
  return [geometryRow(input), ...input.project.studies.flatMap((study) => {
    const sections = studySections(input, study);
    const row = studyRow(input, study, sections);
    return study.id === input.activeStudyId ? [row, ...sections.flatMap((section) => [section.row, ...section.entries])] : [row];
  })];
}

function geometryRow({ displayModel, bodyIds, geometryProblems = [], project }: OutlineInput): OutlineRow {
  const geometry = project.geometryFiles[0];
  const present = displayModel.bodyCount > 0;
  // The project gives a sample a file name, but it is not read from a file.
  const name = isSampleProject(project)
    ? `${sampleOptionFor(geometry?.metadata.sampleModel as SampleModelId).shortTitle} sample`
    : geometry?.filename ?? displayModel.name;
  const bodies = bodyIds && bodyIds.length > 1 ? `${bodyIds.length} bodies` : undefined;
  return {
    id: "geometry",
    level: 1,
    label: "Geometry",
    detail: present ? [name, bodies].filter(Boolean).join(" · ") : undefined,
    ...(present ? problemStatus(geometryProblems, "done") : { status: "todo", note: "Add a part to analyze." }),
    target: { kind: "step", step: "model" }
  };
}

function studyRow({ results, running, meshing, answers }: OutlineInput, study: Study, sections: Array<{ row: SectionRow }>): OutlineRow {
  const session = results[study.id];
  const open = sections.filter(({ row }) => row.status === "todo" || row.status === "problem").length;
  const [status, note] = ((): [OutlineStatus, string] => {
    if (running?.studyId === study.id) return ["busy", "Running"];
    if (meshing?.studyId === study.id) return ["busy", "Meshing"];
    if (open) return [sections.some(({ row }) => row.status === "problem") ? "problem" : "todo", `${open} to complete`];
    if (session?.outdatedBy) return ["outdated", "Results outdated"];
    const goal = goalState(answers.get(study.id));
    if (session && goal) return [goal.status, `Goal ${goal.note.toLowerCase()}${resultsCameWithFile(session) ? ", from file" : ""}`];
    if (session) return ["current", resultsCameWithFile(session) ? "Results from file" : "Results current"];
    return ["none", "Ready to run"];
  })();
  const { label } = STUDY_TYPES[study.type];
  const typed = study.name.toLowerCase().includes(label.toLowerCase()) ? undefined : label;
  return { id: `study:${study.id}`, level: 1, label: study.name, detail: typed, status, note, target: { kind: "study", studyId: study.id } };
}

function studySections(input: OutlineInput, study: Study): Array<{ row: SectionRow; entries: OutlineRow[] }> {
  const { terms } = STUDY_TYPES[study.type];
  const diagnostics = studyDiagnostics(study, input.project.customMaterials, { bodyIds: input.bodyIds, displayModel: input.displayModel });
  const messages = (step: StepId) => diagnostics.filter((item) => item.step === step).map((item) => item.message);
  const setup = (step: "supports" | "loads", kind: EntryKind, noun: string, entries: ReadonlyArray<Constraint | Load>) => {
    const rows = entryRows(kind, study, input.unitSystem, diagnostics);
    return { row: section(study, step, setupStatus(messages(step), entries.length), entries.length ? undefined : `Add a ${noun}`), entries: rows };
  };
  const builders: Record<StepId, () => { row: SectionRow; entries: OutlineRow[] } | null> = {
    model: () => null,
    material: () => ({ row: section(study, "material", setupStatus(messages("material"), study.materialAssignments.length), materialDetail(study, input.project.customMaterials)), entries: [] }),
    supports: () => setup("supports", "support", terms.support, study.constraints),
    loads: () => setup("loads", "load", terms.load, study.loads),
    connections: () => ({ row: section(study, "connections", problemStatus(messages("connections"), study.contacts.length ? "done" : "none"), connectionsDetail(study)), entries: [] }),
    mesh: () => ({ row: meshRow(input, study), entries: [] }),
    run: () => ({ row: section(study, "run", problemStatus([...messages("run"), ...messages("model")], "none"), solverDetail(study)), entries: [] }),
    goal: () => ({ row: goalRow(input, study), entries: [] }),
    results: () => ({ row: resultsRow(input, study), entries: [] })
  };
  return visibleSteps(study, input.bodyIds?.length ?? 1).flatMap((step) => builders[step]() ?? []);
}

type RowState = Pick<OutlineRow, "status" | "note">;

function section(study: Study, step: StepId, state: RowState, detail?: string): SectionRow {
  return { id: `step:${step}`, level: 2, label: stepLabel(step, study), detail, ...state, target: { kind: "step", step } };
}

function problemStatus(messages: readonly string[], otherwise: OutlineStatus): RowState {
  return messages.length ? { status: "problem", note: messages.join(" ") } : { status: otherwise };
}

function setupStatus(messages: readonly string[], count: number): RowState {
  if (!messages.length) return { status: count ? "done" : "none" };
  return { status: count ? "problem" : "todo", note: messages.join(" ") };
}

function materialDetail(study: Study, customMaterials: readonly CustomMaterial[] = []): string | undefined {
  const catalog = materialCatalog(customMaterials);
  const names = new Set(study.materialAssignments.map(({ materialId }) => catalog.find((material) => material.id === materialId)?.name ?? materialId));
  return names.size > 1 ? `${names.size} materials` : [...names][0] ?? "Choose a material";
}

function connectionsDetail({ contacts }: Study): string {
  const counts = CONNECTION_TYPES.map((type) => ({ noun: CONNECTION_DEFINITIONS[type].noun, count: contacts.filter((contact) => contact.type === type).length })).filter(({ count }) => count);
  return counts.map(({ noun, count }) => `${count} ${noun}${count === 1 ? "" : "s"}`).join(", ") || "Bodies joined";
}

function meshRow({ meshing, meshFailure }: OutlineInput, study: Study): SectionRow {
  if (meshing?.studyId === study.id) return section(study, "mesh", { status: "busy", note: "Meshing" }, "Building…");
  const preset = study.meshSettings.preset;
  const name = capitalize(preset);
  if (meshFailure?.studyId === study.id) return section(study, "mesh", { status: "problem", note: meshFailure.message }, name);
  if (!studyHasGeneratedMesh(study)) return section(study, "mesh", { status: "none", note: "Built when you run." }, name);
  const nodes = study.meshSettings.summary?.nodes;
  return section(study, "mesh", { status: "done" }, nodes ? `${name} · ${nodes.toLocaleString()} nodes` : name);
}

function solverDetail(study: Study): string | undefined {
  switch (study.type) {
    case "modal_analysis":
    case "linear_buckling":
      return `${study.solverSettings.modeCount} mode${study.solverSettings.modeCount === 1 ? "" : "s"}`;
    case "harmonic_response":
      return `${formatDisplayNumber(study.solverSettings.minimumFrequency)}–${formatDisplayNumber(study.solverSettings.maximumFrequency)} Hz`;
    case "dynamic_structural":
      return `${formatDisplayNumber(study.solverSettings.endTime)} s`;
    case "static_stress":
    case "steady_state_thermal":
    case "unsupported":
      return undefined;
  }
}

function resultsRow({ results, running, runFailure, answers }: OutlineInput, study: Study): SectionRow {
  const session: ResultSession | undefined = results[study.id];
  if (running?.studyId === study.id) return section(study, "results", { status: "busy", note: "Running" }, "Solving…");
  if (runFailure?.studyId === study.id) return section(study, "results", { status: "problem", note: runFailure.message }, "Run failed");
  if (!session) return section(study, "results", { status: "none" }, "None yet");
  if (session.outdatedBy) return section(study, "results", { status: "outdated", note: `Outdated: ${session.outdatedBy}` }, "Outdated");
  if (session.readError !== undefined) return section(study, "results", { status: "problem", note: session.readError }, "Not opened");
  const answer = answers.get(study.id);
  const goal = goalState(answer);
  const isFromFile = resultsCameWithFile(session);
  if (answer && goal) return section(study, "results", { status: goal.status, note: answer.sentence }, `${answer.word}${isFromFile ? ", from file" : ""}`);
  return section(study, "results", { status: "current" }, isFromFile ? "From file" : "Current");
}

const GOAL_STATES: Partial<Record<AnswerKind, { status: OutlineStatus; note: string }>> = {
  yes: { status: "done", note: "Met" },
  probably: { status: "probable", note: "Probably met" },
  undecided: { status: "undecided", note: "Undecided" },
  no: { status: "missed", note: "Missed" }
};

const goalState = (answer: Answer | undefined) => answer && GOAL_STATES[answer.kind];

function goalRow({ answers, unitSystem }: OutlineInput, study: Study): SectionRow {
  const asked = goalText(goalOf(study), unitSystem, true);
  return section(study, "goal", goalState(answers.get(study.id)) ?? { status: "none", note: asked ? "Open" : "The results give figures only." }, asked ?? "Nothing asked");
}

/** What is asked, as a value; null when nothing is. `short` fits both in a row of the outline. */
export function goalText({ safetyFactor, maxDisplacementMm }: StudyGoal, unitSystem: UnitSystem, short = false): string | null {
  const factor = safetyFactor === undefined ? null : formatDisplayNumber(safetyFactor);
  const movement = maxDisplacementMm === undefined ? null : formatLength(maxDisplacementMm, "mm", unitSystem);
  if (factor && movement) return short ? `Factor ${factor}, ${movement}` : `Safety factor ${factor}, movement ${movement}`;
  return factor ? `Safety factor ${factor}` : movement && `Movement ${movement}`;
}

function entryRows(kind: EntryKind, study: Study, unitSystem: UnitSystem, diagnostics: readonly StudyDiagnostic[]): OutlineRow[] {
  const context = { unitSystem, formatNumber: formatDisplayNumber };
  const row = (entry: Constraint | Load, name: string, value: string): OutlineRow => {
    const problems = diagnostics.filter((item) => item.entryId === entry.id);
    const missing = problems.length > 0 && problems.every((item) => item.missing) ? missingQuantity(entry) : undefined;
    return {
      id: `${kind}:${entry.id}`,
      level: 3,
      label: name,
      detail: missing ? `Type the ${missing.label.toLowerCase()}` : value,
      ...problemStatus(problems.map((item) => item.message), "none"),
      ...(missing ? { status: "todo" } : {}),
      target: { kind, entryId: entry.id }
    };
  };
  if (kind === "support") {
    const labels = supportDisplayLabels(study.constraints);
    return study.constraints.map((support) => row(support, labels.get(support.id) ?? support.id, CONSTRAINT_DEFINITIONS[support.type].describe(support, context)));
  }
  const labels = loadDisplayLabels(study.loads);
  return study.loads.map((load) => row(load, labels.get(load.id) ?? load.id, LOAD_DEFINITIONS[load.type].describe(inStoredUnit(load), context)));
}

/** Its magnitude in the unit new loads have, which its description takes for granted; older files hold several. */
function inStoredUnit(load: Load): Load {
  const { value, units } = load.parameters;
  return typeof value === "number" ? { ...load, parameters: { ...load.parameters, value: storedLoadValue(value, units) } } : load;
}

const SETUP_ORDER: readonly StepId[] = ["model", "material", "supports", "loads", "connections", "mesh", "run"];

/** The first thing the study still lacks, in the order it is set up. */
export function firstMissing(rows: readonly OutlineRow[], study: Study): { step: StepId; phrase: string; problem?: string; others: number } | null {
  const unmet = SETUP_ORDER.filter((step) => ["todo", "problem"].includes(sectionRow(rows, step)?.status ?? "none"));
  const [step] = unmet;
  if (!step) return null;
  const { status, note } = sectionRow(rows, step)!;
  return { step, phrase: missingPhrase(step, status, STUDY_TYPES[study.type].terms), ...(status === "problem" && note ? { problem: note } : {}), others: unmet.length - 1 };
}

export interface NextSection {
  step: StepId;
  label: string;
}

/** The section after the open one, which the inspector's footer offers. Results come once there are some. */
export function nextSection(rows: readonly OutlineRow[], study: Study, activeStep: StepId): NextSection | null {
  const steps = STUDY_TYPES[study.type].steps;
  const step = steps.slice(steps.indexOf(activeStep) + 1).find((candidate) => sectionRow(rows, candidate));
  const row = step && sectionRow(rows, step);
  if (!row || (step === "results" && ["none", "busy"].includes(row.status))) return null;
  return { step, label: row.label.toLowerCase() };
}

function sectionRow(rows: readonly OutlineRow[], step: StepId): OutlineRow | undefined {
  return rows.find(({ target }) => target.kind === "step" && target.step === step);
}

function missingPhrase(step: StepId, status: OutlineStatus, terms: StudyTerms): string {
  const adding = status === "todo";
  switch (step) {
    case "model": return adding ? "add a part" : "check the part";
    case "material": return adding ? "choose a material" : "check the material";
    case "supports": return adding ? `add a ${terms.support}` : `check the ${terms.supports}`;
    case "loads": return adding ? `add a ${terms.load}` : `check the ${terms.loads}`;
    case "connections": return "check the connections";
    case "mesh": return "check the mesh";
    default: return "check the solver settings";
  }
}
