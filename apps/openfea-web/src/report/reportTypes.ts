import type { ResultProvenanceTier } from "@openfea/schema";
import type { ResponseCurve } from "../frequencyResponseCurve";
import type { Strip } from "../state/answerStrip";

/** Printed where the study or the result does not hold the value. */
export const MISSING = "--";

export interface ReportRow {
  label: string;
  value: string;
}

export interface ReportTable {
  headers: string[];
  rows: string[][];
  emptyMessage?: string;
  footnote?: string;
  /** The row the report is about. */
  mainRow?: number;
  /** How many rows belong together, one after the other. A page ends between two groups. */
  groups?: number[];
}

/** What the report says first, in the words of the strip above the part. */
export interface ReportStatement extends Pick<Strip, "sign" | "word" | "sentence"> {
  reasons: string[];
}

/** A place whose stress has no settled value, and what became of it. */
export interface ReportPoint {
  title: string;
  state: string;
  notes: string[];
}

export interface ReportLegend {
  min: string;
  max: string;
  /** What the ends stand for. Missing where the user typed them. */
  minName?: string;
  maxName?: string;
  /** Colors from the low end of the scale to the high end, as the figure uses them. */
  colors: string[];
}

export interface ReportFigure {
  title: string;
  png?: string;
  unavailableLabel: string;
  legend: ReportLegend;
  caption: string;
}

export interface ReportChart {
  title: string;
  curve: ResponseCurve;
  xLabel: string;
  yLabel: string;
  /** Printed beside the highest point. */
  peakLabel: string;
  caption: string;
}

export interface ReportAnalysisTable {
  title: string;
  table: ReportTable;
}

export interface ReportBoundaryFigure {
  title: string;
  png?: string;
  unavailableLabel: string;
  caption: string;
}

export interface ReportData {
  pageFormat: "a4" | "letter";
  filename: string;
  reportDate: string;
  title: string;
  projectName: string;
  studyName: string;
  provenanceTier: ResultProvenanceTier;
  provenanceLabel: string;
  statement: ReportStatement;
  /** What was asked against what was found; null for an analysis without a goal, or with nothing asked. */
  goals: ReportTable | null;
  points: ReportPoint[];
  /** Mesh, solver and time of the solve in one line. */
  computed: string;
  /** Every load case and combination of the run; null for a single one. */
  cases: ReportTable | null;
  keyResults: ReportRow[];
  /** The load case they belong to, where there are several. */
  keyResultsOf?: string;
  geometry: ReportRow[];
  geometryFiles: ReportTable;
  materials: ReportTable;
  manufacturing: ReportTable;
  supports: ReportTable;
  loads: ReportTable;
  boundaryFigure: ReportBoundaryFigure;
  mesh: ReportRow[];
  /** The meshes of every load case that has been checked; null when none has. */
  meshConvergence: ReportTable | null;
  /** Element-quality block (plan 036 R2.1); null when the mesh carries no quality summary. */
  meshQuality: ReportRow[] | null;
  solver: ReportRow[];
  /** The one that shows the answer comes first. */
  figures: ReportFigure[];
  results: ReportRow[];
  /** What the checks below come to, and the load case they are of where there are several. */
  trust: string;
  trustOf?: string;
  resultQuality: ReportTable;
  loadCapacity: ReportRow[];
  /** The reverse-check caveat, naming the safety-factor basis it scales against. */
  loadCapacityNote?: string;
  transientResults: ReportRow[];
  /** Natural frequencies; absent for other analyses. */
  naturalFrequencies?: ReportTable;
  /** Modal effective mass per global direction; absent for other analyses and older modal results. */
  massParticipation?: ReportTable;
  /** Curves drawn above the results tables. */
  charts?: ReportChart[];
  /** Tables only this kind of analysis has, in print order. */
  analysisTables?: ReportAnalysisTable[];
  diagnostics: string[];
  footerDisclaimer: string;
}
