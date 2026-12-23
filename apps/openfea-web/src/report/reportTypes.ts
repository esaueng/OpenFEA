import type { ResultProvenanceTier } from "@openfea/schema";
import type { ResponseCurve } from "../frequencyResponseCurve";
import type { ConditionalAssessment } from "../resultQuality";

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
  generatedAtIso: string;
  reportDate: string;
  title: string;
  projectName: string;
  studyName: string;
  /** Cover context line: model, material and load. */
  coverContext: string;
  unitSystemLabel: string;
  provenanceTier: ResultProvenanceTier;
  provenanceLabel: string;
  coverMeta: ReportRow[];
  keyResults: ReportRow[];
  /** The load case they belong to, where there are several. */
  keyResultsOf?: string;
  /** The one-line verdict, conditional on the result quality below. */
  failureAssessment: ConditionalAssessment;
  geometry: ReportRow[];
  geometryFiles: ReportTable;
  materials: ReportTable;
  manufacturing: ReportTable;
  supports: ReportTable;
  loads: ReportTable;
  boundaryFigure: ReportBoundaryFigure;
  mesh: ReportRow[];
  meshConvergence: ReportTable | null;
  /** Element-quality block (plan 036 R2.1); null when the mesh carries no quality summary. */
  meshQuality: ReportRow[] | null;
  solver: ReportRow[];
  /** Primary figure first: it is also the one on the cover. */
  figures: ReportFigure[];
  results: ReportRow[];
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
