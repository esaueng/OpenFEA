import { classifyResultProvenance, isBucklingResultSummary, isModalResultSummary, isStructuralResultSummary, isThermalResultSummary, RUN_HISTORY_LIMIT } from "@openfea/schema";
import type { DisplayModel, Project, ResultFieldType, ResultSummary, RunHistoryRecord, SolveRecord, StructuralResultSummary, Study } from "@openfea/schema";
import type { LocalResultBundle } from "./projectFile";
import { describeRunSetup, runSetupChanges } from "./runSetup";
import { LARGEST_FOLLOWED_STRAIN, carriedShare, givesWayAt, yieldsAnywhere } from "./resultAssessment";
import type { DocumentState } from "./state/projectDocument";
import { setupFingerprint } from "./state/runInputs";
import { formatResultNumber, resultValueForUnits, type UnitSystem } from "./unitDisplay";

export type RunFigure = RunHistoryRecord["figures"][number];

interface RunFigureDefinition {
  label: string;
  /** The result field whose unit conversion it shares. */
  field?: ResultFieldType;
  /** A temperature has no natural zero, so a share of it means nothing. */
  change?: "difference";
}

/** The figures a run record can hold, in the order the table shows them. */
const RUN_FIGURES = {
  stress: { label: "Highest stress", field: "stress" },
  displacement: { label: "Largest movement", field: "displacement" },
  safety_factor: { label: "Safety factor, yield" },
  resonance: { label: "Worst frequency" },
  frequency: { label: "Lowest natural frequency" },
  load_factor: { label: "Buckling load factor" },
  temperature: { label: "Highest temperature", field: "temperature", change: "difference" },
  heat_flux: { label: "Largest heat flux", field: "heat_flux" }
} satisfies Record<string, RunFigureDefinition>;

/** Kept to compare one mesh with another, and not a column of the table of runs. The rest is the part away from corners and support edges. */
const COMPARED_FIGURES = {
  coldest: { label: "Lowest temperature", field: "temperature", change: "difference" },
  plastic_strain: { label: "Permanent strain" },
  rest_plastic_strain: { label: "Permanent strain away from corners and support edges" },
  rest_safety_factor: { label: "Safety factor away from corners and support edges" },
  yield_load_factor: { label: "Load factor at yield" }
} satisfies Record<string, RunFigureDefinition>;

export type ComparedFigureId = keyof typeof COMPARED_FIGURES;

const ALL_FIGURES: Record<string, RunFigureDefinition> = { ...RUN_FIGURES, ...COMPARED_FIGURES };

export type RunFigureId = keyof typeof RUN_FIGURES;

const restFactorOf = ({ solveRecord }: StructuralResultSummary) => solveRecord?.stress?.regions?.rest?.safetyFactor;

export function runFigures(summary: ResultSummary): RunFigure[] {
  const figure = (id: RunFigureId | ComparedFigureId, value: number | undefined, units = ""): RunFigure[] =>
    value === undefined || !Number.isFinite(value) ? [] : [{ id, value, units }];
  if (isModalResultSummary(summary)) return figure("frequency", summary.modes[0]?.frequencyHz, "Hz");
  if (isBucklingResultSummary(summary)) return [...figure("load_factor", summary.modes[0]?.loadFactor), ...figure("yield_load_factor", summary.reference.yieldLoadFactor)];
  if (isThermalResultSummary(summary)) {
    return [
      ...figure("temperature", summary.maxTemperature, summary.temperatureUnits),
      ...figure("coldest", summary.minTemperature, summary.temperatureUnits),
      ...figure("heat_flux", summary.maxHeatFlux, summary.heatFluxUnits)
    ];
  }
  return [
    ...figure("stress", summary.maxStress, summary.maxStressUnits),
    ...figure("displacement", summary.maxDisplacement, summary.maxDisplacementUnits),
    ...figure("safety_factor", summary.safetyFactor > 0 && !yieldsAnywhere(summary) ? summary.safetyFactor : undefined),
    ...figure("rest_safety_factor", (summary.transient || summary.nonlinear) && !yieldsAnywhere(summary) ? restFactorOf(summary) : undefined),
    ...figure("resonance", summary.frequencyResponse?.peakFrequencyHz, "Hz"),
    ...figure("plastic_strain", summary.nonlinear?.plasticity?.maxPlasticStrain),
    ...figure("rest_plastic_strain", summary.solveRecord?.plasticStrain?.rest?.strain)
  ];
}

/** The record of a finished run, or null when its numbers did not come from a finite element solve. */
export function createRunRecord(
  { runId, project, study, displayModel, bundle }: { runId: string; project: Project; study: Study; displayModel: DisplayModel; bundle: LocalResultBundle }
): RunHistoryRecord | null {
  const { summary, caseName, cases = [summary] } = summaryOfRun(bundle);
  const figures = runFigures(summary);
  if (!figures.length || classifyResultProvenance(summary.provenance) !== "production_fea") return null;
  const mesh = recordedMesh(summary.solveRecord?.mesh ?? bundle.solverMeshSummary);
  const loadFractions = cases.flatMap((item) => (isStructuralResultSummary(item) && carriedShare(item) < 1 ? givesWayAt(item)?.at ?? item.nonlinear!.loadFraction : []));
  return {
    version: 1,
    runId,
    finishedAt: summary.solveRecord?.solvedAt ?? new Date().toISOString(),
    ...(caseName ? { caseName } : {}),
    ...(mesh ? { mesh } : {}),
    ...(loadFractions.length ? { loadFraction: Math.min(...loadFractions) } : {}),
    figures,
    ...(isModalResultSummary(summary) ? { frequenciesHz: summary.modes.map((mode) => mode.frequencyHz) } : {}),
    ...describeRunSetup({ project, study, displayModel }),
    setupFingerprint: setupFingerprint(project, study, displayModel)
  };
}

function recordedMesh(solved: (Pick<SolveRecord["mesh"], "nodes" | "elements"> & Partial<SolveRecord["mesh"]>) | undefined): RunHistoryRecord["mesh"] {
  if (!solved) return undefined;
  const { nodes, elements, elementType, flaggedElements } = solved;
  return { nodes, elements, ...(elementType ? { elementType } : {}), ...(flaggedElements !== undefined ? { flaggedElements } : {}) };
}

export const ENVELOPE_NAME = "Envelope";

/** A run of several load cases is recorded by its envelope: the worst value of any of them. */
function summaryOfRun(bundle: LocalResultBundle): { summary: ResultSummary; caseName?: string; cases?: ResultSummary[] } {
  const variants = bundle.variants ?? [];
  const envelope = variants.find((variant) => variant.kind === "envelope");
  if (envelope) return { summary: envelope.summary, caseName: envelope.name, cases: variants.flatMap(({ kind, summary }) => (kind === "envelope" ? [] : [summary])) };
  // A run over time has none, because its cases are kept one by one.
  const cases = (bundle.variantRefs ?? []).flatMap(({ summary }) => (summary && isStructuralResultSummary(summary) ? [summary] : []));
  if (cases.length > 1 && cases.length === bundle.variantRefs!.length) {
    const highest = (key: "maxStress" | "maxDisplacement") => Math.max(...cases.map((summary) => summary[key]));
    // Also with the lowest factor of the rest of the part, which is in its record.
    const base = cases.reduce((lowest, summary) => ((restFactorOf(summary) ?? Infinity) < (restFactorOf(lowest) ?? Infinity) ? summary : lowest));
    const summary = { ...base, maxStress: highest("maxStress"), maxDisplacement: highest("maxDisplacement"), safetyFactor: Math.min(...cases.map(({ safetyFactor }) => safetyFactor)) };
    return { summary, caseName: ENVELOPE_NAME };
  }
  const shown = (bundle.variantRefs?.length ?? variants.length) > 1
    ? [...variants, ...(bundle.variantRefs ?? [])].find((variant) => variant.id === bundle.activeVariantId)
    : undefined;
  return { summary: bundle.summary, ...(shown ? { caseName: shown.name } : {}) };
}

export function withRunRecord(project: Project, record: RunHistoryRecord): Project {
  return withRunHistory(project, [...(project.runHistory ?? []).filter((earlier) => earlier.runId !== record.runId), record]);
}

/** Keeps the newest records of each study. `records` run from oldest to newest. */
export function withRunHistory(project: Project, records: readonly RunHistoryRecord[]): Project {
  const kept = new Map<string, number>();
  const newestFirst = numbered(records).reverse().filter(({ studyId }) => {
    const count = (kept.get(studyId) ?? 0) + 1;
    kept.set(studyId, count);
    return count <= RUN_HISTORY_LIMIT;
  });
  return { ...project, runHistory: newestFirst.reverse() };
}

/**
 * Runs of an earlier version have no number, and get one by their order when they are read. `states` are
 * those of one project, oldest first: a run has one number in all of them, so that undo does not rename it.
 */
export function withRunNumbers(states: readonly Project[]): Project[] {
  const runs = new Map<string, RunHistoryRecord>();
  for (const record of states.flatMap(({ runHistory = [] }) => runHistory)) {
    if (runs.get(record.runId)?.number === undefined) runs.set(record.runId, record);
  }
  const numbers = new Map(numbered([...runs.values()]).map(({ runId, number }) => [runId, number]));
  return states.map((project) => (project.runHistory?.length ? { ...project, runHistory: project.runHistory.map((record) => ({ ...record, number: numbers.get(record.runId) })) } : project));
}

/** Nobody makes as many runs, and counting on from a number that cannot be told from the next would lose runs. */
const LARGEST_NUMBER = 1_000_000;

/** A number is never given twice in a study, also when a file does. */
function numbered(records: readonly RunHistoryRecord[]): RunHistoryRecord[] {
  const last = new Map<string, number>();
  return records.map((record) => {
    const next = (last.get(record.studyId) ?? 0) + 1;
    const number = Math.max(next, record.number !== undefined && record.number <= LARGEST_NUMBER ? record.number : next);
    last.set(record.studyId, number);
    return number === record.number ? record : { ...record, number };
  });
}

/** The name of a run everywhere: "Run 3", or "Run 3 of Steel" beside another study. */
export function runName(project: Pick<Project, "studies" | "runHistory">, { studyId, runId }: { studyId: string; runId: string }, openStudyId: string | null): string {
  const number = runRecordsOf(project, studyId).find((record) => record.runId === runId)?.number;
  const name = number === undefined ? "This run" : `Run ${number}`;
  return studyId === openStudyId ? name : `${name} of ${project.studies.find(({ id }) => id === studyId)?.name}`;
}

/** The key of the light copy of a run. A file can name any run, so what it lists has a copy only where one was made here of its results. */
export const copyKeyOf = ({ importedFromFile, runId, keptAs }: RunHistoryRecord): string | undefined => (importedFromFile ? keptAs : runId);

/** The light copies that belong to a project, with those of the runs that undo brings back with their study. */
export function copyKeysOf({ project, undo, redo }: Pick<DocumentState, "project" | "undo" | "redo">): string[] {
  const records = [project, ...[...undo, ...redo].map((entry) => entry.project)].flatMap((item) => item?.runHistory ?? []);
  return [...new Set(records.flatMap((record) => copyKeyOf(record) ?? []))];
}

export function runRecordsOf(project: Pick<Project, "runHistory">, studyId: string): RunHistoryRecord[] {
  return project.runHistory?.filter((record) => record.studyId === studyId) ?? [];
}

export interface RunHistoryColumn {
  id: string;
  label: string;
  units: string;
}

export interface RunHistoryRow {
  runId: string;
  finishedAt: string;
  nodes?: number;
  caseName?: string;
  loadFraction?: number;
  /** The part yielded under less than the whole load, so its figures are those of no state it can be in. */
  isUnreal?: boolean;
  /** It ended because the part let go. */
  gaveWay?: boolean;
  /** The figures came with a project file. */
  fromFile?: boolean;
  /** What the safety factor is held against, where that differs in the table. */
  strength?: string;
  /** One cell for each column; null where the run has no such figure. `wholePart` where a judged one is not known. */
  cells: Array<{ value: string; /** In mm, or in the one unit it has. */ stored: number; change: string | null; wholePart?: boolean } | null>;
  number?: number;
  /** What the setup did differently from the run it is compared with; null when there is none. */
  setupChanges: string[] | null;
}

export interface RunHistoryTable {
  columns: RunHistoryColumn[];
  /** Newest first, each compared with the run before it. */
  rows: RunHistoryRow[];
}

/** The figures of a run as its answer judges them. */
export interface JudgedFigures {
  figures: RunFigure[];
  /** What the safety factor is held against. */
  strength: string;
  /** From the run before it, by figure, where that one is judged too. Null where the comparison of the two gives none. */
  changes?: Record<string, string | null>;
}

/** What an answer can judge without a sharp corner or a held edge. */
export const JUDGED_FIGURES: readonly RunFigureId[] = ["stress", "safety_factor"];
const isJudgedFigure = (id: string) => JUDGED_FIGURES.includes(id as RunFigureId);

/** "allowable 100 MPa". A run of which only the figures are left has its factor against yield. */
export const strengthText = (basis?: { shortLabel: string }) => basis?.shortLabel.replace(/, von Mises$/, "") ?? "yield";

/** Against which strength, where that is one for all. */
export function factorLabel(strengths: readonly string[]): string {
  return ["Safety factor", ...(new Set(strengths).size === 1 ? [strengths[0]] : [])].join(", ");
}

/** The part yielded under less than the whole load, so its figures are those of no state it can be in. */
export const isUnreal = ({ loadFraction, figures }: Pick<RunHistoryRecord, "figures" | "loadFraction">) => loadFraction !== undefined && figures.some(({ id }) => id === "plastic_strain");

/** Whether a run without figures ended because the part let go, and not only the calculation. */
export const hasLetGo = ({ figures }: Pick<RunHistoryRecord, "figures">) => figures.some(({ id, value }) => id === "plastic_strain" && value > LARGEST_FOLLOWED_STRAIN);

/** What a run did differently, in words. Of many runs only the latest are listed. */
export function setupChangesText({ number = 1, setupChanges }: Pick<RunHistoryRow, "number" | "setupChanges">): string[] {
  if (!setupChanges) return [number > 1 ? "The run before it is no longer listed" : "First run"];
  return setupChanges.length ? setupChanges : ["Same setup as the run before"];
}

/** `judged` has the runs whose judged figures are known, by run id; none where the answers leave nothing out. */
export function runHistoryTable(project: Pick<Project, "runHistory" | "unitSystem">, studyId: string, judged?: ReadonlyMap<string, JudgedFigures>): RunHistoryTable {
  const records = runRecordsOf(project, studyId);
  const figuresOf = (record: RunHistoryRecord | undefined) => (record && judged?.get(record.runId)?.figures) ?? record?.figures ?? [];
  const isJudged = ({ id }: Pick<RunFigure, "id">) => isJudgedFigure(id) && records.some(({ runId }) => judged?.has(runId));
  const strengths = records.map(({ runId }) => judged?.get(runId)?.strength ?? "yield");
  const columns = Object.keys(RUN_FIGURES).flatMap((id): RunHistoryColumn[] => {
    const figure = figuresOf(records.at(-1)).find((candidate) => candidate.id === id);
    if (!figure) return [];
    return [{ id, label: isJudged(figure) ? `${id === "safety_factor" ? factorLabel(strengths) : definitionOf(id).label}, judged` : definitionOf(id).label, units: figureForUnits(figure, project.unitSystem).units }];
  });
  const rowOf = (record: RunHistoryRecord, earlier: RunHistoryRecord | undefined): RunHistoryRow => ({
    runId: record.runId,
    finishedAt: record.finishedAt,
    ...(record.mesh ? { nodes: record.mesh.nodes } : {}),
    ...(record.caseName ? { caseName: record.caseName } : {}),
    ...(record.loadFraction !== undefined ? { loadFraction: record.loadFraction } : {}),
    ...(isUnreal(record) ? { isUnreal: true, gaveWay: hasLetGo(record) } : {}),
    ...(record.importedFromFile ? { fromFile: true } : {}),
    ...(new Set(strengths).size > 1 ? { strength: strengths[records.indexOf(record)] } : {}),
    cells: columns.map(({ id }) => {
      const [before, after] = [earlier, record].map((item) => figuresOf(item).find((candidate) => candidate.id === id));
      if (!after || isUnreal(record)) return null;
      const { value } = figureForUnits(after, project.unitSystem);
      const compared = judged?.get(record.runId)?.changes;
      // A part that gave way has its figures at a share of the load, which is not the same question. Nor is a judged figure the one of the whole part.
      const isAlike = earlier && earlier.loadFraction === record.loadFraction && (!isJudgedFigure(id) || judged?.has(earlier.runId) === judged?.has(record.runId));
      return {
        value: formatResultNumber(value),
        stored: figureForUnits(after, "SI").value,
        change: compared ? compared[id] ?? null : before && isAlike ? figureChange(figureForUnits(before, project.unitSystem).value, value, definitionOf(id).change) : null,
        ...(judged && isJudgedFigure(id) && !judged.has(record.runId) && !record.figures.some((figure) => figure.id === "plastic_strain" && figure.value > 0) ? { wholePart: true } : {})
      };
    }),
    ...(record.number !== undefined ? { number: record.number } : {}),
    setupChanges: earlier ? runSetupChanges(earlier, record, project.unitSystem) : null
  });
  return { columns, rows: records.map((record, index) => rowOf(record, records[index - 1])).reverse() };
}

export function definitionOf(id: string): RunFigureDefinition {
  return ALL_FIGURES[id]!;
}

export function figureForUnits({ id, value, units }: RunFigure, unitSystem: UnitSystem): { value: number; units: string } {
  const { field } = definitionOf(id);
  return field ? resultValueForUnits({ type: field, units }, value, unitSystem) : { value, units };
}

/** Relative changes smaller than this are solver round-off, not an answer to what was changed. */
export const SAME_WITHIN = 0.0005;

/** A share is one of the value before, or of `base`. */
export function figureChange(before: number, after: number, kind: RunFigureDefinition["change"], base = before): string | null {
  if (Math.abs(after - before) <= SAME_WITHIN * Math.abs(base)) return "same";
  const sign = after > before ? "+" : "−";
  if (kind === "difference") return `${sign}${formatResultNumber(Math.abs(after - before))}°`;
  if (base === 0) return null;
  const percent = Math.abs((after - before) / base) * 100;
  return `${sign}${percent.toLocaleString(undefined, { maximumFractionDigits: percent < 10 ? 1 : 0 })}%`;
}

/** Other studies of the same analysis type whose latest run can stand beside this study's. */
export function comparableStudies(project: Pick<Project, "runHistory" | "studies">, study: Study): Study[] {
  return project.studies.filter((candidate) => candidate.id !== study.id && candidate.type === study.type && runRecordsOf(project, candidate.id).length > 0);
}
