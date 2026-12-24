import { MAX_MODE_COUNT, isBucklingResultSummary, isModalResultSummary, isStructuralResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { BucklingResultSummary, DisplayModel, Material, MeshQuality, ModalResultSummary, ResultSummary, RunHistoryRecord, StressRegion, StructuralResultSummary, Study, StudyGoal, ThermalResultSummary } from "@openfea/schema";
import { BROWSER_SOLVE_LIMITS, shortestOutputInterval, transientFrameBudget } from "@openfea/solve-pipeline/limits";
import { DEFAULT_LOAD_STEPS, STUDY_TYPES, STUDY_TYPE_LABELS, drivenByImposedMotion, type SolverSettingKey } from "@openfea/study-core";
import { displayUnit, toDisplayUnit } from "@openfea/units";
import { CONVERGED_WITHIN, formatPercent } from "../meshConvergenceAnalysis";
import { LARGEST_FOLLOWED_STRAIN, formatLoadReached, formatPlasticStrain as percent, givesWayAt, givesWayWhere, runsAway } from "../resultAssessment";
import { SLOW_LOAD_PERIODS, STEPS_PER_PERIOD, lowEffectiveMassDirections, movesAsWhole, type QualityLine } from "../resultQuality";
import type { ComparedFigureId, RunFigureId } from "../runHistory";
import { capitalize, joinWords, lowerFirst } from "../textCase";
import { formatLength, formatResultMetric, formatResultNumber, formatStress, temperatureForUnits, type UnitSystem } from "../unitDisplay";
import { AMPLE_ROOM, CAME_WITH_FILE, factorText, forCase, movementMm, nothingLoaded, type AnswerAction, type AnswerPlace } from "./answer";
import type { GoalKey } from "./goals";
import type { SolverSettingsPatch } from "./solverSettings";
import { stepLabel, type StepId } from "./steps";

/*
 * Chosen limits. None of them is computed, and no text presents one as if it were.
 */

/** Damping ratios one metal part usually has: under 1% while it stays elastic, 2% to 4% for a continuous structure; the low end stands for a bare part. */
const USUAL_DAMPING = { least: 0.002, most: 0.04 } as const;
/** Between two saved moments the stress can be higher. In the one run compared with every step saved it was 5.7% higher; this leaves about twice that. */
const UNSAVED_STRESS_MARGIN = 0.1;
/** Below this share of the heat, the typed value for the air changes the temperatures less than the mesh or the material data may. */
const AIR_COUNTS_FROM = 0.1;
/** The value for the air that would just do is only named while the difference inside the part is below this share of the rise over the air: up to there it was right within 1% when solved again, for a part that conducts badly it is not. */
const SMALL_INSIDE = 0.15;
/** Nothing yields yet, but a corner or a support edge this close to it reads more on the next finer mesh. */
const NEAR_YIELD = 1.5;
/** A sudden load that stays on can move a part further in a later swing, where shapes in several directions swing together. In the two parts solved for longer that was within the third one. */
const SEVERAL_SWINGS = 3;
/** Without damping such a later swing went 4% and 5% past what one shape alone does. */
const SEVERAL_SHAPES = 1.05;
/** Share of a value that a time step of a twentieth of a swing can be off by. It goes with the square of the step; 0.9% and 1.2% were measured at 20 and 23 steps. */
const TIME_STEP_ROOM = 0.02;
/** Above this share the rest is rounding, and all heat counts as passing through the air. */
const ALL_HEAT = 0.99;
/** Differences and heat below these are rounding. */
const SAME_TEMPERATURE = 0.01;
const NO_HEAT_W = 1e-6;
/** Where the last solids of the material library melt, in °C: Titanium Grade 5 of its metals, PEEK of its plastics. The sources are in docs/validation. */
const LAST_MELTS = { metal: 1670, plastic: 343 } as const;
/** Two natural frequencies closer than this share are one place of the range. */
const SAME_FREQUENCY = 0.01;

/** From the best word for a goal to the worst. */
export type Verdict = "yes" | "probably" | "undecided" | "no";
/** `assumed` is typed in or taken for granted, so no run can settle it. A `concern` means that the solve itself failed. */
export type CheckState = "ok" | "info" | "assumed" | "open" | "concern";

export type AnalysisAction =
  | AnswerAction
  | { id: "run_with_settings"; settings: SolverSettingsPatch }
  | { id: "run_on_mesh"; preset: MeshQuality; targetSizeMm?: number }
  | { id: "edit_setting"; key: SolverSettingKey | "dampingMeasured" }
  | { id: "edit_support"; entryId: string }
  | { id: "judge_by_movement" | "set_goal" }
  | { id: "show_where"; place: AnswerPlace }
  | { id: "show_result"; variantId: string };

export interface AnalysisButton {
  action: AnalysisAction;
  label: string;
}

/** What one solved load case has to be judged by. */
export interface SolvedRun<Summary extends ResultSummary = ResultSummary> {
  summary: Summary;
  study: Study;
  displayModel: DisplayModel;
  unitSystem: UnitSystem;
  goal: StudyGoal;
  /** What its bodies are made of. */
  materials: readonly Material[];
  quality: readonly QualityLine[];
  /** From the solver's safety factor against yield to the one the study asks for. */
  factorBasis: number;
  /** Both absent when there is only one load case. */
  variantId?: string;
  caseName?: string;
  /** When the lowest safety factor of a run over time occurs, if the run says so or its fields are in memory. */
  worstMomentSeconds?: number;
  /** A buckling study of the project has been run. */
  bucklingWasRun: boolean;
  /** The study still says what the run used. */
  isCurrent: boolean;
  /** The same setup on another mesh. */
  elsewhere?: RunHistoryRecord;
}

/** A value held against its goal, before the doubts about the run are weighed. */
export interface HeldValue {
  key: GoalKey;
  value: number;
  /** Of a band its upper end. */
  limit: number;
  met: boolean;
  /** What the other mesh gives, if there is one to compare with. */
  other?: { value: number; isFiner: boolean };
  /** The meshes leave less room than the tolerance. */
  agrees: boolean;
}

/** What a check that is not settled does to a goal. */
export interface Lowering {
  to: "probably" | "undecided";
  /** Where the detail of the check does not say it. */
  text?: string;
  buttons?: readonly AnalysisButton[];
}

export interface AnalysisCheck {
  id: string;
  state: CheckState;
  label: string;
  value: string;
  detail: string;
  button?: AnalysisButton;
}

export interface DefinedCheck extends AnalysisCheck {
  /** The goals it can bear on, where that is not every one. */
  touches?: readonly GoalKey[];
  lowers?: (held: HeldValue) => Lowering | null;
  /** Its state once it lowers a goal, where that is not `open`. */
  loweredState?: CheckState;
}

export interface SpokenGoal {
  key: GoalKey;
  found: string;
  asked: string;
  value: number;
  verdict: Verdict;
}

/** When, at what frequency or in which shape a value was found. */
export interface GoalMoment {
  timeSeconds?: number;
  frequencyHz?: number;
  /** Counted from 1. */
  shape?: number;
  /** Of a run that stopped early: the share of the load. */
  loadFraction?: number;
}

/** One thing an analysis can be asked. Values are in the units of the stored goal. */
interface GoalDefinition<Summary extends ResultSummary> {
  /** Share of the value that two meshes may differ by. */
  tolerance: number;
  /** One value, or several of which none may miss. */
  values(run: SolvedRun<Summary>): number[];
  recorded(record: RunHistoryRecord, run: SolvedRun<Summary>): number[] | undefined;
  /** What it says when the run has no value; else what it says when nothing is asked. */
  missing?: [sentence: string, line: string];
  /** What a share is taken of, where the value itself has no natural zero. */
  scale?(run: SolvedRun<Summary>): number;
  /** No mesh settles it, so the checks speak instead of the meshes. */
  isUnsettled?(run: SolvedRun<Summary>): boolean;
  /** Whether what a run that stopped early misses is missed under the whole load too. */
  staysMissed?(run: SolvedRun<Summary>): boolean;
  /** Follows from what was typed in, so no mesh changes it. */
  isExact?(run: SolvedRun<Summary>): boolean;
  /** Stands for the value where the run has none that means anything. */
  instead?(run: SolvedRun<Summary>): string | null;
  text(value: number, unitSystem: UnitSystem): string;
  /** Where on the part it is, if the run knows. */
  place?(run: SolvedRun<Summary>): AnswerPlace;
  moment?(run: SolvedRun<Summary>, value: number): GoalMoment;
  say(goal: SpokenGoal, run: SolvedRun<Summary>): string;
}

/** What speaks before any goal does. */
export interface HardLimit {
  kind: "no" | "undecided";
  sentence: string;
  line: string;
  button?: AnalysisButton;
  /** Of a No: what stands as found for a goal that the figures alone would not miss. */
  fails?: string;
  /** The figures are those of no state the part can be in, so no goal is held against them. */
  isUnreal?: true;
  /** What it was read from; absent where the run does not say where that is. */
  source?: LimitSource;
}

/** The place, load case and moment that a hard limit speaks of, and what was found there. */
export interface LimitSource extends GoalMoment {
  /** The goal that asks for the same quantity; absent where none is shown. */
  key?: GoalKey;
  value?: number;
  found: string;
  place: AnswerPlace;
}

interface AnalysisDefinition<Summary extends ResultSummary = ResultSummary> {
  /** Whether a result is one of this analysis. */
  reads(summary: ResultSummary, study: Study): boolean;
  goals: Partial<Record<GoalKey, GoalDefinition<Summary>>>;
  hardLimit?(run: SolvedRun<Summary>): HardLimit | null;
  /** By which share something that is not asked, but can decide, changes from mesh to mesh, where that is too much. */
  unsettledShare?(run: SolvedRun<Summary>): number | null;
  /** The checks of this analysis. The shared ones follow, except those with the same id. */
  checks(run: SolvedRun<Summary>): DefinedCheck[];
  /** What no part can be, whoever says it: also said of an estimate, which has no other checks. */
  impossible?(run: SolvedRun<Summary>): AnalysisCheck | null;
  /** The second line where no check speaks. */
  line(run: SolvedRun<Summary>, goal: SpokenGoal): string | null;
  /** What it says when nothing is asked, of the load case that is worst for the strength and all of them. */
  plain(run: SolvedRun<Summary>, runs?: readonly SolvedRun<Summary>[]): [sentence: string, line: string];
}

/** The ones that say something, one after the other. */
const sentences = (...texts: string[]) => texts.filter(Boolean).join(" ");
const hertz = (value: number) => formatResultMetric(value, "Hz");
const seconds = (value: number) => formatResultMetric(value, "s");
const times = (factor: number) => `${formatResultNumber(factor)} times the load`;
const count = (value: number) => value.toLocaleString();
const counted = (total: number, noun: string) => `${count(total)} ${noun}${total === 1 ? "" : "s"}`;
/** A share of the load that does not read as all of it. */
const ofTheLoad = (factor: number) => (formatResultNumber(factor) === "1" ? "just under 1" : formatResultNumber(factor));
const typedIn = (value: string) => `${value} ${value === "1" ? "was" : "were"} typed in.`;

/** Never rounds down, so that a limit stated with it holds. */
export function roundedUp(value: number, digits = 2): number {
  if (value <= 0) return 0;
  const step = 10 ** (Math.floor(Math.log10(value)) - digits + 1);
  return Number((Math.ceil(value / step - 1e-9) * step).toPrecision(digits));
}

function roundedDown(value: number, digits = 2): number {
  if (value <= 0) return 0;
  const step = 10 ** (Math.floor(Math.log10(value)) - digits + 1);
  return Number((Math.floor(value / step + 1e-9) * step).toPrecision(digits));
}

/** Rounded up, with as many digits as it takes to tell it from the larger one in use. */
function turningValue(value: number, used: number, digits = 2): number {
  while (digits < 6 && value < used && roundedUp(value, digits) >= used) digits += 1;
  return roundedUp(value, digits);
}

function figureOf(record: RunHistoryRecord, id: RunFigureId | ComparedFigureId, convert: (value: number, units: string) => number = (value) => value): number[] | undefined {
  const figure = record.figures.find((candidate) => candidate.id === id);
  return figure && [convert(figure.value, figure.units)];
}

const runWith = (settings: SolverSettingsPatch, label: string): AnalysisButton => ({ action: { id: "run_with_settings", settings }, label });
const RUN_AGAIN: AnalysisButton = { action: { id: "run_again" }, label: "Run again" };
const JUDGE_BY_MOVEMENT: AnalysisButton = { action: { id: "judge_by_movement" }, label: "Judge by movement" };
const GO_TO_LOADS: AnalysisButton = { action: { id: "go_to", step: "loads" }, label: "Go to Loads" };
const USE_FILLETS: AnalysisButton = { action: { id: "use_part_with_fillets" }, label: "Use a part with fillets" };

/** A run that finds twice as many shapes, or none where no more can be asked for. */
function moreShapes(requested: number): { button?: AnalysisButton } {
  const modeCount = Math.min(2 * requested, MAX_MODE_COUNT);
  return modeCount > requested ? { button: runWith({ modeCount }, `Run with ${modeCount} shapes`) } : {};
}

/* ---- Checks every analysis shares ---- */

const whenMet = (to: Lowering["to"], text?: string, button?: AnalysisButton) => ({ met }: HeldValue): Lowering | null =>
  (met ? { to, ...(text ? { text } : {}), ...(button ? { buttons: [button] } : {}) } : null);

/** Their failure says that the solve did not answer the question. The sections to look at then. */
const FAILED_SOLVE: Partial<Record<QualityLine["id"], StepId>> = { equilibrium: "supports", residual: "mesh" };

const goTo = (step: StepId, study: Study): AnalysisButton => ({ action: { id: "go_to", step }, label: `Go to ${stepLabel(step, study)}` });

/** What the measured lines of the result are called, and what they do to a goal while they are not settled. Without an entry a line only informs. */
const QUALITY_CHECKS: Partial<Record<QualityLine["id"], { label?: string; touches?: readonly GoalKey[]; lowers?: (line: QualityLine, study: Study) => DefinedCheck["lowers"] }>> = {
  source: { lowers: () => whenMet("probably", CAME_WITH_FILE, RUN_AGAIN) },
  record: { lowers: () => whenMet("probably", undefined, RUN_AGAIN) },
  equilibrium: { lowers: (_line, study) => whenMet("probably", undefined, goTo("supports", study)) },
  partly_solved: { lowers: () => whenMet("probably") },
  residual: { label: "Remainder in the equations", lowers: (_line, study) => whenMet("probably", undefined, goTo("mesh", study)) },
  displacement_size: {
    label: "Size of the movement",
    touches: ["maxDisplacementMm", "safetyFactor"],
    lowers: ({ status }, study) => whenMet(status === "concern" ? "undecided" : "probably", movesAsWhole(study) ? undefined : "It moves so far that the equations for small movement no longer hold well.")
  },
  contact_settled: { lowers: () => whenMet("probably", undefined, { action: { id: "go_to", step: "connections" }, label: "Go to Connections" }) }
};

/** What is balanced, and by how much it is off where it is not. */
function balanceLine(summary: ResultSummary, line: QualityLine): QualityLine {
  const isHeat = isThermalResultSummary(summary);
  const label = isHeat ? "Heat in equals heat out" : "Forces balance";
  if (line.status !== "pass") return { ...line, label, value: `Off by ${line.value}` };
  const isOverTime = isStructuralResultSummary(summary) && summary.transient !== undefined;
  return { ...line, label, detail: isHeat ? "What goes in comes out." : isOverTime ? "Loads, inertia and supports cancel out at every saved moment." : line.detail };
}

/** Lines read from the figures, which say nothing where those are not real. */
const FROM_FIGURES = new Set<QualityLine["id"]>(["displacement_size", "stress_jump", "energy_error", "peak_location"]);

/** The measured lines as checks. The comparison of meshes is the one of the answer. */
export function sharedChecks({ quality, summary, variantId, study }: SolvedRun, isUnreal = false): DefinedCheck[] {
  // Loads of a combination may well cancel out.
  const isCase = variantId === undefined || study.loadCases?.some(({ id }) => variantId === `case:${id}`);
  const isUnloaded = isStructuralResultSummary(summary) && isCase && summary.maxStress === 0 && summary.maxDisplacement === 0;
  return [
    ...(isUnloaded ? [{
      id: "load", state: "concern" as const, label: "Load on the part", value: "None",
      detail: nothingLoaded(study.loads.length),
      button: GO_TO_LOADS
    }] : []),
    ...quality.filter(({ id }) => id !== "convergence" && !(isUnreal && FROM_FIGURES.has(id))).map((line) => (line.id === "equilibrium" ? balanceLine(summary, line) : line)).map((line): DefinedCheck => {
      const { id, status, detail, value } = line;
      const { label = line.label, touches, lowers } = QUALITY_CHECKS[id] ?? {};
      const step = status === "pass" ? undefined : FAILED_SOLVE[id];
      return {
        id, label, value, detail,
        state: status === "pass" ? "ok" : status === "concern" && step ? "concern" : "open",
        ...(step ? { button: goTo(step, study) } : {}),
        ...(touches || !lowers ? { touches: touches ?? [] } : {}),
        ...(lowers && status !== "pass" ? { lowers: lowers(line, study) } : {})
      };
    })
  ];
}

/** Whether every requested shape was found. A missing one can be the one that decides. */
function shapesCheck({ requestedModeCount, convergedModeCount, warning }: BucklingResultSummary | ModalResultSummary): DefinedCheck {
  const value = `${convergedModeCount} of ${requestedModeCount}`;
  if (convergedModeCount >= requestedModeCount && !warning) return { id: "modes", state: "ok", label: "Shapes found", value, detail: "Every requested shape was found, lowest first." };
  // Where there is none at all, asking for more finds none either.
  const more = convergedModeCount ? moreShapes(requestedModeCount) : {};
  return {
    id: "modes", state: "open", label: "Shapes found", value,
    detail: warning ?? `Only ${convergedModeCount} of ${requestedModeCount} shapes ${convergedModeCount === 1 ? "was" : "were"} found, so a lower one can be missing.`,
    ...more,
    lowers: whenMet("undecided", undefined, more.button)
  };
}

/* ---- Buckling ---- */

const PERFECT_SHAPE = "This is for a perfect shape. Real parts buckle earlier; thin curved shells much earlier.";

const bucklingFactor = ({ summary }: SolvedRun<BucklingResultSummary>) => summary.modes[0]?.loadFactor ?? Number.NaN;
const yieldsFirst = (run: SolvedRun<BucklingResultSummary>) => {
  const yields = run.summary.reference.yieldLoadFactor;
  return yields !== undefined && yields < bucklingFactor(run) ? `The material yields before that, at ${times(yields)}.` : null;
};

/** Rankine's formula, on the safe side of tested columns. */
const bucklesAndYields = (factor: number, yields: number) => 1 / (1 / factor + 1 / yields);

/** What another mesh changes at the load at which the material yields, where the answer hangs on that; null where it does not. */
function yieldChange(run: SolvedRun<BucklingResultSummary>): { share: number; text: string } | null {
  const value = run.summary.reference.yieldLoadFactor;
  const mesh = run.summary.solveRecord?.mesh;
  const [other] = (run.elsewhere && figureOf(run.elsewhere, "yield_load_factor")) ?? [];
  if (value === undefined || other === undefined || !mesh || !run.elsewhere?.mesh) return null;
  const share = Math.abs(value - other) / value;
  const limit = run.goal.minLoadFactor ?? 0;
  const turnsGoal = bucklesAndYields(bucklingFactor(run), value) >= limit && value * (1 - share) < limit;
  if (share <= CONVERGED_WITHIN.peak_stress || (value >= 1 && !turnsGoal)) return null;
  const isLowerOnFiner = value < other === mesh.nodes > run.elsewhere.mesh.nodes;
  return { share, text: isLowerOnFiner ? "What yields grows with a finer mesh, so it can be a sharp corner or a support edge." : "The load at which the material yields still changes with the mesh." };
}
const NO_SHAPE = "No buckling shape was found.";

const buckling: AnalysisDefinition<BucklingResultSummary> = {
  reads: isBucklingResultSummary,
  goals: {
    minLoadFactor: {
      tolerance: CONVERGED_WITHIN.displacement,
      moment: () => ({ shape: 1 }),
      values: ({ summary }) => summary.modes.slice(0, 1).map(({ loadFactor }) => loadFactor),
      recorded: (record) => figureOf(record, "load_factor"),
      text: formatResultNumber,
      say: ({ found, asked }) => `Buckles at ${found} times the load, asked ${asked}.`
    }
  },
  hardLimit: (run) => {
    const factor = bucklingFactor(run);
    const yields = run.summary.reference.yieldLoadFactor ?? Number.POSITIVE_INFINITY;
    if (yields < 1 && !(factor <= yields)) {
      const change = yieldChange(run);
      if (change) return { kind: "undecided", sentence: `The material yields somewhere under this load, at ${ofTheLoad(yields)} of it.`, line: change.text };
      const place = `Where it yields is not kept, so a ${lowerFirst(STUDY_TYPE_LABELS.static_stress.label)} study shows the place.`;
      return { kind: "no", fails: "Yields", sentence: `The material yields under this load, at ${ofTheLoad(yields)} of it.`, line: Number.isFinite(factor) ? `That is before it buckles, at ${times(factor)}. ${place}` : place };
    }
    if (factor < 1) return { kind: "no", fails: "Buckles", sentence: `Buckles under this load, at ${ofTheLoad(factor)} of it.`, line: PERFECT_SHAPE };
    // Earlier versions kept such a run as a result.
    return Number.isNaN(factor) ? { kind: "undecided", sentence: NO_SHAPE, line: run.summary.warning ?? PERFECT_SHAPE, button: GO_TO_LOADS } : null;
  },
  unsettledShare: (run) => yieldChange(run)?.share ?? null,
  checks: (run) => {
    const { summary } = run;
    const factor = bucklingFactor(run);
    const yields = summary.reference.yieldLoadFactor;
    const change = yieldChange(run);
    const together = yields === undefined ? factor : bucklesAndYields(factor, yields);
    return [
      yields === undefined
        ? { id: "yield", state: "open", label: "Yields after it buckles", value: "Not known", detail: "The strength of the material is not given, so it can yield before it buckles.", lowers: whenMet("probably") }
        : {
          id: "yield",
          state: change ? "open" : yields < factor ? "info" : "ok",
          label: "Yields after it buckles",
          value: change ? `Changes by ${formatPercent(change.share)}` : yields < factor ? `No, at ${formatResultNumber(yields)}×` : `${formatResultNumber(yields)}×`,
          detail: change ? change.text : yields < factor ? `Strength is the limit of this part, not buckling. Ask it in a ${lowerFirst(STUDY_TYPE_LABELS.static_stress.label)} study.` : "The material still holds where the part buckles.",
          lowers: ({ met, limit }) => (met && (change || together < limit) ? {
            to: "undecided",
            text: change ? change.text : yields < limit ? `${yieldsFirst(run)} Strength is the limit here.` : `The material yields at ${times(yields)}. Buckling and yielding together can let go at ${formatResultNumber(Number(together.toPrecision(3)))} times.`
          } : null)
        },
      { id: "perfect", state: "assumed", label: "Perfect shape", value: "Assumed", detail: "A real part is a little bent and its load a little off the line, so it buckles earlier. Thin curved shells can buckle at a third of this number or less.", lowers: whenMet("probably", PERFECT_SHAPE) },
      { id: "reversed", state: "info", label: "Load reversed", value: "Not looked at", detail: "Only the load as drawn is judged. Pulled instead of pushed, the part can buckle in another way: turn the load round and run again." },
      shapesCheck(summary)
    ];
  },
  line: (run) => yieldsFirst(run) ?? PERFECT_SHAPE,
  plain: (run) => (run.summary.modes.length ? [`Buckles at ${times(bucklingFactor(run))}.`, yieldsFirst(run) ?? PERFECT_SHAPE] : [NO_SHAPE, run.summary.warning ?? PERFECT_SHAPE])
};

/* ---- Vibration ---- */

const frequenciesOf = ({ summary }: SolvedRun<ModalResultSummary>) => summary.modes.map(({ frequencyHz }) => frequencyHz);

/** How far a frequency lies from a band. Inside it, how far from its nearer end, below zero. */
export const distanceFromBand = (frequency: number, [from, to]: readonly [number, number]) => Math.max(from - frequency, frequency - to);

/** That distance in Hz, as the tables have it. */
export function awayFromBand(frequency: number, band: readonly [number, number]): string {
  const away = distanceFromBand(frequency, band);
  return away <= 0 ? "Inside" : formatResultNumber(Number(away.toPrecision(3)));
}

const vibration: AnalysisDefinition<ModalResultSummary> = {
  reads: isModalResultSummary,
  goals: {
    minFrequencyHz: {
      tolerance: CONVERGED_WITHIN.displacement,
      moment: () => ({ shape: 1 }),
      values: (run) => frequenciesOf(run).slice(0, 1),
      recorded: ({ frequenciesHz }) => frequenciesHz,
      text: hertz,
      say: ({ found, asked }) => `Lowest natural frequency ${found}, asked at least ${asked}.`
    },
    clearBandHz: {
      tolerance: CONVERGED_WITHIN.displacement,
      moment: (run, value) => ({ shape: frequenciesOf(run).indexOf(value) + 1 }),
      values: frequenciesOf,
      recorded: ({ frequenciesHz }) => frequenciesHz,
      text: hertz,
      say: ({ found, asked, value, verdict }, run) => {
        const [from, to] = run.goal.clearBandHz!;
        if (value >= from && value <= to) return `A natural frequency at ${found} lies between ${asked}.`;
        if (verdict !== "undecided") return `No natural frequency between ${asked}.`;
        return (frequenciesOf(run).at(-1) ?? 0) < to ? `None found between ${asked} so far.` : `The nearest natural frequency is ${found}, asked none between ${asked}.`;
      }
    }
  },
  checks: ({ summary, quality, goal, bucklingWasRun }) => {
    const found = shapesCheck(summary);
    const last = summary.modes.at(-1)?.frequencyHz ?? 0;
    const endsInBand = found.state === "ok" && goal.clearBandHz !== undefined && last < goal.clearBandHz[1];
    const ending = `${summary.modes.length === 1 ? "The one shape found is" : `The ${summary.modes.length} shapes found end`} at ${hertz(last)}. One further up can still lie in the band.`;
    const loads = "Pressing on a part lowers these frequencies, pulling on it raises them. Near the load at which it buckles, the lowest one goes to zero.";
    const mass = quality.find(({ id }) => id === "effective_mass");
    const directions = summary.massParticipation ? lowEffectiveMassDirections(summary.massParticipation) : [];
    return [
      endsInBand
        ? { ...found, state: "open", value: `End at ${hertz(last)}`, detail: ending, ...moreShapes(summary.requestedModeCount), touches: ["clearBandHz"], lowers: whenMet("undecided", undefined, moreShapes(summary.requestedModeCount).button) }
        : found,
      { id: "loads", state: bucklingWasRun ? "open" : "info", label: "Loads on the part", value: "Not included", detail: loads, ...(bucklingWasRun ? { lowers: whenMet("probably") } : {}) },
      ...(mass ? [{
        id: mass.id, state: "info" as const, label: "Mass the shapes move", value: mass.value,
        detail: `It does not matter for the frequencies.${directions.length ? ` A later frequency response along ${joinWords(directions)} needs more shapes.` : ""}`
      }] : [])
    ];
  },
  line: (run, { key, value, verdict }) => {
    if (key === "minFrequencyHz") return verdict === "no" ? "To raise it, stiffen the part where shape 1 moves." : null;
    const band = run.goal.clearBandHz!;
    if (verdict !== "no") return `The nearest is ${hertz(value)}, ${hertz(Number(distanceFromBand(value, band).toPrecision(3)))} away.`;
    const index = frequenciesOf(run).indexOf(value);
    const shares = run.summary.massParticipation?.modes[index]?.effectiveMassRatio;
    return shares && Math.max(...shares) < 0.01
      ? `Shape ${index + 1} moves almost none of the mass as a whole: shaking the support hardly stirs it, a force on the part still can.`
      : `Shape ${index + 1}. Something that shakes the part in this band can make it ring.`;
  },
  plain: (run) => {
    const [first] = frequenciesOf(run);
    if (first === undefined) return ["No natural frequency was found.", run.summary.warning ?? ""];
    return [`Lowest natural frequency ${hertz(first)}.`, `${counted(run.summary.modes.length, "shape")} found, up to ${hertz(frequenciesOf(run).at(-1)!)}.`];
  }
};

/* ---- Where the stress is ---- */

export const SINGULAR_PLACES = {
  corner: { name: "the sharp corner", rise: "What that corner reads grows with every finer mesh.", within: "Sharp inside corner" },
  held_edge: { name: "the edge of the support", rise: "What that edge reads grows with every finer mesh.", within: "Edge of the support" }
} as const;
type SingularPlace = keyof typeof SINGULAR_PLACES;

/** Where the stress of a run is highest, and what the part has away from corners and support edges. */
interface StressPlace {
  /** The place where the stress belongs to the mesh; absent where the highest stress is away from any, or where nobody knows. */
  at?: SingularPlace;
  /** Of the rest of the part, against yield; absent when the run does not tell it apart. */
  rest?: { stress: number; safetyFactor: number; place: AnswerPlace };
  place: AnswerPlace;
}

const caseOf = ({ variantId, caseName }: Pick<SolvedRun, "variantId" | "caseName">): AnswerPlace => (variantId ? { variantId, caseName } : {});

/** Leads to a place, where the run knows it. */
const show = (place: AnswerPlace): { button?: AnalysisButton } => (place.pointMm ? { button: { action: { id: "show_where", place }, label: "Show where" } } : {});

function stressPlace({ summary: { maxStress, safetyFactor, solveRecord }, variantId, caseName }: SolvedRun<StructuralResultSummary>): StressPlace {
  const { regions, peakSite, peakPointMm } = solveRecord?.stress ?? {};
  const factor = (region: StressRegion) => regions?.[region]?.safetyFactor ?? Number.POSITIVE_INFINITY;
  const at = regions
    ? factor("rest") <= Math.min(factor("corner"), factor("held_edge")) ? undefined : factor("corner") < factor("held_edge") ? "corner" as const : "held_edge" as const
    : peakSite === "support_edge" ? "held_edge" as const : peakSite === "inside_corner" ? "corner" as const : undefined;
  const pointMm = (at && regions?.[at]?.pointMm) ?? peakPointMm;
  const momentOf = (region: StressRegion) => (regions?.[region]?.timeSeconds === undefined ? {} : { timeSeconds: regions[region].timeSeconds });
  const inCase = caseOf({ variantId, caseName });
  const place: AnswerPlace = { ...inCase, ...(at ? { region: at } : {}), ...(pointMm ? { pointMm } : {}), ...momentOf(at ?? "rest") };
  return {
    ...(at ? { at } : {}),
    ...(regions?.rest?.safetyFactor !== undefined
      ? { rest: { stress: regions.rest.stress, safetyFactor: regions.rest.safetyFactor, place: { ...inCase, region: "rest", pointMm: regions.rest.pointMm, ...momentOf("rest") } } }
      : peakSite === "elsewhere" ? { rest: { stress: Math.abs(maxStress), safetyFactor, place } } : {}),
    place
  };
}

/** What a limit of strength is read from: `factor` is the one against yield there. */
function strengthSource({ factorBasis, worstMomentSeconds, summary }: SolvedRun<StructuralResultSummary>, place: AnswerPlace, factor: number): LimitSource {
  const value = factor * factorBasis;
  const { frequencyResponse } = summary;
  const timeSeconds = place.timeSeconds ?? worstMomentSeconds;
  return { key: "safetyFactor", value, found: factorText(value), place, ...(frequencyResponse ? { frequencyHz: frequencyResponse.peakFrequencyHz } : timeSeconds === undefined ? {} : { timeSeconds }) };
}

/** The factor that is held against the goal, and where and when it is: the lowest one, or that of the rest of the part where it misses the goal too. */
interface JudgedFactor {
  /** On the basis of the study; not a number where the strength is not known. */
  value: number;
  place: AnswerPlace;
  timeSeconds?: number;
  /** Where the lowest one is, if this is the one away from it. */
  awayFrom?: SingularPlace;
}

function judgedFactor(run: SolvedRun<StructuralResultSummary>): JudgedFactor {
  const { summary, factorBasis, goal, worstMomentSeconds } = run;
  const { at, rest, place } = stressPlace(run);
  const isRest = at !== undefined && rest !== undefined && rest.safetyFactor * factorBasis < (goal.safetyFactor ?? 0);
  const judged = isRest ? { value: rest.safetyFactor * factorBasis, place: rest.place, awayFrom: at } : { value: yieldFactorOf(summary) * factorBasis, place };
  const timeSeconds = judged.place.timeSeconds ?? worstMomentSeconds;
  return { ...judged, ...(timeSeconds === undefined ? {} : { timeSeconds }) };
}

const awayText = (at: SingularPlace | undefined) => (at ? ` away from ${SINGULAR_PLACES[at].name}` : "");
const notCounted = (at: SingularPlace | undefined) => (at ? `That does not even count ${SINGULAR_PLACES[at].name}.` : "");

/** The highest stress and lowest factor against yield, away from a corner or support edge where the run tells the rest apart. */
function strengthOf(run: SolvedRun<StructuralResultSummary>): { stress: number; safetyFactor: number; awayFrom?: SingularPlace } {
  const { at, rest } = stressPlace(run);
  return at && rest ? { ...rest, awayFrom: at } : { stress: Math.abs(run.summary.maxStress), safetyFactor: yieldFactorOf(run.summary) };
}

/** Yielding of an elastic run at a place whose stress has no value of its own, or at one that is not known. */
function yieldsAtOpenPlace(run: SolvedRun<StructuralResultSummary>, { at, rest, place }: StressPlace, where: string): HardLimit {
  const found = { kind: "undecided" as const, source: strengthSource(run, place, yieldFactorOf(run.summary)), ...show(place) };
  if (!at) return { ...found, sentence: `The material yields${where}.`, line: "Where it yields is not known. At a sharp corner or the edge of a support the stress grows with every finer mesh." };
  const { name, rise } = SINGULAR_PLACES[at];
  return { ...found, sentence: `The material yields${where} at ${name}.`, line: `${rise} ${rest ? "The rest of the part holds." : "What the rest of the part has is not known."}` };
}

/** `metThere` is what a goal gets that is met at a place where a finer mesh reads more. */
function placeCheck(run: SolvedRun<StructuralResultSummary>, metThere: Lowering["to"]): DefinedCheck {
  const { summary, unitSystem, factorBasis } = run;
  const { at, rest, place } = stressPlace(run);
  const { button } = show(place);
  const base = { id: "peak_location", label: "Place of the highest stress", ...(button ? { button } : {}), touches: ["safetyFactor"] as const };
  const restText = rest ? `Away from it the highest stress is ${formatStress(rest.stress, summary.maxStressUnits, unitSystem)}, safety factor ${factorText(rest.safetyFactor * factorBasis)}.` : "What the rest of the part has is not known.";
  if (!at && rest) return { ...base, state: "ok", value: "Away from sharp corners", detail: "Not at a support edge or a sharp inside corner, so it can settle as the mesh is refined." };
  return {
    ...base,
    state: "info",
    value: at ? SINGULAR_PLACES[at].within : "Not known",
    detail: at ? `It sits at ${SINGULAR_PLACES[at].name}, where every finer mesh reads more. ${restText}` : "At a sharp corner or the edge of a support the stress grows with every finer mesh. This run does not say whether the highest one sits there.",
    lowers: ({ met, value, limit }) => {
      if (met) return at && value < AMPLE_ROOM * limit ? { to: metThere, text: `The highest stress sits at ${SINGULAR_PLACES[at].name}. ${SINGULAR_PLACES[at].rise}`, buttons: metThere === "undecided" && button ? [button] : [] } : null;
      if (rest && rest.safetyFactor * factorBasis < limit) return null;
      if (!at) return { to: "undecided", text: "Where the highest stress sits is not known, and at a sharp corner or the edge of a support it grows with every finer mesh.", ...(button ? { buttons: [button] } : {}) };
      const { name, rise } = SINGULAR_PLACES[at];
      const text = rest
        ? `Only ${name} misses it, and ${lowerFirst(rise).replace(/\.$/, "")}. The rest has ${factorText(rest.safetyFactor * factorBasis)}.`
        : `The highest stress sits at ${name}. ${rise} What the rest of the part has is not known.`;
      return { to: "undecided", text, ...(button ? { buttons: [button] } : {}) };
    }
  };
}

const movementGoal = (say: GoalDefinition<StructuralResultSummary>["say"], moment?: GoalDefinition<StructuralResultSummary>["moment"]): GoalDefinition<StructuralResultSummary> => ({
  tolerance: CONVERGED_WITHIN.displacement,
  values: ({ summary }) => [movementMm(summary)],
  recorded: (record) => figureOf(record, "displacement", (maxDisplacement, maxDisplacementUnits) => movementMm({ maxDisplacement, maxDisplacementUnits })),
  text: (value, unitSystem) => formatLength(value, "mm", unitSystem),
  ...(moment ? { moment } : {}),
  say
});

const movementText = ({ summary, unitSystem }: SolvedRun<StructuralResultSummary>) => formatLength(movementMm(summary), "mm", unitSystem);

const furthestOf = (runs: readonly SolvedRun<StructuralResultSummary>[]) => runs.reduce((most, run) => (movementMm(run.summary) > movementMm(most.summary) ? run : most));

/** The solver's factor against yield; zero stands for a part without stress. */
const yieldFactorOf = ({ maxStress, safetyFactor }: StructuralResultSummary) => (maxStress === 0 ? Number.POSITIVE_INFINITY : safetyFactor > 0 ? safetyFactor : Number.NaN);

const NO_STRENGTH: [string, string] = ["No safety factor was found.", "The strength of the material is not known."];
const known = (value: number) => (Number.isNaN(value) ? [] : [value]);

const factorGoal = (say: GoalDefinition<StructuralResultSummary>["say"], yields?: (run: SolvedRun<StructuralResultSummary>) => boolean): GoalDefinition<StructuralResultSummary> => ({
  tolerance: CONVERGED_WITHIN.peak_stress,
  // At the yield strength the stress stops rising, so its factor measures nothing any more.
  values: (run) => (yields?.(run) ? [0] : known(judgedFactor(run).value)),
  recorded: (record, run) => figureOf(record, judgedFactor(run).awayFrom ? "rest_safety_factor" : "safety_factor", (factor) => factor * run.factorBasis),
  missing: NO_STRENGTH,
  place: (run) => (yields?.(run) ? caseOf(run) : judgedFactor(run).place),
  moment: (run) => {
    const { timeSeconds } = judgedFactor(run);
    return timeSeconds === undefined ? {} : { timeSeconds };
  },
  ...(yields ? { instead: (run) => (yields(run) ? "Yields" : null), isUnsettled: yields } : {}),
  text: factorText,
  say
});

/* ---- Frequency response ---- */

interface UsedDamping {
  ratio: number;
  /** Known for this part, so nothing hangs on a guess. */
  isMeasured: boolean;
}

/** A study may say another damping by now than the run used. */
function usedDamping(study: Study, ratio: number): UsedDamping {
  const settings = study.type === "harmonic_response" || study.type === "dynamic_structural" ? study.solverSettings : undefined;
  return { ratio, isMeasured: settings?.dampingMeasured === true && settings.dampingRatio === ratio };
}

const STARTING_DAMPING = STUDY_TYPES.harmonic_response.defaultSettings().dampingRatio;
/** Whoever has typed another damping is asked where it comes from, not for a number once more. */
const assumedText = (ratio: number) => (ratio === STARTING_DAMPING ? `The ${percent(ratio)} is an assumption.` : `If the ${percent(ratio)} was measured on the part, tick that in Solver settings.`);
const dampingButton = (ratio = STARTING_DAMPING): AnalysisButton => (ratio === STARTING_DAMPING
  ? { action: { id: "edit_setting", key: "dampingRatio" }, label: "Enter the damping" }
  : { action: { id: "edit_setting", key: "dampingMeasured" }, label: "Go to that setting" });

const dampingValue = ({ ratio, isMeasured }: UsedDamping) => `${percent(ratio)}, ${isMeasured ? "measured" : "assumed"}`;

function responseOf({ summary, study }: SolvedRun<StructuralResultSummary>) {
  const response = summary.frequencyResponse!;
  const { peakFrequencyHz, minimumHz, maximumHz, modeFrequenciesHz, dampingRatio } = response;
  const distanceTo = (frequency: number) => Math.abs(1 - (peakFrequencyHz / frequency) ** 2);
  const [natural = Number.POSITIVE_INFINITY] = [...modeFrequenciesHz].sort((left, right) => distanceTo(left) - distanceTo(right));
  const nearest = peakFrequencyHz / natural;
  return {
    ...response,
    damping: usedDamping(study, dampingRatio),
    /**
     * The damping at which the part swings `share` times as far as now, or zero where
     * less than none would do. Taken from the shape nearest in frequency alone, which
     * is an approximation: within 1% for ranges that end 1% to 5% before it.
     */
    dampingFor: (share: number) => {
      // With less damping the largest swing moves onto the natural frequency, where the range reaches it.
      if (share >= 1 && natural >= minimumHz && natural <= maximumHz) return dampingRatio * Math.sqrt(1 - dampingRatio ** 2) / share;
      const stiff = (1 - nearest ** 2) ** 2;
      const needed = (stiff + (2 * dampingRatio * nearest) ** 2) / share ** 2 - stiff;
      return needed <= 0 ? 0 : nearest ? Math.sqrt(needed) / (2 * nearest) : Number.POSITIVE_INFINITY;
    }
  };
}

const usualMost = percent(USUAL_DAMPING.most);

/** Why no usual damping turns a miss, of a goal that allows `share` of the swing. */
function dampingCannotHelp(run: SolvedRun<StructuralResultSummary>, share: number): string {
  const { damping: { ratio, isMeasured }, dampingFor } = responseOf(run);
  if (isMeasured) return `That is with the measured damping of ${percent(ratio)}.`;
  if (ratio >= USUAL_DAMPING.most) return `That is with ${percent(ratio)} damping, which is assumed.`;
  if (dampingFor(0.9) > USUAL_DAMPING.most) return "It is not at a natural frequency, so damping changes little there.";
  return `It would take ${percent(roundedUp(dampingFor(share)))} damping. One metal part has ${usualMost} at most.`;
}

const frequencyResponse: AnalysisDefinition<StructuralResultSummary> = {
  reads: (summary) => isStructuralResultSummary(summary) && summary.frequencyResponse !== undefined,
  goals: {
    maxDisplacementMm: movementGoal(({ found, asked }, run) => `Moves ${found} at ${hertz(responseOf(run).peakFrequencyHz)}, asked at most ${asked}.`, (run) => ({ frequencyHz: responseOf(run).peakFrequencyHz }))
  },
  // Stress is known at one frequency only, so strength speaks where the part yields and never says that it holds.
  hardLimit: (run) => {
    if (!(yieldFactorOf(run.summary) < 1)) return null;
    const { damping: { ratio, isMeasured }, peakFrequencyHz, dampingFor } = responseOf(run);
    const place = stressPlace(run);
    const where = ` at ${hertz(peakFrequencyHz)}`;
    if (!place.rest || place.rest.safetyFactor >= 1) return yieldsAtOpenPlace(run, place, `${where}${place.at ? "," : ""}`);
    const { safetyFactor, place: point } = place.rest;
    const source = strengthSource(run, point, safetyFactor);
    const needed = dampingFor(safetyFactor);
    if (isMeasured || needed > USUAL_DAMPING.most) return { kind: "no", fails: "Yields", sentence: `The material yields${where}, at ${ofTheLoad(safetyFactor)} of this load.`, line: dampingCannotHelp(run, safetyFactor), source, ...show(point) };
    return {
      kind: "undecided", source,
      sentence: `With ${percent(ratio)} damping the material yields${where}.`,
      line: `With ${percent(roundedUp(needed))} or more it does not. ${assumedText(ratio)}`,
      button: dampingButton(ratio)
    };
  },
  checks: (run) => {
    const { damping, peakFrequencyHz, minimumHz, maximumHz, modeFrequenciesHz, warning, dampingFor } = responseOf(run);
    const { ratio, isMeasured } = damping;
    const isOpenEnded = run.quality.some(({ id, status }) => id === "peak_in_sweep" && status !== "pass");
    const isAtStart = isOpenEnded && peakFrequencyHz < (minimumHz + maximumHz) / 2;
    const widen: AnalysisButton = { action: { id: "edit_setting", key: isAtStart ? "minimumFrequency" : "maximumFrequency" }, label: "Widen the range" };
    const others = modeFrequenciesHz
      .filter((frequency) => frequency >= minimumHz && frequency <= maximumHz)
      .filter((frequency, index, all) => [peakFrequencyHz, ...all.slice(0, index)].every((earlier) => Math.abs(frequency - earlier) > SAME_FREQUENCY * frequency));
    return [
      {
        id: "damping",
        state: isMeasured ? "ok" : "assumed",
        label: "Damping",
        value: dampingValue(damping),
        detail: `At a natural frequency the swing halves when the damping doubles.${isMeasured ? "" : ` One metal part has about ${percent(USUAL_DAMPING.least)} to ${usualMost}. Nothing in the file says that this was measured.`}`,
        ...(isMeasured ? {} : {
          button: dampingButton(ratio),
          lowers: ({ met, value, limit }: HeldValue): Lowering | null => {
            const turn = dampingFor(limit / value);
            if (!met && turn > USUAL_DAMPING.most) return null;
            const text = met
              ? turn > USUAL_DAMPING.least
                ? `It holds as long as the damping is above ${percent(turningValue(turn, ratio))}. ${assumedText(ratio)}`
                : `It holds with as little as ${percent(USUAL_DAMPING.least)} damping, but the damping was not measured.`
              : `With ${percent(roundedUp(turn))} damping or more it would hold. ${assumedText(ratio)}`;
            return { to: met && turn <= USUAL_DAMPING.least ? "probably" : "undecided", text, buttons: [dampingButton(ratio)] };
          }
        })
      },
      isOpenEnded
        ? {
          id: "peak_in_sweep", state: "open", label: "Largest swing inside the range", value: isAtStart ? "At its start" : "At its end", button: widen,
          detail: isAtStart ? "The largest swing sits at the start of the range. It can be larger below it." : "The largest swing sits at the end of the range. It can be larger beyond it.",
          lowers: whenMet("undecided", undefined, widen)
        }
        : { id: "peak_in_sweep", state: "ok", label: "Largest swing inside the range", value: hertz(peakFrequencyHz), detail: "The range has points at every natural frequency in it, so no peak falls between two of them." },
      ...(warning ? [{ id: "range", state: "open" as const, label: "Natural frequencies used", value: "Not all", detail: warning, button: { action: { id: "edit_setting" as const, key: "maximumFrequency" as const }, label: "Change the range" }, lowers: whenMet("probably") }] : []),
      ...(others.length ? [{
        id: "others", state: "open" as const, label: "Stress at the other natural frequencies", value: "Not looked at", touches: [],
        detail: `Stress is worked out only at the frequency of the largest movement. It can be higher at ${joinWords(others.slice(0, 2).map((frequency) => formatResultNumber(frequency)), "or")} Hz, so no goal for strength is offered here.`
      }] : []),
      placeCheck(run, "probably")
    ];
  },
  line: (run, { value, verdict }) => (verdict === "no" ? dampingCannotHelp(run, run.goal.maxDisplacementMm! / value) : null),
  plain: (run) => {
    const { peakFrequencyHz, damping: { ratio, isMeasured } } = responseOf(run);
    return [`Moves most at ${hertz(peakFrequencyHz)}, by ${movementText(run)}.`, `That is with ${percent(ratio)} damping, which is ${isMeasured ? "measured" : "assumed"}.`];
  }
};

/* ---- Load over time ---- */

/** How high the first swing after a sudden load goes, against the movement it settles at. */
const overshoot = (damping: number) => 1 + Math.exp(-Math.PI * damping);

function motionOf(run: SolvedRun<StructuralResultSummary>) {
  const { summary, study, isCurrent } = run;
  const transient = summary.transient!;
  const { startTime, endTime, timeStep, outputInterval, peakDisplacementTimeSeconds, dampingRatio, loadProfile } = transient;
  const settings = isCurrent && study.type === "dynamic_structural" ? study.solverSettings : undefined;
  const frequency = summary.solveRecord?.fundamentalFrequencyHz;
  const swingsUntil = (time: number | undefined) => (frequency === undefined || time === undefined ? undefined : (time - startTime) * frequency);
  const mesh = summary.solveRecord?.mesh;
  const profile = loadProfile ?? summary.provenance?.loadProfile ?? settings?.loadProfile;
  const calculatedSwings = swingsUntil(endTime);
  const finest = mesh ? shortestOutputInterval(Math.min(transientFrameBudget(mesh, BROWSER_SOLVE_LIMITS.transientFieldBytes), BROWSER_SOLVE_LIMITS.maxFrames), transient) : timeStep;
  return {
    ...transient,
    damping: dampingRatio === undefined ? undefined : usedDamping(study, dampingRatio),
    /** Natural swings up to the largest movement, and up to the moment the strength is judged at. */
    swings: { maxDisplacementMm: swingsUntil(peakDisplacementTimeSeconds), safetyFactor: swingsUntil(judgedFactor(run).timeSeconds) },
    swingsUntil,
    calculatedSwings,
    frequency,
    isSudden: profile === "step",
    /** Full only at the end of the run, so that is where the most is expected. */
    isRamp: profile === "ramp" || profile === "quasi_static" || profile === "quasiStatic",
    /** Spread over so many swings that the part follows it almost as it would a load that stays. */
    isSlow: profile !== undefined && profile !== "step" && (calculatedSwings ?? 0) >= SLOW_LOAD_PERIODS,
    // The largest movement is that of all steps, also where few of them are saved.
    isStillGrowing: peakDisplacementTimeSeconds >= endTime - timeStep - 1e-9,
    knowsEveryStep: transient.peakStressTimeSeconds !== undefined || outputInterval <= timeStep * (1 + 1e-9),
    /** The shortest interval between saved moments that fits in memory. */
    finest: Math.max(finest, timeStep)
  };
}

/** Half a swing, and some more: the first peak comes a little later where several shapes swing together. */
const FIRST_SWING = 0.6;

type Motion = ReturnType<typeof motionOf>;
type MotionKey = keyof Motion["swings"];

const isFirstSwing = ({ isSudden }: Motion, swings = Number.POSITIVE_INFINITY) => isSudden && swings <= FIRST_SWING;

/** About how much another damping changes a movement or stress after so many swings: how far it goes without any, and what is left of it with the most a metal part has. */
function dampingRange(motion: Motion, swings: number | undefined): { most: number; least: number } {
  const ratio = motion.damping?.ratio ?? 0;
  // Under a load that comes on evenly a part swings about where it would rest, by at most one part in 2π times the swings of the run.
  if (motion.isRamp && motion.calculatedSwings) {
    const off = Math.min(1 / (2 * Math.PI * motion.calculatedSwings), 0.9);
    return { most: (1 + off) / (1 - off), least: (1 - off) / (1 + off) };
  }
  if (isFirstSwing(motion, swings)) return { most: SEVERAL_SHAPES * 2 / overshoot(ratio), least: Math.min(1, overshoot(USUAL_DAMPING.most) / overshoot(ratio)) };
  // An estimate: the part that swings dies away with every swing, and the part that stays does not, so about this much can come or go.
  const passed = swings ?? motion.swings.maxDisplacementMm ?? 1;
  return { most: Math.exp(2 * Math.PI * ratio * passed), least: Math.exp(-2 * Math.PI * Math.max(USUAL_DAMPING.most - ratio, 0) * passed) };
}

const assumedDamping = ({ damping }: Motion) => (damping ? assumedText(damping.ratio) : "The damping is an assumption.");

function dampingOverTime(motion: Motion): DefinedCheck {
  const { damping, isStillGrowing, isRamp, isSlow } = motion;
  if (damping?.isMeasured) return { id: "damping", state: "ok", label: "Damping", value: dampingValue(damping), detail: "It sets how fast the swing dies away." };
  // Any damping holds what none at all holds, and the end of the run speaks for a movement that has not turned back.
  const cannotTakeAway = damping?.ratio === 0 || (isStillGrowing && !isRamp);
  const assumption = assumedDamping(motion);
  return {
    id: "damping",
    state: cannotTakeAway || (isRamp && isSlow) ? "info" : "assumed",
    loweredState: "assumed",
    label: "Damping",
    value: damping ? dampingValue(damping) : "Assumed",
    detail: isRamp && isSlow ? "The load comes on so slowly that the part hardly swings, so damping changes little." : "It sets how fast the swing dies away, so later swings depend on it.",
    button: dampingButton(motion.damping?.ratio),
    lowers: ({ key, met, value, limit }) => {
      const { most, least } = dampingRange(motion, motion.swings[key as MotionKey]);
      /** What the goal allows, against what the run gives. */
      const share = key === "safetyFactor" ? value / limit : limit / value;
      if (!met) return share >= least ? { to: "undecided", text: `Damping can change this. ${assumption}` } : null;
      if (cannotTakeAway) return null;
      if (share < most) return { to: "undecided", text: `With less damping it could miss. ${assumption}` };
      return isRamp && isSlow ? null : { to: "probably", text: `The ${damping ? `${percent(damping.ratio)} ` : ""}damping is an assumption, and ${isRamp ? "how far the part swings depends" : "later swings depend"} on it.` };
    }
  };
}

/** Whether the calculated time shows the largest swing. */
function lateCheck({ startTime, endTime, frequency, calculatedSwings, isStillGrowing, isSudden, isRamp, peakDisplacementTimeSeconds }: Motion): DefinedCheck {
  const base = { id: "late", label: "Largest swing before the end" };
  if (isRamp) return { ...base, state: "info", label: "After the end", value: "Not computed", detail: "The load is full at the end; what comes after is not computed." };
  const isCut = isSudden && !(calculatedSwings !== undefined && calculatedSwings >= SEVERAL_SWINGS - 1e-6);
  const value = `${formatResultNumber(peakDisplacementTimeSeconds)} of ${seconds(endTime)}`;
  if (!isStillGrowing && !isCut) return { ...base, state: "ok", value, detail: "Within the calculated time the movement turned back and did not go as far again." };
  // Every other load is stretched to the end time, so that a longer run would be about another load.
  if (!isSudden) return { ...base, state: "open", value: "Still growing", detail: "The movement is still growing at the last moment, and what comes after is not computed.", lowers: whenMet("undecided") };
  const wanted = Math.max(2 * (endTime - startTime), frequency ? SEVERAL_SWINGS / frequency : 0);
  const until = Math.min(roundedUp(startTime + wanted), BROWSER_SOLVE_LIMITS.endTimeSeconds);
  const longer = until > endTime ? { button: runWith({ endTime: until }, `Run to ${seconds(until)}`) } : {};
  if (isStillGrowing) return { ...base, state: "open", value: "Still growing", detail: "The movement is still growing at the last moment.", ...longer, lowers: whenMet("undecided", undefined, longer.button) };
  const covered = calculatedSwings === undefined ? "How many swings the calculated time covers is not known." : `The calculated time is ${formatResultNumber(Number(calculatedSwings.toPrecision(2)))} times as long as one swing.`;
  return { ...base, state: "open", value, detail: `${covered} The load stays on, and a later swing can go further.`, ...longer, lowers: whenMet("probably", undefined, longer.button) };
}

/** Aims a little below the longest step that would do, because the next run gives a slightly other value. */
const STEP_MARGIN = 0.9;

/** A step that is long against one swing moves every value a little, on every mesh alike. */
function timeStepCheck({ startTime, endTime, timeStep, frequency = 0, isSlow }: Motion, { status, value, detail }: QualityLine): DefinedCheck {
  const twentieths = STEPS_PER_PERIOD.pass * timeStep * frequency;
  // Under a slow load there is hardly a swing to follow.
  const room = isSlow ? 0 : TIME_STEP_ROOM * twentieths ** 2;
  /** One run with the step that is short enough, for a value that is this share away from the goal. */
  const shorter = (distance = 1): AnalysisButton[] => {
    const step = roundedDown(timeStep / twentieths * Math.min(1, STEP_MARGIN * Math.sqrt(distance / TIME_STEP_ROOM)));
    return step < timeStep && step >= BROWSER_SOLVE_LIMITS.minTimeStepSeconds && (endTime - startTime) / step <= BROWSER_SOLVE_LIMITS.maxTimeSteps
      ? [runWith({ timeStep: step }, `Run with steps of ${seconds(step)}`)]
      : [];
  };
  return {
    id: "time_step", state: status === "pass" ? "ok" : "open", label: "Steps in one swing", value, detail,
    lowers: ({ met, value: found, limit }) => {
      const distance = Math.abs(found - limit) / found;
      if (distance <= room) {
        return {
          to: "undecided", buttons: shorter(distance),
          text: status === "pass" ? "It is too close to the goal: a shorter time step could still change the word." : `With ${value} steps in one swing the calculation can be off by more than what is left to the goal.`
        };
      }
      return met && status !== "pass" ? { to: status === "concern" ? "undecided" : "probably", buttons: shorter() } : null;
    }
  };
}

/** Runs of earlier versions looked at the stress of the saved moments only. */
const atWorst = ({ transient }: StructuralResultSummary) => (transient?.peakStressTimeSeconds === undefined ? "at the worst saved moment" : "at the worst moment");

const loadOverTime: AnalysisDefinition<StructuralResultSummary> = {
  reads: (summary) => isStructuralResultSummary(summary) && summary.transient !== undefined,
  goals: {
    safetyFactor: factorGoal(({ found, asked }, run) => {
      const { timeSeconds, awayFrom } = judgedFactor(run);
      return `Safety factor ${found}${awayText(awayFrom)}${forCase(run.caseName)} ${atWorst(run.summary)}, ${timeSeconds === undefined ? "" : `${seconds(timeSeconds)}, `}asked ${asked}.`;
    }),
    maxDisplacementMm: movementGoal(({ found, asked }, run) => `Moves ${found}${forCase(run.caseName)} at ${seconds(motionOf(run).peakDisplacementTimeSeconds)}, asked at most ${asked}.`, ({ summary }) => ({ timeSeconds: summary.transient!.peakDisplacementTimeSeconds }))
  },
  hardLimit: (run) => {
    if (!(yieldFactorOf(run.summary) < 1)) return null;
    const place = stressPlace(run);
    if (!place.rest || place.rest.safetyFactor >= 1) return yieldsAtOpenPlace(run, place, forCase(run.caseName));
    const motion = motionOf(run);
    const { at, rest: { safetyFactor, place: point } } = place;
    const source = strengthSource(run, point, safetyFactor);
    const yields = `The material yields under this load${forCase(run.caseName)}, at ${ofTheLoad(safetyFactor)} of it.`;
    if (!motion.damping?.isMeasured && safetyFactor / dampingRange(motion, motion.swingsUntil(source.timeSeconds)).least >= 1) return { kind: "undecided", source, sentence: yields, line: `Damping can change this. ${assumedDamping(motion)}`, button: dampingButton(motion.damping?.ratio) };
    return { kind: "no", fails: "Yields", source, sentence: yields, line: `This is away from ${at ? SINGULAR_PLACES[at].name : "sharp corners and the edge of the support"}, ${point.timeSeconds === undefined ? atWorst(run.summary) : `at ${seconds(point.timeSeconds)}`}.`, ...show(point) };
  },
  checks: (run) => {
    const motion = motionOf(run);
    const { startTime, endTime, timeStep, outputInterval, frameCount, finest } = motion;
    const save = finest < outputInterval * (1 - 1e-9) ? { button: runWith({ outputInterval: finest }, `Save every ${seconds(finest)} and run`) } : {};
    return [
      ...(motion.knowsEveryStep ? [] : [{
        id: "between", state: "open" as const, label: "Stress between saved moments", value: "Not looked at", ...save, touches: ["safetyFactor"] as const,
        detail: `Stress is kept at ${counted(frameCount, "saved moment")}; the calculation took ${count(Math.round((endTime - startTime) / timeStep))} steps.${save.button ? "" : " More moments do not fit in memory with this mesh."}`,
        lowers: ({ met, value, limit }: HeldValue): Lowering | null => (met ? {
          to: value * (1 - UNSAVED_STRESS_MARGIN) < limit ? "undecided" : "probably",
          text: `Stress is looked at in ${counted(frameCount, "saved moment")} only. Between them it can be higher.`,
          ...(save.button ? { buttons: [save.button] } : {})
        } : null)
      }]),
      placeCheck(run, "probably"),
      dampingOverTime(motion),
      lateCheck(motion),
      ...run.quality.filter(({ id }) => id === "time_step").map((line) => timeStepCheck(motion, line))
    ];
  },
  line: (run, { key, verdict }) => {
    const motion = motionOf(run);
    if (verdict !== "no") return null;
    return sentences(
      isFirstSwing(motion, motion.swings[key as MotionKey]) ? "That is the first swing after the load starts." : "",
      key === "safetyFactor" ? notCounted(judgedFactor(run).awayFrom) : ""
    ) || null;
  },
  plain: (run, runs = [run]) => {
    const furthest = furthestOf(runs);
    const { summary, factorBasis, unitSystem, caseName, stress, safetyFactor, awayFrom } = runs.map((item) => ({ ...item, ...strengthOf(item) })).reduce((weakest, item) => (item.safetyFactor < weakest.safetyFactor ? item : weakest));
    return [
      `Moves up to ${movementText(furthest)}${forCase(furthest.caseName)}, at ${seconds(motionOf(furthest).peakDisplacementTimeSeconds)}.`,
      `Stress up to ${formatStress(stress, summary.maxStressUnits, unitSystem)} and safety factor ${factorText(safetyFactor * factorBasis)}${awayText(awayFrom)}${forCase(caseName)} ${atWorst(summary)}.`
    ];
  }
};

/* ---- Yielding ---- */

/** A stress this close to the strength counts as yielding: rounding leaves it a little to either side. */
const AT_YIELD = 0.9999;

/** The permanent strain that is held against the goal: the largest one, or that of the rest of the part where it misses the goal too. */
export function judgedStrain(run: Pick<SolvedRun<StructuralResultSummary>, "summary" | "goal" | "variantId" | "caseName">) {
  const { summary, goal } = run;
  const { plasticity, loadStepHistory } = summary.nonlinear!;
  const peaks = summary.solveRecord?.plasticStrain;
  const placeOf = (region: StressRegion | undefined): AnswerPlace => ({ ...caseOf(run), ...(region ? { region, pointMm: peaks![region]!.pointMm } : {}), quantity: { resultMode: "plastic_strain" } });
  const strainIn = (region: StressRegion) => peaks?.[region]?.strain ?? 0;
  /** Where the largest is, if there is any; runs of earlier versions do not say. */
  const region = (["rest", "corner", "held_edge"] as const).filter(strainIn).sort((left, right) => strainIn(right) - strainIn(left))[0];
  const at = region === "rest" ? undefined : region;
  const isRest = at !== undefined && strainIn("rest") > (goal.maxPlasticStrain ?? Number.POSITIVE_INFINITY);
  return {
    region, at, isRest,
    largestPlace: placeOf(region),
    place: placeOf(isRest ? "rest" : region),
    value: isRest ? strainIn("rest") : plasticity!.maxPlasticStrain,
    ofRest: peaks?.rest?.strain,
    /** After each load step. */
    steps: isRest ? peaks!.restSteps : loadStepHistory?.map(({ maxPlasticStrain = 0 }) => maxPlasticStrain)
  };
}

/** At which share of the load a value that grows with it passes a limit, or an empty text where the run does not say. */
export function passesBetween(steps: readonly { loadFraction: number }[] | undefined, values: readonly number[] | undefined, limit: number, limitText: string): string {
  const step = steps && values ? values.findIndex((value) => value > limit) : -1;
  if (step < 0 || (step === 0 && steps![0]!.loadFraction >= 1)) return "";
  const upTo = percent(steps![step]!.loadFraction);
  return `It passes ${limitText} ${step ? `between ${percent(steps![step - 1]!.loadFraction)} and ${upTo}` : `within the first ${upTo}`} of the load.`;
}

function plasticityOf(run: SolvedRun<StructuralResultSummary>) {
  const { summary } = run;
  const { loadFraction, loadSteps, loadStepHistory, plasticity } = summary.nonlinear!;
  const { maxPlasticStrain, yieldedElements, elementCount } = plasticity!;
  const strain = judgedStrain(run);
  const regions = summary.solveRecord?.stress?.regions;
  const reaches = (region: StressRegion, limit: number) => (regions?.[region]?.safetyFactor ?? Number.POSITIVE_INFINITY) < limit;
  return {
    loadFraction,
    loadSteps,
    givesWay: givesWayAt(summary),
    maxPlasticStrain,
    yields: yieldedElements > 0,
    yieldedText: `${count(yieldedElements)} of ${count(elementCount)} elements`,
    /** The places, whose stress belongs to the mesh, that yield; the rest of the part is told apart from them. */
    openPlaces: (["corner", "held_edge"] as const).filter((region) => reaches(region, 2 - AT_YIELD)),
    restYields: regions ? reaches("rest", 2 - AT_YIELD) : undefined,
    isStretched: maxPlasticStrain > LARGEST_FOLLOWED_STRAIN,
    strain,
    /** Where the judged strain passes a limit. */
    passes: (limit: number) => passesBetween(loadStepHistory, strain.steps, limit, percent(limit))
  };
}

/** What of the load a run that does not reach all of it carries. */
function carriedText({ loadFraction, givesWay }: Pick<ReturnType<typeof plasticityOf>, "loadFraction" | "givesWay">): string {
  if (!givesWay) return `Up to ${formatLoadReached(loadFraction)}`;
  const less = `ess than ${givesWay.at < 1 ? formatLoadReached(givesWay.at) : percent(1)}`;
  return givesWay.after === undefined ? `L${less}` : `At least ${formatLoadReached(givesWay.after)}, l${less}`;
}

const placeNames = (places: readonly SingularPlace[], conjunction?: "or") => joinWords(places.map((place) => SINGULAR_PLACES[place].name), conjunction);

const STRETCHED = "It stretches more than this calculation can follow";
const PAST_YIELDING = `${STRETCHED}, so the numbers past yielding do not hold.`;

function yieldsWhere({ yields, restYields, openPlaces, yieldedText }: ReturnType<typeof plasticityOf>): { value: string; reason: string } {
  if (!yields) return { value: "Nowhere", reason: "" };
  if (restYields) return { value: openPlaces.includes("corner") ? "Away from the corner too" : "Away from sharp corners", reason: "" };
  if (restYields === undefined || !openPlaces.length) return { value: "Not known", reason: `${yieldedText} yield, and where they are is not known. What a sharp corner or the edge of a support reads depends on the mesh.` };
  const names = placeNames(openPlaces);
  const reads = openPlaces.includes("corner") ? "What a sharp corner reads depends on the mesh." : "What that edge reads depends on the mesh.";
  return { value: openPlaces.length > 1 ? "Sharp corner and edge of the support only" : `${SINGULAR_PLACES[openPlaces[0]!].within} only`, reason: `Only ${names} ${openPlaces.length > 1 ? "yield" : "yields"}, ${yieldedText}. ${reads}` };
}

/** Why no strain on this mesh does not mean none on a finer one. */
function nearYield(run: SolvedRun<StructuralResultSummary>): string | null {
  const { at, rest } = stressPlace(run);
  if (rest && rest.safetyFactor < 1 + CONVERGED_WITHIN.peak_stress) return "Nothing yields on this mesh, but the stress is only just below that. A finer mesh can read more.";
  if ((rest && !at) || !(yieldFactorOf(run.summary) < NEAR_YIELD)) return null;
  return at
    ? `Nothing yields on this mesh, but ${SINGULAR_PLACES[at].name} is close to it. ${SINGULAR_PLACES[at].rise}`
    : "Nothing yields on this mesh, but one place is close to it, and where that is is not known. At a sharp corner or the edge of a support the stress grows with every finer mesh.";
}

/** Forces that grow in proportion go on moving a part that moved further for its load with every step. */
function keepsMoving({ summary, study }: SolvedRun<StructuralResultSummary>): boolean {
  const steps = summary.nonlinear!.loadStepHistory ?? [];
  const perLoad = steps.map(({ maxDisplacement, loadFraction }) => maxDisplacement / loadFraction);
  return steps.length > 1 && !drivenByImposedMotion(study) && study.loads.every(({ type }) => type !== "temperature")
    && perLoad.every((value, index) => index === 0 || value >= perLoad[index - 1]! * (1 - 1e-3));
}

/** Of a run that stopped early, the share of the load its values are from. */
const stoppedAt = ({ summary }: SolvedRun<StructuralResultSummary>) => (summary.nonlinear!.loadFraction < 1 ? { loadFraction: summary.nonlinear!.loadFraction } : {});

const yielding: AnalysisDefinition<StructuralResultSummary> = {
  // While nothing yields, the run is the elastic one, whose strength `answerFor` judges with all its open places.
  reads: (summary, study) => {
    const { loadFraction = 1, plasticity } = (isStructuralResultSummary(summary) && summary.nonlinear) || {};
    return plasticity !== undefined && (plasticity.yieldedElements > 0 || loadFraction < 1 || (study.type === "static_stress" && study.goal?.maxPlasticStrain !== undefined));
  },
  goals: {
    maxDisplacementMm: {
      ...movementGoal(({ found, asked }, { caseName, summary }) => {
        const { loadFraction } = summary.nonlinear!;
        return loadFraction < 1
          ? `Moves ${found}${forCase(caseName)} at ${formatLoadReached(loadFraction)} of the load already, asked at most ${asked}.`
          : `Carries the whole load${forCase(caseName)} and moves ${found}, asked at most ${asked}.`;
      }, stoppedAt),
      staysMissed: keepsMoving
    },
    maxPlasticStrain: {
      tolerance: CONVERGED_WITHIN.peak_stress,
      values: (run) => [judgedStrain(run).value],
      recorded: (record, run) => figureOf(record, judgedStrain(run).isRest ? "rest_plastic_strain" : "plastic_strain"),
      place: (run) => judgedStrain(run).place,
      isUnsettled: (run) => plasticityOf(run).yields && judgedStrain(run).place.region !== "rest",
      // Permanent strain adds up and never goes back. What a corner reads belongs to the mesh.
      staysMissed: (run) => judgedStrain(run).place.region === "rest",
      moment: stoppedAt,
      text: percent,
      say: ({ found, asked }, run) => {
        const { isStretched, loadFraction, strain: { at, isRest } } = plasticityOf(run);
        const away = isRest ? awayText(at) : "";
        if (loadFraction < 1) return `Has ${found} permanent strain${away}${forCase(run.caseName)} at ${formatLoadReached(loadFraction)} of the load already, asked at most ${asked}.`;
        return isStretched
          ? `Permanent strain ${found}${away}${forCase(run.caseName)}, asked at most ${asked}.`
          : `Carries the whole load${forCase(run.caseName)}, with ${found} permanent strain${away}, asked at most ${asked}.`;
      }
    },
    safetyFactor: factorGoal(
      ({ found, asked }, run) => (plasticityOf(run).yields ? `The material yields under this load${forCase(run.caseName)}, asked a safety factor of ${asked}.` : `Safety factor ${found}${awayText(judgedFactor(run).awayFrom)}${forCase(run.caseName)}, asked ${asked}.`),
      (run) => plasticityOf(run).yields
    )
  },
  hardLimit: (run) => {
    const state = plasticityOf(run);
    const { loadFraction, givesWay } = state;
    if (loadFraction >= 1 && !givesWay) return null;
    const source: LimitSource = { found: `${carriedText(state)} of the load`, place: caseOf(run) };
    if (givesWay) {
      return { kind: "no", fails: "Gives way", isUnreal: true, source, sentence: `Gives way before the full load${forCase(run.caseName)}, ${givesWayWhere(givesWay, "it")}.`, line: "Past that the part stretches without carrying more. How far it moves there is not shown, because it is not real." };
    }
    const isLettingGo = runsAway(run.summary);
    const { loadSteps = DEFAULT_LOAD_STEPS.yielding } = run.study.type === "static_stress" ? run.study.solverSettings : {};
    return {
      kind: "undecided", isUnreal: true, source,
      sentence: `Solved up to ${formatLoadReached(loadFraction)} of the load only${forCase(run.caseName)}.`,
      line: isLettingGo ? "The part probably gives way there: at the end it moved many times as far for the same added load as at the start." : "Whether the part gives way there is not known.",
      // The solver cuts a step that fails into smaller ones by itself, so more of them are worth one try.
      button: isLettingGo || loadSteps > DEFAULT_LOAD_STEPS.yielding ? GO_TO_LOADS : runWith({ loadSteps: 4 * loadSteps }, `Run in ${4 * loadSteps} load steps`)
    };
  },
  checks: (run) => {
    const state = plasticityOf(run);
    const { loadFraction, givesWay, yields, restYields, openPlaces, yieldedText, isStretched, loadSteps, maxPlasticStrain, strain: { region, at: singular, isRest, ofRest, largestPlace }, passes } = state;
    if (loadFraction < 1 || givesWay) {
      const detail = givesWay ? `Past that the permanent strain goes over ${percent(LARGEST_FOLLOWED_STRAIN)}, and the part lets go.` : "The calculation found no balance under more of the load than this.";
      return [{ id: "load_carried", state: "open", label: "Load carried", value: carriedText(state), detail }];
    }
    const isNearYield = yields ? null : nearYield(run);
    const where = yieldsWhere(state);
    const strainButtons = [JUDGE_BY_MOVEMENT, ...((region ? region === "corner" : openPlaces.includes("corner") && !(isStretched && restYields)) ? [USE_FILLETS] : [])];
    const spot = { id: "spot", label: "Place of the largest strain", touches: ["maxPlasticStrain"] as const, ...show(largestPlace) };
    const at = singular && SINGULAR_PLACES[singular];
    return [
      ...(yields && region === "rest" ? [{ ...spot, state: "ok" as const, value: "Away from sharp corners", detail: "Not at a support edge or a sharp inside corner, so it can settle as the mesh is refined." }] : []),
      ...(yields && region !== "rest" ? [{
        ...(at
          ? { ...spot, value: at.within, detail: `It sits at ${at.name}, where every finer mesh reads more, so it has no true value.${ofRest === undefined ? "" : ` Away from it the largest is ${percent(ofRest)}.`}` }
          : { ...spot, value: "Not kept", button: JUDGE_BY_MOVEMENT, detail: "At a sharp inside corner the strain grows with every finer mesh and has no true value. This run does not say whether the largest one sits there." }),
        state: isRest ? "info" as const : "open" as const,
        lowers: ({ met, other, agrees }: HeldValue): Lowering | null => {
          if (isRest || (!met && !region && isStretched && restYields)) return null;
          if (!met && at && ofRest !== undefined) return { to: "undecided", text: `Only ${at.name} passes it, and what that reads grows with every finer mesh. The rest has ${percent(ofRest)}.`, buttons: strainButtons };
          if (agrees) return { to: "probably", text: at ? `The strain sits at ${at.name}, where a finer mesh can still read more.` : "The strain sits at one spot, and the run does not say where.", buttons: strainButtons };
          const text = other
            ? `It was ${percent(other.value)} on the ${other.isFiner ? "finer" : "coarser"} mesh. It ${other.isFiner === other.value > maxPlasticStrain ? "grows with" : "changes with"} the mesh, so it has no settled value.`
            : `The highest strain of one mesh says little: ${at ? `it sits at ${at.name}, where it` : "at a sharp corner it"} grows with every finer mesh.`;
          return { to: "undecided", text, buttons: strainButtons };
        }
      }] : []),
      {
        id: "yields", state: "info", label: "Where it yields", value: where.value, detail: yields ? `${yieldedText} yield.` : "No element reaches the strength of its material.",
        ...(yields && openPlaces.includes("corner") ? { button: USE_FILLETS } : {}),
        ...(yields ? {
          touches: ["safetyFactor"] as const,
          lowers: (): Lowering | null => (restYields ? null : { to: "undecided", text: where.reason, ...(openPlaces.includes("corner") ? { buttons: [USE_FILLETS] } : {}) })
        } : {}),
        ...(isNearYield ? { touches: ["maxPlasticStrain"] as const, lowers: whenMet("probably", isNearYield) } : {})
      },
      ...(isStretched ? [{ id: "stretch", state: "open" as const, label: "Size of the strain", value: `Over ${percent(LARGEST_FOLLOWED_STRAIN)}`, detail: sentences(PAST_YIELDING, passes(LARGEST_FOLLOWED_STRAIN)), touches: ["maxDisplacementMm"] as const, lowers: (): Lowering => ({ to: "undecided" }) }] : []),
      ...(yields ? [] : [placeCheck(run, "undecided")]),
      { id: "load_carried", state: "ok", label: "Load carried", value: percent(1), detail: `The part reached balance under the full load, in ${counted(loadSteps, "step")}.` }
    ];
  },
  line: (run, { key, verdict }) => {
    const { isStretched, yields, yieldedText, openPlaces, passes, strain } = plasticityOf(run);
    if (verdict !== "no") return null;
    if (key === "maxPlasticStrain") return sentences(passes(run.goal.maxPlasticStrain!), strain.isRest ? notCounted(strain.at) : "", isStretched ? `${STRETCHED}.` : "") || null;
    if (isStretched) return sentences(`${STRETCHED}.`, passes(LARGEST_FOLLOWED_STRAIN));
    const { loadStepHistory: steps } = run.summary.nonlinear!;
    if (key === "maxDisplacementMm") return passesBetween(steps, steps?.map(({ maxDisplacement }) => maxDisplacement), run.goal.maxDisplacementMm!, formatLength(run.goal.maxDisplacementMm!, "mm", run.unitSystem)) || null;
    return key === "safetyFactor" && yields ? `${yieldedText} yield${openPlaces.length ? `, not only ${placeNames(openPlaces, "or")}` : ""}. A goal for the movement says how much yielding is allowed.` : null;
  },
  plain: (run, runs = [run]) => {
    const { isStretched, yields, yieldedText, passes } = plasticityOf(run);
    if (isStretched) return [`The material yields${forCase(run.caseName)}, with permanent strain over ${percent(LARGEST_FOLLOWED_STRAIN)}.`, sentences(PAST_YIELDING, passes(LARGEST_FOLLOWED_STRAIN))];
    const furthest = furthestOf(runs);
    const moves = `Moves ${movementText(furthest)}${furthest === run ? "" : forCase(furthest.caseName)}.`;
    return yields
      ? [`Carries the whole load${forCase(run.caseName)}. The material yields.`, `${yieldedText} yield. ${moves}`]
      : [`Carries the whole load${forCase(run.caseName)}. Nothing yields.`, moves];
  }
};

/* ---- Heat ---- */

const celsius = (value: number, units: string) => (units === "K" ? value - 273.15 : temperatureForUnits(value, units, "SI").value);
/** Without the rounding of the solver, which would let a place held at a temperature miss a goal of that temperature. */
const solvedCelsius = (value: number, units: string) => Number(celsius(value, units).toFixed(6));
const hottest = ({ summary }: SolvedRun<ThermalResultSummary>) => solvedCelsius(summary.maxTemperature, summary.temperatureUnits);
const coldest = ({ summary }: SolvedRun<ThermalResultSummary>) => solvedCelsius(summary.minTemperature, summary.temperatureUnits);
const temperatureSpan = (run: SolvedRun<ThermalResultSummary>) => Math.max(hottest(run) - coldest(run), SAME_TEMPERATURE);

function hasNoHeatFlow(run: SolvedRun<ThermalResultSummary>): boolean {
  const { appliedHeat, generatedHeat, reactionHeat, convectedHeat } = run.summary;
  return hottest(run) - coldest(run) < SAME_TEMPERATURE && [appliedHeat, generatedHeat, reactionHeat, convectedHeat?.gained ?? 0, convectedHeat?.lost ?? 0].every((heatRate) => Math.abs(heatRate) < NO_HEAT_W);
}

function temperatureText(value: number, unitSystem: UnitSystem): string {
  const shown = temperatureForUnits(value, "°C", unitSystem);
  return formatResultMetric(shown.value, shown.units);
}

/** What passes through the air, and at what typed value. Null when no face touches a fluid. */
function airOf({ summary: { convectedHeat }, study, isCurrent }: SolvedRun<ThermalResultSummary>) {
  const convections = study.constraints.filter(({ type }) => type === "convection");
  if (!convections.length && !convectedHeat) return null;
  const inputs = convections.map(({ parameters }) => ({ coefficient: Number(parameters.coefficient), fluid: Number(parameters.ambientTemperature) }));
  const [first] = inputs;
  const isOneFluid = isCurrent && first && inputs.every(({ coefficient, fluid }) => coefficient === first.coefficient && fluid === first.fluid);
  const { gained = 0, lost = 0, share } = convectedHeat ?? {};
  return {
    ...(convections[0] ? { entryId: convections[0].id } : {}),
    /** Of all the heat that passes through the part; absent where the run did not keep it. */
    share,
    // On a coarse mesh a cold end reads a little below the fluid and seems to gain some.
    leaves: gained < AIR_COUNTS_FROM * lost,
    comes: lost < AIR_COUNTS_FROM * gained,
    ...(isOneFluid ? { fluid: first } : {})
  };
}

type Air = NonNullable<ReturnType<typeof airOf>>;

/** The held temperature that no place can pass: without a source of heat, and with no fluid beyond it, it is the warmest or the coldest there is. */
function heldThatDecides({ study, isCurrent }: SolvedRun<ThermalResultSummary>, key: GoalKey): number | undefined {
  const typed = (type: string, name: string) => study.constraints.filter((constraint) => constraint.type === type).map(({ parameters }) => Number(parameters[name]));
  const held = typed("prescribed_temperature", "value");
  if (!isCurrent || study.loads.length || !held.length) return undefined;
  const fluids = typed("convection", "ambientTemperature");
  const [end, isBeyond] = key === "maxTemperatureC" ? [Math.max(...held), fluids.some((fluid) => fluid > Math.max(...held))] : [Math.min(...held), fluids.some((fluid) => fluid < Math.min(...held))];
  return isBeyond ? undefined : end;
}

const inShownUnits = (coefficient: number, unitSystem: UnitSystem) => toDisplayUnit(coefficient, "heat_transfer_coefficient", unitSystem);
const coefficientUnit = (unitSystem: UnitSystem) => displayUnit("heat_transfer_coefficient", unitSystem).symbol;

/**
 * About the value for the air at which the warmest place just meets the goal.
 * The skin warms as 1/value and the difference inside the part stays, which is an
 * approximation. Undefined where it does not hold: where not all heat leaves to
 * one fluid, a face is held at a temperature, or the part conducts too badly.
 */
function neededCoefficient(run: SolvedRun<ThermalResultSummary>, { fluid: air, share = 0, leaves }: Air, limit: number): number | undefined {
  if (!air || !leaves || share <= ALL_HEAT || run.study.constraints.some(({ type }) => type === "prescribed_temperature")) return undefined;
  const rise = coldest(run) - air.fluid;
  const inside = hottest(run) - coldest(run);
  const left = limit - air.fluid - inside;
  return inside <= SMALL_INSIDE * Math.min(rise, left) ? air.coefficient * rise / left : undefined;
}

/** Said where the warmest place is hotter than any solid of its kind can be. */
function meltsText(run: SolvedRun<ThermalResultSummary>): string | null {
  const kind = run.materials.length && run.materials.every(({ category }) => category !== undefined && category !== "metal") ? "plastic" : "metal";
  const last = LAST_MELTS[kind];
  return hottest(run) > last ? `No ${kind} of the material library stays solid there: the last one melts at ${temperatureText(last, run.unitSystem)}.` : null;
}

function tooHot(run: SolvedRun<ThermalResultSummary>): AnalysisCheck | null {
  const melts = meltsText(run);
  const hasLoads = run.study.loads.length > 0;
  return melts ? {
    id: "melting", state: "open", label: "Heat the material takes", value: "Too hot", detail: melts,
    button: { action: { id: "go_to", step: hasLoads ? "loads" : "supports" }, label: hasLoads ? "Go to Heat loads" : "Go to Temperatures" }
  } : null;
}

const WARMED_UP = "This is after it has warmed up fully.";

const heat: AnalysisDefinition<ThermalResultSummary> = {
  reads: isThermalResultSummary,
  impossible: tooHot,
  goals: {
    maxTemperatureC: {
      tolerance: CONVERGED_WITHIN.displacement,
      values: (run) => [hottest(run)],
      isExact: (run) => hasNoHeatFlow(run) || heldThatDecides(run, "maxTemperatureC") !== undefined,
      recorded: (record) => figureOf(record, "temperature", celsius),
      scale: temperatureSpan,
      text: temperatureText,
      say: ({ found, asked }) => `Warmest place ${found}, asked at most ${asked}.`
    },
    minTemperatureC: {
      tolerance: CONVERGED_WITHIN.displacement,
      values: (run) => [coldest(run)],
      isExact: (run) => hasNoHeatFlow(run) || heldThatDecides(run, "minTemperatureC") !== undefined,
      recorded: (record) => figureOf(record, "coldest", celsius),
      scale: temperatureSpan,
      text: temperatureText,
      say: ({ found, asked }) => `Coldest place ${found}, asked at least ${asked}.`
    }
  },
  checks: (run) => {
    const { unitSystem } = run;
    const air = airOf(run);
    const hasNoFlow = hasNoHeatFlow(run);
    const airCheck = ({ share, leaves, comes, fluid, entryId }: Air): DefinedCheck => {
      const used = fluid && formatResultNumber(inShownUnits(fluid.coefficient, unitSystem));
      const typed = used && `${used} ${coefficientUnit(unitSystem)}`;
      const amount = share === undefined
        ? "This result was saved before the heat through the air was kept, so a new run can tell how much it counts."
        : `${share > ALL_HEAT ? "All" : capitalize(formatPercent(share))} of the heat ${leaves ? "leaves to" : comes ? "comes from" : "passes through"} the air.`;
      const note = `${amount} ${share === undefined ? "It" : "How much"} depends on ${typed ? `the ${typed} that ${used === "1" ? "was" : "were"} typed in` : "the values that were typed in"}.`;
      const change = share === undefined ? { button: RUN_AGAIN } : entryId === undefined ? {} : { button: { action: { id: "edit_support", entryId }, label: "Change the value" } satisfies AnalysisButton };
      const counts = !hasNoFlow && (share === undefined || share >= AIR_COUNTS_FROM);
      return {
        id: "air", state: counts ? "assumed" : "info", label: "Heat to the air", value: typed ? `${typed}, typed in` : "Typed in", detail: note, ...change,
        // Where a held temperature decides, the air does not bear on that goal.
        touches: counts ? (["maxTemperatureC", "minTemperatureC"] as const).filter((key) => heldThatDecides(run, key) === undefined) : [],
        lowers: ({ key, met, limit }) => {
          if (!met) return null;
          const needed = key === "maxTemperatureC" ? neededCoefficient(run, air!, limit) : undefined;
          const text = needed !== undefined
            ? `It holds as long as the air takes at least about ${formatResultNumber(turningValue(inShownUnits(needed, unitSystem), inShownUnits(fluid!.coefficient, unitSystem), 3))} ${coefficientUnit(unitSystem)}. ${typedIn(used!)}`
            : key === "minTemperatureC" && leaves ? `${note} A higher value would cool the coldest place further.` : note;
          return { to: "probably", text, ...(share === undefined ? { buttons: [RUN_AGAIN] } : {}) };
        }
      };
    };
    const melting = tooHot(run);
    return [
      melting ? { ...melting, lowers: whenMet("undecided") } : {
        id: "melting", state: "info", label: "Heat the material takes", value: "Not known", detail: `The material data does not say how hot ${joinWords(run.materials.map(({ name }) => name)) || "it"} may get. Compare the warmest place with a data sheet.`
      },
      ...(air ? [airCheck(air)] : []),
      {
        id: "radiation", state: "info", loweredState: "assumed", label: "Radiation", value: "Not included", detail: "A hot, bare part also loses heat by radiation, so it would stay cooler than shown.", touches: ["minTemperatureC"],
        ...(air && !hasNoFlow && heldThatDecides(run, "minTemperatureC") === undefined ? { lowers: whenMet("probably", "Radiation is not included, and it can cool the coldest place further.") } : {})
      },
      { id: "conductivity", state: "info", label: "Heat conduction", value: "One fixed value", detail: "Real metals conduct a little better or worse when hot. Over a rise of some hundred degrees that counts." },
      // Of no heat the balance is only rounding.
      ...(hasNoFlow ? [{ id: "equilibrium", state: "ok" as const, label: "Heat in equals heat out", value: "No heat", detail: "No heat flows through this part." }] : [])
    ];
  },
  line: (run, { key, verdict }) => {
    const melts = meltsText(run);
    if (melts) return melts;
    if (hasNoHeatFlow(run)) return "No heat flows through this part.";
    const held = heldThatDecides(run, key);
    if (held !== undefined) return `The held temperature of ${temperatureText(held, run.unitSystem)} decides.`;
    const air = airOf(run);
    const needed = air && key === "maxTemperatureC" && verdict === "no" ? neededCoefficient(run, air, run.goal.maxTemperatureC!) : undefined;
    if (needed !== undefined) return `It would take about ${formatResultNumber(roundedUp(inShownUnits(needed, run.unitSystem), 3))} ${coefficientUnit(run.unitSystem)} to the air. ${typedIn(formatResultNumber(inShownUnits(air!.fluid!.coefficient, run.unitSystem)))}`;
    return `${WARMED_UP} How long that takes is not computed.`;
  },
  plain: (run) => [`From ${temperatureText(coldest(run), run.unitSystem)} to ${temperatureText(hottest(run), run.unitSystem)}.`, meltsText(run) ?? WARMED_UP]
};

/** One entry per analysis. Of static only a run in which the material yields is judged here; `answerFor` judges the rest. */
const ANALYSES: Partial<Record<Study["type"], AnalysisDefinition>> = {
  linear_buckling: buckling,
  modal_analysis: vibration,
  harmonic_response: frequencyResponse,
  dynamic_structural: loadOverTime,
  static_stress: yielding,
  steady_state_thermal: heat
};

/** The entry a result is judged by. */
export function definitionFor(study: Study, summary: ResultSummary): AnalysisDefinition | null {
  const definition = ANALYSES[study.type];
  return definition?.reads(summary, study) ? definition : null;
}
