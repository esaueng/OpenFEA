import type { ResultProvenanceTier } from "@openfea/schema";
import type { ValueCurve } from "../valueCurve";
import type { Strip } from "../state/answerStrip";
import type { GaugeReading } from "../state/goalGauge";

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

/** A table that is called after what the study has. */
export interface TitledReportTable extends ReportTable {
  title: string;
}

/** What the report says first, in the words of the strip above the part. */
export interface ReportStatement extends Pick<Strip, "sign" | "word" | "sentence"> {
  reasons: string[];
  /** The figure it hangs on beside what is asked, where there is one. */
  gauge?: Pick<GaugeReading, "found" | "caption" | "asked" | "isSettled"> & { position: number };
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
  curve: ValueCurve;
  xLabel: string;
  yLabel: string;
  /** The one that matters, marked and named. */
  point: { index: number; label: string };
  /** What is asked of the value, in words. */
  asked?: string;
  /** A dot for each point, where only those are known. */
  hasDots?: boolean;
  caption: string;
}

export interface ReportAnalysisTable {
  title: string;
  table: ReportTable;
  /** The column that says whether the goal is met. */
  stateColumn?: number;
  /** A column of text, which takes this share of the page. The others share the rest. */
  wide?: { column: number; share: number };
}

/** Figures that belong together, under a name of their own. */
export interface ReportPart {
  title: string;
  rows: ReportRow[];
  note?: string;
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
  /** Every load case of the run; null for a single one. */
  cases: ReportTable | null;
  keyResults: ReportRow[];
  /** The load case they belong to, where there are several. */
  keyResultsOf?: string;
  geometry: ReportRow[];
  geometryFiles: ReportTable;
  materials: ReportTable;
  manufacturing: ReportTable;
  supports: TitledReportTable;
  loads: TitledReportTable;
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
  resultParts: ReportPart[];
  /** What the checks below come to, and the load case they are of where there are several. */
  trust: string;
  trustOf?: string;
  resultQuality: ReportTable;
  /** Curves drawn above the results tables. */
  charts: ReportChart[];
  /** Tables only this kind of analysis has, in print order. */
  analysisTables: ReportAnalysisTable[];
  diagnostics: string[];
  footerDisclaimer: string;
}
