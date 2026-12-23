import { ProjectSchema, ResultSummarySchema } from "@openfea/schema";
import type { DisplayModel, Project, ResultSummary, RunHistoryRecord, Study, StudyGoal } from "@openfea/schema";
import runs from "../fixtures/analysis-runs.json";
import type { SampleAnalysisType, SampleModelId } from "../lib/api";
import { createRunRecord, withRunRecord } from "../runHistory";
import { analysisAnswerFor, type AnalysisAnswer, type AnalysisAnswerInput } from "./analysisAnswers";
import { sampleProject } from "./testSupport";

/** Results of real runs, without their fields. Load over time and frequency response also hold the highest stress of each place over all saved moments, which a run does not keep yet. */
export type SolvedRunId = keyof typeof runs;

export interface AskedRun {
  run: SolvedRunId;
  /** The same setup on another mesh, run before it. */
  other?: SolvedRunId;
  goal?: StudyGoal;
  change?: (summary: Changeable) => void;
  study?: (study: Study) => Study;
  project?: (project: Project) => Project;
  result?: Partial<NonNullable<AnalysisAnswerInput["result"]>>;
}

/** A copy of a stored summary, whose numbers a test may change by hand. */
export type Changeable = any;

const SAMPLES: Record<string, [SampleAnalysisType, SampleModelId]> = {
  buckling: ["linear_buckling", "column"],
  modal: ["modal_analysis", "column"],
  harmonic: ["harmonic_response", "cantilever"],
  dynamic: ["dynamic_structural", "column"],
  yield: ["static_stress", "bracket"],
  heat: ["steady_state_thermal", "bracket"]
};

const opened = new Map<string, Awaited<ReturnType<typeof sampleProject>>>();
for (const [name, [type, sample]] of Object.entries(SAMPLES)) opened.set(name, await sampleProject(type, sample));

/** The column was solved with a typed size, the other parts with presets. */
const FINE_SIZE_MM = 5;

export function summaryOf(run: SolvedRunId, change?: (summary: Changeable) => void): ResultSummary {
  const summary = structuredClone(runs[run]) as Changeable;
  change?.(summary);
  return ResultSummarySchema.parse(summary);
}

export function setupOf({ run, goal, study: changeStudy = (study) => study, project: changeProject = (project) => project }: Pick<AskedRun, "run" | "goal" | "study" | "project">): { project: Project; study: Study; displayModel: DisplayModel } {
  const kind = Object.keys(SAMPLES).find((name) => run.startsWith(name))!;
  const { project, study: sample, displayModel } = opened.get(kind)!;
  const usesSizes = kind === "buckling" || kind === "modal" || kind === "dynamic";
  const isFine = !["buckling", "modal", "dynamic", "dynamicAll", "harmonic", "yieldMedium", "yield8000", "yield17000", "yield18500", "yield20000", "heatMedium", "heatAir10", "heatAir20"].includes(run);
  const meshSettings = { ...sample.meshSettings, preset: !usesSizes && isFine ? "fine" as const : "medium" as const, ...(usesSizes ? { targetSizeMm: isFine ? FINE_SIZE_MM : 7.5 } : {}) };
  const solverSettings = kind === "dynamic"
    ? { ...sample.solverSettings, dampingRatio: 0.02, endTime: 0.1, timeStep: 0.001, outputInterval: 0.005, loadProfile: "step" }
    : sample.solverSettings;
  const study = changeStudy({ ...sample, meshSettings, solverSettings, ...(goal ? { goal } : {}) } as Study);
  return { project: changeProject({ ...project, studies: [study] }), study, displayModel };
}

/** The record the app keeps of a run. */
export function recordOf(run: SolvedRunId, setup: ReturnType<typeof setupOf>, runId = `run-${run}`, change?: AskedRun["change"]): RunHistoryRecord {
  const summary = summaryOf(run, change);
  const record = createRunRecord({ runId, ...setup, bundle: { summary, fields: [] } })!;
  // A project file keeps it as it is.
  return ProjectSchema.parse({ ...setup.project, runHistory: [record] }).runHistory![0]!;
}

export function askRun({ run, other, change, result, ...rest }: AskedRun): AnalysisAnswer {
  const { project: empty, study, displayModel } = setupOf({ run, ...rest });
  const summary = summaryOf(run, change);
  const elsewhere = other && recordOf(other, { project: empty, study: { ...study, meshSettings: { ...study.meshSettings, preset: "coarse" } } as Study, displayModel }, undefined, change);
  const project = elsewhere ? withRunRecord(empty, elsewhere) : empty;
  const own = createRunRecord({ runId: "run-now", project, study, displayModel, bundle: { summary, fields: [] } });
  return analysisAnswerFor({
    project: own ? withRunRecord(project, own) : project,
    study,
    displayModel,
    result: { runId: "run-now", summary, fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: null, ...result }
  })!;
}

/** On one line: word, sentence, second line and buttons. */
export function said({ word, sentence, line, buttons }: AnalysisAnswer): string {
  return `${word ? `${word}. ` : ""}${sentence} | ${line}${word && buttons.length ? ` [${buttons.map(({ label }) => label).join(" / ")}]` : ""}`;
}
