import { classifyResultProvenance, isBucklingResultSummary, isModalResultSummary, isThermalResultSummary, RUN_HISTORY_LIMIT } from "@openfea/schema";
import type { DisplayModel, Project, ResultFieldType, ResultSummary, RunHistoryRecord, Study } from "@openfea/schema";
import type { LocalResultBundle } from "./projectFile";
import { describeRunSetup, runSetupChanges } from "./runSetup";
import type { DocumentState } from "./state/projectDocument";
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
  stress: { label: "Peak stress", field: "stress" },
  displacement: { label: "Peak displacement", field: "displacement" },
  safety_factor: { label: "Safety factor, yield" },
  resonance: { label: "Worst frequency" },
  frequency: { label: "First frequency" },
  load_factor: { label: "Buckling load factor" },
  temperature: { label: "Max temperature", field: "temperature", change: "difference" },
  heat_flux: { label: "Max heat flux", field: "heat_flux" }
} satisfies Record<string, RunFigureDefinition>;

export type RunFigureId = keyof typeof RUN_FIGURES;

export function runFigures(summary: ResultSummary): RunFigure[] {
  const figure = (id: RunFigureId, value: number | undefined, units = ""): RunFigure[] =>
    value === undefined || !Number.isFinite(value) ? [] : [{ id, value, units }];
  if (isModalResultSummary(summary)) return figure("frequency", summary.modes[0]?.frequencyHz, "Hz");
  if (isBucklingResultSummary(summary)) return figure("load_factor", summary.modes[0]?.loadFactor);
  if (isThermalResultSummary(summary)) {
    return [...figure("temperature", summary.maxTemperature, summary.temperatureUnits), ...figure("heat_flux", summary.maxHeatFlux, summary.heatFluxUnits)];
  }
  return [
    ...figure("stress", summary.maxStress, summary.maxStressUnits),
    ...figure("displacement", summary.maxDisplacement, summary.maxDisplacementUnits),
    ...figure("safety_factor", summary.safetyFactor > 0 ? summary.safetyFactor : undefined),
    ...figure("resonance", summary.frequencyResponse?.peakFrequencyHz, "Hz")
  ];
}

/** The record of a finished run, or null when its numbers did not come from a finite element solve. */
export function createRunRecord(
  { runId, project, study, displayModel, bundle }: { runId: string; project: Project; study: Study; displayModel: DisplayModel; bundle: LocalResultBundle }
): RunHistoryRecord | null {
  const { summary, caseName } = summaryOfRun(bundle);
  const figures = runFigures(summary);
  if (!figures.length || classifyResultProvenance(summary.provenance) !== "production_fea") return null;
  const mesh = summary.solveRecord?.mesh ?? bundle.solverMeshSummary;
  const loadFraction = "nonlinear" in summary ? summary.nonlinear?.loadFraction : undefined;
  return {
    version: 1,
    runId,
    finishedAt: summary.solveRecord?.solvedAt ?? new Date().toISOString(),
    ...(caseName ? { caseName } : {}),
    ...(mesh ? { mesh: { nodes: mesh.nodes, elements: mesh.elements } } : {}),
    ...(loadFraction !== undefined && loadFraction < 1 ? { loadFraction } : {}),
    figures,
    ...describeRunSetup({ project, study, displayModel })
  };
}

/** A run of several load cases is recorded by its envelope: the worst value of any of them. */
function summaryOfRun(bundle: LocalResultBundle): { summary: ResultSummary; caseName?: string } {
  const variants = bundle.variants ?? [];
  const envelope = variants.find((variant) => variant.kind === "envelope");
  if (envelope) return { summary: envelope.summary, caseName: envelope.name };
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

/** Runs of an earlier version have no number, and get one by their order when they are read. */
export function withRunNumbers(project: Project): Project {
  return project.runHistory?.length ? { ...project, runHistory: numbered(project.runHistory) } : project;
}

/** A number is never given twice in a study, also when a file does. */
function numbered(records: readonly RunHistoryRecord[]): RunHistoryRecord[] {
  const last = new Map<string, number>();
  return records.map((record) => {
    const next = (last.get(record.studyId) ?? 0) + 1;
    const number = Math.max(next, record.number ?? next);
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

/**
 * The runs this browser made, with those that undo brings back with their study.
 * A file can name any run, so the ones it lists are only its claim.
 */
export function ownRunIds({ project, undo, redo }: Pick<DocumentState, "project" | "undo" | "redo">): string[] {
  const records = [project, ...[...undo, ...redo].map((entry) => entry.project)].flatMap((item) => item?.runHistory ?? []);
  return [...new Set(records.filter(({ importedFromFile }) => !importedFromFile).map(({ runId }) => runId))];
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
  /** The figures came with a project file. */
  fromFile?: boolean;
  /** One cell for each column; null where the run has no such figure. `wholePart` where the others are judged. */
  cells: Array<{ value: string; change: string | null; wholePart?: boolean } | null>;
  /** What the setup did differently from the run it is compared with; null when there is none. */
  setupChanges: string[] | null;
}

export interface RunHistoryTable {
  columns: RunHistoryColumn[];
  /** Newest first, each compared with the run before it. */
  rows: RunHistoryRow[];
}

/** The figures of a run as its answer judges them, and by which rule. Only what is judged by the same one can be compared. */
export interface JudgedFigures {
  figures: RunFigure[];
  rule: string;
}

/** What an answer can judge without a sharp corner or a held edge. */
export const JUDGED_FIGURES: readonly string[] = ["stress", "safety_factor"] satisfies RunFigureId[];

/** `judged` has the runs whose judged figures are known, by run id. */
export function runHistoryTable(project: Pick<Project, "runHistory" | "unitSystem">, studyId: string, judged: ReadonlyMap<string, JudgedFigures> = new Map()): RunHistoryTable {
  const records = runRecordsOf(project, studyId);
  const figuresOf = (record: RunHistoryRecord | undefined) => (record && judged.get(record.runId)?.figures) ?? record?.figures ?? [];
  const isJudged = ({ id }: Pick<RunFigure, "id">) => JUDGED_FIGURES.includes(id) && records.some(({ runId }) => judged.has(runId));
  const columns = Object.keys(RUN_FIGURES).flatMap((id): RunHistoryColumn[] => {
    const figure = figuresOf(records.at(-1)).find((candidate) => candidate.id === id);
    if (!figure) return [];
    return [{ id, label: isJudged(figure) ? `${id === "safety_factor" ? "Safety factor" : definitionOf(id).label}, judged` : definitionOf(id).label, units: figureForUnits(figure, project.unitSystem).units }];
  });
  const rowOf = (record: RunHistoryRecord, earlier: RunHistoryRecord | undefined): RunHistoryRow => ({
    runId: record.runId,
    finishedAt: record.finishedAt,
    ...(record.mesh ? { nodes: record.mesh.nodes } : {}),
    ...(record.caseName ? { caseName: record.caseName } : {}),
    ...(record.loadFraction !== undefined ? { loadFraction: record.loadFraction } : {}),
    ...(record.importedFromFile ? { fromFile: true } : {}),
    cells: columns.map(({ id }) => {
      const [before, after] = [earlier, record].map((item) => figuresOf(item).find((candidate) => candidate.id === id));
      if (!after) return null;
      const { value } = figureForUnits(after, project.unitSystem);
      // A part that gave way has its figures at a share of the load, which is not the same question.
      const isAlike = earlier && earlier.loadFraction === record.loadFraction && (!JUDGED_FIGURES.includes(id) || judged.get(earlier.runId)?.rule === judged.get(record.runId)?.rule);
      return {
        value: formatResultNumber(value),
        change: before && isAlike ? figureChange(figureForUnits(before, project.unitSystem).value, value, definitionOf(id).change) : null,
        ...(isJudged(after) && !judged.has(record.runId) ? { wholePart: true } : {})
      };
    }),
    setupChanges: earlier ? runSetupChanges(earlier, record, project.unitSystem) : null
  });
  return { columns, rows: records.map((record, index) => rowOf(record, records[index - 1])).reverse() };
}

export function definitionOf(id: string): RunFigureDefinition {
  return RUN_FIGURES[id as RunFigureId];
}

export function figureForUnits({ id, value, units }: RunFigure, unitSystem: UnitSystem): { value: number; units: string } {
  const { field } = definitionOf(id);
  return field ? resultValueForUnits({ type: field, units }, value, unitSystem) : { value, units };
}

/** Relative changes smaller than this are solver round-off, not an answer to what was changed. */
export const SAME_WITHIN = 0.0005;

export function figureChange(before: number, after: number, kind: RunFigureDefinition["change"]): string | null {
  if (Math.abs(after - before) <= SAME_WITHIN * Math.abs(before)) return "same";
  const sign = after > before ? "+" : "−";
  if (kind === "difference") return `${sign}${formatResultNumber(Math.abs(after - before))}°`;
  if (before === 0) return null;
  const percent = Math.abs((after - before) / before) * 100;
  return `${sign}${percent.toLocaleString(undefined, { maximumFractionDigits: percent < 10 ? 1 : 0 })}%`;
}

/** Other studies of the same analysis type whose latest run can stand beside this study's. */
export function comparableStudies(project: Pick<Project, "runHistory" | "studies">, study: Study): Study[] {
  return project.studies.filter((candidate) => candidate.id !== study.id && candidate.type === study.type && runRecordsOf(project, candidate.id).length > 0);
}
