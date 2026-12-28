import type { Constraint, CustomMaterial, DisplayModel, Load, Project, Study } from "@openfea/schema";
import { CONNECTION_DEFINITIONS, CONNECTION_TYPES, CONSTRAINT_DEFINITIONS, LOAD_DEFINITIONS, loadColumns, loadsInNoColumn, STUDY_TYPES } from "@openfea/study-core";
import { materialCatalog } from "@openfea/materials";
import { sampleOptionFor } from "../components/sampleOptions";
import type { SampleModelId } from "../lib/api";
import { isSampleProject } from "../modelPanelState";
import { studyDiagnostics, studyHasGeneratedMesh } from "../runReadiness";
import type { MovementNote } from "../setupFindings";
import type { SupportConflict } from "../supportConflicts";
import { supportInGlobalAxes } from "../supportDescriptions";
import { loadDisplayLabels, supportDisplayLabels } from "../supportLabels";
import { capitalize } from "../textCase";
import { formatDisplayNumber, storedLoadValue, type UnitSystem } from "../unitDisplay";
import type { AnswerKind } from "./answer";
import type { AnalysisAnswer } from "./analysisAnswers";
import { isAnalysisAnswer, type StudyAnswer } from "./answerRule";
import { gapsOf, type Gap } from "./gaps";
import { goalOf, goalText } from "./goals";
import { loadTableRules } from "./loadTable";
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
  | { kind: "load_cases" }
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
  /** How the part can still move in each study, where that was looked at. */
  movements?: ReadonlyMap<string, MovementNote | null>;
  /** Two supports of a study that contradict each other. */
  conflicts?: ReadonlyMap<string, SupportConflict | null>;
  unitSystem: UnitSystem;
  results: ResultSessions;
  running: { studyId: string } | null;
  meshing: { studyId: string } | null;
  runFailure: { studyId: string; message: string } | null;
  meshFailure: { studyId: string; message: string } | null;
  /** What each study says of its goal. */
  answers: ReadonlyMap<string, StudyAnswer>;
  /** Two results stand in the place of the one of the open study. */
  isComparing?: boolean;
}

type SectionRow = OutlineRow & { level: 2 };
interface Section { row: SectionRow; entries: OutlineRow[] }

/** The project as rows: its geometry, then each study. Only the open study shows what it holds. */
export function outlineRows(input: OutlineInput): OutlineRow[] {
  return [geometryRow(input), ...input.project.studies.flatMap((study) => {
    const isOpen = study.id === input.activeStudyId;
    const diagnostics = studyDiagnostics(study, input.project.customMaterials, { bodyIds: input.bodyIds, displayModel: input.displayModel });
    const gaps = gapsOf({ study, displayModel: input.displayModel, diagnostics, geometryProblems: input.geometryProblems, movement: input.movements?.get(study.id), conflict: input.conflicts?.get(study.id) });
    const row = studyRow(input, study, gaps);
    return isOpen ? [row, ...studySections(input, study, gaps).flatMap((section) => [section.row, ...section.entries])] : [row];
  })];
}

/** In the order in which a study is read: what it is, what acts on it, what is asked, how it is solved. */
const SETTINGS_ORDER: readonly StepId[] = ["model", "material", "supports", "loads", "connections", "goal", "mesh", "run", "results"];
/** These have nothing to set in a usual study, so they show only when something is wrong there. */
const ONLY_WITH_PROBLEM: readonly StepId[] = ["model", "run", "results"];

/** The few rows that say how the open study is set up. A single support or load stands in the row of its section, and opens from there. Several studies come first, to choose from. */
export function settingsRows(rows: readonly OutlineRow[]): OutlineRow[] {
  const studies = rows.filter(({ target }) => target.kind === "study");
  const steps = SETTINGS_ORDER.flatMap((step) => {
    const row = rows.find(({ target }) => target.kind === "step" && target.step === step);
    if (!row || (ONLY_WITH_PROBLEM.includes(step) && row.status !== "todo" && row.status !== "problem")) return [];
    const kind = ({ supports: "support", loads: "load" } as Partial<Record<StepId, EntryKind>>)[step];
    return [kind && row.detail === undefined ? withEntries(row, rows.filter(({ target }) => target.kind === kind)) : row];
  });
  return [...(studies.length > 1 ? studies : []), ...steps];
}

function withEntries(row: OutlineRow, entries: readonly OutlineRow[]): OutlineRow {
  const [only, ...others] = entries;
  if (!only) return row;
  if (others.length) return { ...row, detail: String(entries.length) };
  return { ...row, detail: only.detail, note: row.note ?? only.note, target: only.target };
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
    label: "Part",
    detail: present ? [name, bodies].filter(Boolean).join(" · ") : undefined,
    ...(present ? problemStatus(geometryProblems, "done") : { status: "todo", note: "Add a part." }),
    target: { kind: "step", step: "model" }
  };
}

function studyRow({ activeStudyId, movements, results, running, meshing, answers }: OutlineInput, study: Study, gaps: readonly Gap[]): OutlineRow {
  const session = results[study.id];
  const [status, note] = ((): [OutlineStatus, string] => {
    if (running?.studyId === study.id) return ["busy", "Running"];
    if (meshing?.studyId === study.id) return ["busy", "Meshing"];
    if (gaps.length) return [statusOf(gaps), `${gaps.length} missing`];
    if (session?.outdatedBy) return ["outdated", "Results outdated"];
    if (session?.readError !== undefined) return ["problem", "Results not opened"];
    const answer = answers.get(study.id);
    const said = goalState(answer);
    if (session && answer && said) return [said.status, `${goalDecides(answer) ? `Goal ${said.note.toLowerCase()}` : `Answer: ${answer.word.toLowerCase()}`}`];
    if (session) return ["current", resultsCameWithFile(session) ? "Results from file" : "Results current"];
    return ["none", study.id === activeStudyId || movements?.has(study.id) ? "Ready to run" : "Not run yet"];
  })();
  const { label } = STUDY_TYPES[study.type];
  const typed = study.name.toLowerCase().includes(label.toLowerCase()) ? undefined : label;
  return { id: `study:${study.id}`, level: 1, label: study.name, detail: typed, status, note, target: { kind: "study", studyId: study.id } };
}

function studySections(input: OutlineInput, study: Study, gaps: readonly Gap[]): Section[] {
  const { project } = input;
  const movement = input.movements?.get(study.id);
  const row = (step: StepId, otherwise: OutlineStatus, detail?: string): SectionRow => {
    const [first, ...others] = gaps.filter((gap) => gap.step === step);
    if (first) {
      const state = stateOf([first, ...others]);
      // What is still to do there comes before what is there.
      return section(study, step, state, first.missing === "hold" ? movement?.short : first.missing ? first.task : detail);
    }
    return movement?.step === step ? section(study, step, { status: "none", note: `${movement.title} ${movement.detail}` }, movement.short) : section(study, step, { status: otherwise }, detail);
  };
  const builders: Record<StepId, () => Section | null> = {
    model: () => null,
    material: () => ({ row: row("material", "done", materialDetail(study, project.customMaterials)), entries: [] }),
    supports: () => ({ row: row("supports", study.constraints.length ? "done" : "none"), entries: entryRows("support", study, input, gaps) }),
    loads: () => ({ row: row("loads", study.loads.length ? "done" : "none"), entries: [...entryRows("load", study, input, gaps), ...loadCasesRow(study)] }),
    connections: () => ({ row: row("connections", study.contacts.length ? "done" : "none", connectionsDetail(study)), entries: [] }),
    mesh: () => ({ row: meshRow(input, study), entries: [] }),
    run: () => ({ row: row("run", "none", solverDetail(study)), entries: [] }),
    goal: () => ({ row: goalRow(input, study), entries: [] }),
    results: () => ({ row: resultsRow(input, study), entries: [] })
  };
  return visibleSteps(study, input.bodyIds?.length ?? 1).flatMap((step) => builders[step]() ?? []);
}

/** Only what was not given yet is still to do; the rest is wrong. */
const statusOf = (gaps: readonly Gap[]): OutlineStatus => (gaps.every(({ missing }) => missing) ? "todo" : "problem");

type RowState = Pick<OutlineRow, "status" | "note">;

/** The row itself says what the first is, and the note names the others. */
const stateOf = (gaps: readonly Gap[]): RowState => ({ status: statusOf(gaps), note: gaps.map(({ missing, question, detail }, index) => (index && missing ? `${question} ${detail}` : detail)).join(" ") });

function section(study: Study, step: StepId, state: RowState, detail?: string): SectionRow {
  return { id: `step:${step}`, level: 2, label: stepLabel(step, study), detail, ...state, target: { kind: "step", step } };
}

function problemStatus(messages: readonly string[], otherwise: OutlineStatus): RowState {
  return messages.length ? { status: "problem", note: messages.join(" ") } : { status: otherwise };
}

function materialDetail(study: Study, customMaterials: readonly CustomMaterial[] = []): string | undefined {
  const catalog = materialCatalog(customMaterials);
  const names = new Set(study.materialAssignments.map(({ materialId }) => catalog.find((material) => material.id === materialId)?.name ?? materialId));
  return names.size > 1 ? `${names.size} materials` : [...names][0];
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
      return `${study.solverSettings.modeCount} shape${study.solverSettings.modeCount === 1 ? "" : "s"}`;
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

function resultsRow({ results, running, runFailure, answers, isComparing }: OutlineInput, study: Study): SectionRow {
  if (isComparing) return section(study, "results", { status: "current" }, "Comparing");
  const session: ResultSession | undefined = results[study.id];
  if (running?.studyId === study.id) return section(study, "results", { status: "busy", note: "Running" }, "Solving…");
  if (runFailure?.studyId === study.id) return section(study, "results", { status: "problem", note: runFailure.message }, "Run failed");
  if (!session) return section(study, "results", { status: "none" }, "None yet");
  if (session.outdatedBy) return section(study, "results", { status: "outdated", note: `Outdated: ${session.outdatedBy}` }, "Outdated");
  if (session.readError !== undefined) return section(study, "results", { status: "problem", note: session.readError }, "Not opened");
  const answer = answers.get(study.id);
  const goal = goalState(answer);
  const isFromFile = resultsCameWithFile(session);
  if (answer && goal) return section(study, "results", { status: goal.status, note: answer.sentence }, answer.word);
  return section(study, "results", { status: "current" }, isFromFile ? "From file" : "Current");
}

const GOAL_STATES: Partial<Record<AnswerKind, { status: OutlineStatus; note: string }>> = {
  yes: { status: "done", note: "Met" },
  probably: { status: "probable", note: "Probably met" },
  undecided: { status: "undecided", note: "Undecided" },
  no: { status: "missed", note: "Missed" }
};

const goalState = (answer: StudyAnswer | undefined) => answer && GOAL_STATES[answer.kind];

/** A part that yields, buckles or gives way has its word whatever is asked. */
const goalDecides = (answer: StudyAnswer) => !isAnalysisAnswer(answer) || answer.goals.some(({ decides }) => decides);

function goalRow({ answers, unitSystem }: OutlineInput, study: Study): SectionRow {
  const asked = goalText(goalOf(study), unitSystem, true);
  const answer = answers.get(study.id);
  const state = !answer || goalDecides(answer) ? goalState(answer) : asked && isAnalysisAnswer(answer) ? stateOfGoals(answer) : undefined;
  return section(study, "goal", state ?? { status: "none", note: asked ? "Open" : "The results give figures only." }, asked ?? "Nothing asked");
}

function stateOfGoals({ kind, goals }: AnalysisAnswer) {
  if (!GOAL_STATES[kind]) return undefined;
  return GOAL_STATES[goals.some(({ state }) => state === "missed") ? "no" : goals.some(({ state }) => state === "open") ? "undecided" : "yes"];
}

function entryRows(kind: EntryKind, study: Study, { unitSystem, displayModel }: OutlineInput, gaps: readonly Gap[]): OutlineRow[] {
  const context = { unitSystem, formatNumber: formatDisplayNumber };
  const unused = new Set(kind === "load" ? loadsInNoColumn(study).map(({ id }) => id) : []);
  const row = (entry: Constraint | Load, name: string, value: string): OutlineRow => {
    const found = gaps.filter((gap) => gap.entry?.id === entry.id);
    const state: RowState = found.length ? stateOf(found) : { status: "none", ...(unused.has(entry.id) ? { note: "In no load case, so no run solves it." } : {}) };
    return { id: `${kind}:${entry.id}`, level: 3, label: name, detail: found[0]?.taskOfEntry ?? value, ...state, target: { kind, entryId: entry.id } };
  };
  if (kind === "support") {
    const labels = supportDisplayLabels(study.constraints);
    return study.constraints.map((support) => row(support, labels.get(support.id) ?? support.id, CONSTRAINT_DEFINITIONS[support.type].describe(supportInGlobalAxes(support, displayModel), context)));
  }
  const labels = loadDisplayLabels(study.loads);
  return study.loads.map((load) => row(load, labels.get(load.id) ?? load.id, LOAD_DEFINITIONS[load.type].describe(inStoredUnit(load), context)));
}

/** They matter once there are several. */
function loadCasesRow(study: Study): OutlineRow[] {
  const count = loadTableRules(study).hasColumns ? loadColumns(study).length : 0;
  return count > 1 ? [{ id: "load_cases", level: 3, label: "Load cases", detail: String(count), status: "none", target: { kind: "load_cases" } }] : [];
}

/** Its magnitude in the unit new loads have, which its description takes for granted; older files hold several. */
export function inStoredUnit(load: Load): Load {
  const { value, units } = load.parameters;
  return typeof value === "number" ? { ...load, parameters: { ...load.parameters, value: storedLoadValue(value, units) } } : load;
}
