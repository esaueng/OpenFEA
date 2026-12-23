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
  /** One cell for each column; null where the run has no such figure. */
  cells: Array<{ value: string; change: string | null } | null>;
  /** What the setup did differently from the run it is compared with; null when there is none. */
  setupChanges: string[] | null;
}

export interface RunHistoryTable {
  columns: RunHistoryColumn[];
  /** Newest first, each compared with the run before it. */
  rows: RunHistoryRow[];
}

export function runHistoryTable(project: Pick<Project, "runHistory" | "unitSystem">, studyId: string): RunHistoryTable {
  const records = runRecordsOf(project, studyId);
  const columns = runHistoryColumns(records.at(-1), project.unitSystem);
  return {
    columns,
    rows: records.map((record, index) => runHistoryRow(record, records[index - 1], columns, project.unitSystem)).reverse()
  };
}

function runHistoryColumns(record: RunHistoryRecord | undefined, unitSystem: UnitSystem): RunHistoryColumn[] {
  return Object.keys(RUN_FIGURES).flatMap((id) => {
    const figure = record?.figures.find((candidate) => candidate.id === id);
    return figure ? [{ id, label: definitionOf(id).label, units: figureForUnits(figure, unitSystem).units }] : [];
  });
}

/** `reference` is the run its figures and setup are compared with. */
export function runHistoryRow(record: RunHistoryRecord, reference: RunHistoryRecord | undefined, columns: readonly RunHistoryColumn[], unitSystem: UnitSystem): RunHistoryRow {
  // A part that gave way has its figures at a share of the load, which is not the same question.
  const comparable = reference && reference.loadFraction === record.loadFraction ? reference : undefined;
  return {
    runId: record.runId,
    finishedAt: record.finishedAt,
    ...(record.mesh ? { nodes: record.mesh.nodes } : {}),
    ...(record.caseName ? { caseName: record.caseName } : {}),
    ...(record.loadFraction !== undefined ? { loadFraction: record.loadFraction } : {}),
    ...(record.importedFromFile ? { fromFile: true } : {}),
    cells: columns.map(({ id }) => {
      const figure = record.figures.find((candidate) => candidate.id === id);
      const earlier = comparable?.figures.find((candidate) => candidate.id === id);
      if (!figure) return null;
      const { value } = figureForUnits(figure, unitSystem);
      return {
        value: formatResultNumber(value),
        change: earlier ? figureChange(figureForUnits(earlier, unitSystem).value, value, definitionOf(id).change) : null
      };
    }),
    setupChanges: reference ? runSetupChanges(reference, record, unitSystem) : null
  };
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
