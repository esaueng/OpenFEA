import { MAX_LOAD_STEPS, MAX_MODE_COUNT, isBucklingResultSummary, isModalResultSummary, isStructuralResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { BucklingResultSummary, DisplayModel, ModalResultSummary, ResultSummary, RunHistoryRecord, StressRegion, StructuralResultSummary, Study, StudyGoal, ThermalResultSummary } from "@openfea/schema";
import { BROWSER_SOLVE_LIMITS, shortestOutputInterval, transientFrameBudget } from "@openfea/solve-pipeline/limits";
import { STUDY_TYPE_LABELS, type SolverSettingKey } from "@openfea/study-core";
import { displayUnit, toDisplayUnit } from "@openfea/units";
import { CONVERGED_WITHIN, formatPercent } from "../meshConvergenceAnalysis";
import { BUCKLING_FACTOR_TARGET } from "../resultAssessment";
import { lowEffectiveMassDirections, movesAsWhole, type QualityLine } from "../resultQuality";
import { lowerFirst } from "../textCase";
import { formatLength, formatResultMetric, formatResultNumber, formatStress, temperatureForUnits, type UnitSystem } from "../unitDisplay";
import { AMPLE_ROOM, STARTING_GOAL, factorText, forCase, movementMm, type AnswerAction, type AnswerPlace } from "./answer";
import type { SolverSettingsPatch } from "./solverSettings";

/*
 * Chosen limits. None of them is computed, and no text presents one as if it were.
 */

/** Damping ratios one metal part usually has: under 1% while it stays elastic, 2% to 4% for a continuous structure; the low end stands for a bare part. */
const USUAL_DAMPING = { least: 0.002, most: 0.04 } as const;
/** Between two saved moments the stress can be higher. In the one run compared with every step saved it was 5.7% higher; this leaves about twice that. */
const UNSAVED_STRESS_MARGIN = 0.1;
/** Permanent strain past which equations for small changes of shape no longer describe the part. */
const LARGEST_FOLLOWED_STRAIN = 0.05;
/** Below this share of the heat, the typed value for the air changes the temperatures less than the mesh or the material data may. */
const AIR_COUNTS_FROM = 0.1;

/** Above this share the rest is rounding, and all heat counts as leaving to the air. */
const ALL_HEAT = 0.99;
/** Two natural frequencies closer than this share are one place of the range. */
const SAME_FREQUENCY = 0.01;

export type GoalKey = keyof StudyGoal;
/** From the best word for a goal to the worst. */
export type Verdict = "yes" | "probably" | "undecided" | "no";
/** `assumed` is typed in or taken for granted, so no run can settle it. A `concern` means that the solve itself failed. */
export type CheckState = "ok" | "info" | "assumed" | "open" | "concern";

export type AnalysisAction =
  | AnswerAction
  | { id: "run_with_settings"; settings: SolverSettingsPatch }
  | { id: "edit_setting"; key: SolverSettingKey }
  | { id: "edit_support"; entryId: string }
  | { id: "judge_by_movement" | "set_goal" }
  | { id: "show_where"; place: AnswerPlace }
  | { id: "show_case"; variantId: string };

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
  quality: readonly QualityLine[];
  /** From the solver's safety factor against yield to the one the study asks for. */
  factorBasis: number;
  /** Both absent when there is only one load case. */
  variantId?: string;
  caseName?: string;
  /** When the lowest safety factor of the saved moments occurs, if the fields are in memory. */
  worstMomentSeconds?: number;
  /** A buckling study of the project has been run. */
  bucklingWasRun: boolean;
  /** The study still says what the run used. */
  isCurrent: boolean;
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

/** One thing an analysis can be asked. Values are in the units of the stored goal. */
interface GoalDefinition<Summary extends ResultSummary> {
  sense: "at_least" | "at_most" | "outside";
  /** Share of the value that two meshes may differ by, and how fast it settles as the mesh is refined. */
  tolerance: number;
  order: 1 | 2;
  /** One value, or several of which none may miss. */
  values(run: SolvedRun<Summary>): number[];
  recorded(record: RunHistoryRecord, run: SolvedRun<Summary>): number[] | undefined;
  /** What it says when the run has no value; else what it says when nothing is asked. */
  missing?: [sentence: string, line: string];
  /** What a share is taken of, where the value itself has no natural zero. */
  scale?(run: SolvedRun<Summary>): number;
  /** No mesh settles it, so the checks speak instead of the meshes. */
  isUnsettled?(run: SolvedRun<Summary>): boolean;
  text(value: number, unitSystem: UnitSystem): string;
  /** Where on the part it is, if the run knows. */
  place?(run: SolvedRun<Summary>): AnswerPlace;
  say(goal: SpokenGoal, run: SolvedRun<Summary>): string;
}

/** What speaks before any goal does. */
export interface HardLimit {
  kind: "no" | "undecided";
  sentence: string;
  line: string;
  button?: AnalysisButton;
  /** The figures are those of no state the part can be in, so no goal is held against them. */
  isUnreal?: true;
}

interface AnalysisDefinition<Summary extends ResultSummary = ResultSummary> {
  /** Whether a result is one of this analysis. */
  reads(summary: ResultSummary, study: Study): boolean;
  /** Asked for until the study stores a goal of its own. */
  startingGoal: StudyGoal;
  goals: Partial<Record<GoalKey, GoalDefinition<Summary>>>;
  hardLimit?(run: SolvedRun<Summary>): HardLimit | null;
  /** The checks of this analysis. The shared ones follow, except those with the same id. */
  checks(run: SolvedRun<Summary>): DefinedCheck[];
  /** The second line where no check speaks. */
  line(run: SolvedRun<Summary>, goal: SpokenGoal): string | null;
  /** What it says when nothing is asked. */
  plain(run: SolvedRun<Summary>): [sentence: string, line: string];
}

const percent = (ratio: number) => `${formatResultNumber(ratio * 100)}%`;
const hertz = (value: number) => formatResultMetric(value, "Hz");
const seconds = (value: number) => formatResultMetric(value, "s");
const times = (factor: number) => `${formatResultNumber(factor)} times the load`;
const count = (value: number) => value.toLocaleString();
const joined = (words: readonly string[], conjunction: "and" | "or") => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${conjunction} ${words.at(-1)}`);

/** Never rounds down, so that a limit stated with it holds. */
export function roundedUp(value: number, digits = 2): number {
  if (value <= 0) return 0;
  const step = 10 ** (Math.floor(Math.log10(value)) - digits + 1);
  return Number((Math.ceil(value / step - 1e-9) * step).toPrecision(digits));
}

/** A turning value with as many digits as it takes to tell it from the one in use. */
function turningPercent(ratio: number, used: number): string {
  let digits = 2;
  while (digits < 6 && roundedUp(ratio, digits) >= used) digits += 1;
  return percent(roundedUp(ratio, digits));
}

function figureOf(record: RunHistoryRecord, id: string, convert: (value: number, units: string) => number = (value) => value): number[] | undefined {
  const figure = record.figures.find((candidate) => candidate.id === id);
  return figure && [convert(figure.value, figure.units)];
}

const runWith = (settings: SolverSettingsPatch, label: string): AnalysisButton => ({ action: { id: "run_with_settings", settings }, label });
const RUN_AGAIN: AnalysisButton = { action: { id: "run_again" }, label: "Run again" };
const ENTER_DAMPING: AnalysisButton = { action: { id: "edit_setting", key: "dampingRatio" }, label: "Enter the damping" };
const JUDGE_BY_MOVEMENT: AnalysisButton = { action: { id: "judge_by_movement" }, label: "Judge by movement" };
const USE_FILLETS: AnalysisButton = { action: { id: "use_part_with_fillets" }, label: "Use a part with fillets" };

/** A run that finds twice as many shapes, or none where no more can be asked for. */
function moreShapes(requested: number): { button?: AnalysisButton } {
  const modeCount = Math.min(2 * requested, MAX_MODE_COUNT);
  return modeCount > requested ? { button: runWith({ modeCount }, `Run with ${modeCount} shapes`) } : {};
}

/* ---- Checks every analysis shares ---- */

const whenMet = (to: Lowering["to"], text?: string, button?: AnalysisButton) => ({ met }: HeldValue): Lowering | null =>
  (met ? { to, ...(text ? { text } : {}), ...(button ? { buttons: [button] } : {}) } : null);

/** Their failure says that the solve did not answer the question. */
const FAILED_SOLVE: Partial<Record<QualityLine["id"], AnalysisButton>> = {
  equilibrium: { action: { id: "go_to", step: "supports" }, label: "Go to Supports" },
  residual: { action: { id: "go_to", step: "mesh" }, label: "Go to Mesh" }
};

/** What the measured lines of the result are called, and what they do to a goal while they are not settled. Without an entry a line only informs. */
const QUALITY_CHECKS: Partial<Record<QualityLine["id"], { label?: string; touches?: readonly GoalKey[]; lowers?: (line: QualityLine, study: Study) => DefinedCheck["lowers"] }>> = {
  source: { lowers: () => whenMet("probably", "This result came with a project file. Run it again to confirm it.", RUN_AGAIN) },
  record: { lowers: () => whenMet("probably", undefined, RUN_AGAIN) },
  equilibrium: { label: "Forces balance", lowers: () => whenMet("probably", undefined, FAILED_SOLVE.equilibrium) },
  residual: { label: "Remainder in the equations", lowers: () => whenMet("probably", undefined, FAILED_SOLVE.residual) },
  displacement_size: {
    label: "Size of the movement",
    touches: ["maxDisplacementMm", "safetyFactor"],
    lowers: ({ status }, study) => whenMet(status === "concern" ? "undecided" : "probably", movesAsWhole(study) ? undefined : "It moves so far that the equations for small movement no longer hold well.")
  },
  time_step: { label: "Steps in one swing", lowers: ({ status }) => whenMet(status === "concern" ? "undecided" : "probably") },
  contact_settled: { lowers: () => whenMet("probably", undefined, { action: { id: "go_to", step: "connections" }, label: "Go to Connections" }) }
};

/** The measured lines as checks. The comparison of meshes is the one of the answer. */
export function sharedChecks({ quality, summary, variantId, study }: SolvedRun): DefinedCheck[] {
  // Loads of a combination may well cancel out.
  const isCase = variantId === undefined || study.loadCases?.some(({ id }) => variantId === `case:${id}`);
  const isUnloaded = isStructuralResultSummary(summary) && isCase && summary.maxStress === 0 && summary.maxDisplacement === 0;
  return [
    ...(isUnloaded ? [{
      id: "load", state: "concern" as const, label: "Load on the part", value: "None",
      detail: "Nothing in the part is stressed or moves. A load on a face that is held goes straight into the support.",
      button: { action: { id: "go_to" as const, step: "loads" as const }, label: "Go to Loads" }
    }] : []),
    ...quality.filter(({ id }) => id !== "convergence").map((line): DefinedCheck => {
      const { id, status, detail, value } = line;
      const { label = line.label, touches, lowers } = QUALITY_CHECKS[id] ?? {};
      const button = status === "pass" ? undefined : FAILED_SOLVE[id];
      return {
        id, label, value, detail,
        state: status === "pass" ? "ok" : status === "concern" && button ? "concern" : "open",
        ...(button ? { button } : {}),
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
    detail: warning ?? `Only ${convergedModeCount} of ${requestedModeCount} shapes were found, so a lower one can be missing.`,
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

const buckling: AnalysisDefinition<BucklingResultSummary> = {
  reads: isBucklingResultSummary,
  startingGoal: { minLoadFactor: BUCKLING_FACTOR_TARGET },
  goals: {
    minLoadFactor: {
      sense: "at_least",
      tolerance: CONVERGED_WITHIN.displacement,
      order: 2,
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
      const place = `Where it yields is not kept, so a ${lowerFirst(STUDY_TYPE_LABELS.static_stress.label)} study shows the place.`;
      return { kind: "no", sentence: `The material yields under this load, at ${formatResultNumber(yields)} of it.`, line: Number.isFinite(factor) ? `That is before it buckles, at ${times(factor)}. ${place}` : place };
    }
    if (factor < 1) return { kind: "no", sentence: `Buckles under this load, at ${formatResultNumber(factor)} of it.`, line: PERFECT_SHAPE };
    return null;
  },
  checks: (run) => {
    const { summary } = run;
    const factor = bucklingFactor(run);
    const yields = summary.reference.yieldLoadFactor;
    // Rankine's formula, on the safe side of tested columns.
    const together = yields === undefined ? factor : 1 / (1 / factor + 1 / yields);
    return [
      yields === undefined
        ? { id: "yield", state: "open", label: "Yields after it buckles", value: "Not known", detail: "The strength of the material is not given, so it can yield before it buckles.", lowers: whenMet("probably") }
        : {
          id: "yield",
          state: yields < factor ? "info" : "ok",
          label: "Yields after it buckles",
          value: yields < factor ? `No, at ${formatResultNumber(yields)}×` : `${formatResultNumber(yields)}×`,
          detail: yields < factor ? `Strength is the limit of this part, not buckling. Ask it in a ${lowerFirst(STUDY_TYPE_LABELS.static_stress.label)} study.` : "The material still holds where the part buckles.",
          lowers: ({ met, limit }) => (met && together < limit ? {
            to: "undecided",
            text: yields < limit ? `${yieldsFirst(run)} Strength is the limit here.` : `The material yields at ${times(yields)}. Buckling and yielding together can let go at ${formatResultNumber(Number(together.toPrecision(3)))} times.`
          } : null)
        },
      { id: "perfect", state: "assumed", label: "Perfect shape", value: "Assumed", detail: "A real part is a little bent and its load a little off the line, so it buckles earlier. Thin curved shells can buckle at a third of this number or less.", lowers: whenMet("probably", PERFECT_SHAPE) },
      { id: "reversed", state: "info", label: "Load reversed", value: "Not looked at", detail: "Only the load as drawn is judged. Pulled instead of pushed, the part can buckle in another way: turn the load round and run again." },
      shapesCheck(summary)
    ];
  },
  line: (run) => yieldsFirst(run) ?? PERFECT_SHAPE,
  plain: (run) => (run.summary.modes.length ? [`Buckles at ${times(bucklingFactor(run))}.`, yieldsFirst(run) ?? PERFECT_SHAPE] : ["No buckling shape was found.", run.summary.warning ?? PERFECT_SHAPE])
};

/* ---- Vibration ---- */

const frequenciesOf = ({ summary }: SolvedRun<ModalResultSummary>) => summary.modes.map(({ frequencyHz }) => frequencyHz);

/** How far a frequency lies from a band. Inside it, how far from its nearer end, below zero. */
export const distanceFromBand = (frequency: number, [from, to]: readonly [number, number]) => Math.max(from - frequency, frequency - to);

const vibration: AnalysisDefinition<ModalResultSummary> = {
  reads: isModalResultSummary,
  startingGoal: {},
  goals: {
    minFrequencyHz: {
      sense: "at_least",
      tolerance: CONVERGED_WITHIN.displacement,
      order: 2,
      values: (run) => frequenciesOf(run).slice(0, 1),
      recorded: ({ frequenciesHz }) => frequenciesHz,
      text: hertz,
      say: ({ found, asked }) => `Lowest natural frequency ${found}, asked at least ${asked}.`
    },
    clearBandHz: {
      sense: "outside",
      tolerance: CONVERGED_WITHIN.displacement,
      order: 2,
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
    const ending = `The ${summary.modes.length} shapes found end at ${hertz(last)}. One further up can still lie in the band.`;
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
        detail: `It does not matter for the frequencies.${directions.length ? ` A later frequency response along ${joined(directions, "and")} needs more shapes.` : ""}`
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
    const shapes = run.summary.modes.length;
    return [`Lowest natural frequency ${hertz(first)}.`, `${shapes} ${shapes === 1 ? "shape" : "shapes"} found, up to ${hertz(frequenciesOf(run).at(-1)!)}.`];
  }
};

/* ---- Where the stress is ---- */

const SINGULAR_PLACES = {
  corner: { name: "the sharp corner", rise: "What that corner reads grows with every finer mesh.", within: "Sharp inside corner" },
  held_edge: { name: "the edge of the support", rise: "What that edge reads grows with every finer mesh.", within: "Edge of the support" }
} as const;
type SingularPlace = keyof typeof SINGULAR_PLACES;

/** Where the stress of a run is highest, and what the part has away from corners and support edges. */
interface StressPlace {
  /** The place where the stress belongs to the mesh; absent where the highest stress is away from any, or where nobody knows. */
  at?: SingularPlace;
  /** Of the rest of the part, against yield; absent when the run does not tell it apart. */
  rest?: { stress: number; safetyFactor: number };
  place: AnswerPlace;
  show: { button?: AnalysisButton };
}

function stressPlace({ summary: { maxStress, safetyFactor, solveRecord }, variantId, caseName }: SolvedRun<StructuralResultSummary>): StressPlace {
  const { regions, peakSite, peakPointMm } = solveRecord?.stress ?? {};
  const factor = (region: StressRegion) => regions?.[region]?.safetyFactor ?? Number.POSITIVE_INFINITY;
  const at = regions
    ? factor("rest") <= Math.min(factor("corner"), factor("held_edge")) ? undefined : factor("corner") < factor("held_edge") ? "corner" as const : "held_edge" as const
    : peakSite === "support_edge" ? "held_edge" as const : peakSite === "inside_corner" ? "corner" as const : undefined;
  const pointMm = (at && regions?.[at]?.pointMm) ?? peakPointMm;
  const place: AnswerPlace = { ...(variantId ? { variantId, caseName } : {}), ...(at ? { region: at } : {}), ...(pointMm ? { pointMm } : {}) };
  return {
    ...(at ? { at } : {}),
    ...(regions?.rest?.safetyFactor !== undefined
      ? { rest: { stress: regions.rest.stress, safetyFactor: regions.rest.safetyFactor } }
      : peakSite === "elsewhere" ? { rest: { stress: Math.abs(maxStress), safetyFactor } } : {}),
    place,
    show: pointMm ? { button: { action: { id: "show_where", place }, label: "Show where" } } : {}
  };
}

/** Yielding of an elastic run at a place whose stress has no value of its own, or at one that is not known. */
function yieldsAtOpenPlace({ at, rest, show }: StressPlace, where: string): HardLimit {
  if (!at) return { kind: "undecided", sentence: `The material yields${where}.`, line: "Where it yields is not known. At a sharp corner or the edge of a support the stress grows with every finer mesh.", ...show };
  const { name, rise } = SINGULAR_PLACES[at];
  return { kind: "undecided", sentence: `The material yields${where} at ${name}.`, line: `${rise} ${rest ? "The rest of the part holds." : "What the rest of the part has is not known."}`, ...show };
}

/** `metThere` is what a goal gets that is met at a place where a finer mesh reads more. */
function placeCheck(run: SolvedRun<StructuralResultSummary>, metThere: Lowering["to"]): DefinedCheck {
  const { summary, unitSystem, factorBasis } = run;
  const place = stressPlace(run);
  const { at, rest, show } = place;
  const base = { id: "peak_location", label: "Place of the highest stress", ...show, touches: ["safetyFactor"] as const };
  const restText = rest ? `Away from it the highest stress is ${formatStress(rest.stress, summary.maxStressUnits, unitSystem)}, safety factor ${factorText(rest.safetyFactor * factorBasis)}.` : "What the rest of the part has is not known.";
  if (!at && rest) return { ...base, state: "ok", value: "Away from sharp corners", detail: "Not at a support edge or a sharp inside corner, so it can settle as the mesh is refined." };
  return {
    ...base,
    state: "info",
    value: at ? SINGULAR_PLACES[at].within : "Not known",
    detail: at ? `It sits at ${SINGULAR_PLACES[at].name}, where every finer mesh reads more. ${restText}` : "At a sharp corner or the edge of a support the stress grows with every finer mesh. This run does not say whether the highest one sits there.",
    lowers: ({ met, value, limit }) => {
      if (met) return at && value < AMPLE_ROOM * limit ? { to: metThere, text: `The highest stress sits at ${SINGULAR_PLACES[at].name}. ${SINGULAR_PLACES[at].rise}`, buttons: metThere === "undecided" && show.button ? [show.button] : [] } : null;
      if (rest && rest.safetyFactor * factorBasis < limit) return null;
      if (!at) return { to: "undecided", text: "Where the highest stress sits is not known, and at a sharp corner or the edge of a support it grows with every finer mesh.", ...(show.button ? { buttons: [show.button] } : {}) };
      const { name, rise } = SINGULAR_PLACES[at];
      const text = rest
        ? `Only ${name} misses it, and ${lowerFirst(rise).replace(/\.$/, "")}. The rest has ${factorText(rest.safetyFactor * factorBasis)}.`
        : `The highest stress sits at ${name}. ${rise} What the rest of the part has is not known.`;
      return { to: "undecided", text, ...(show.button ? { buttons: [show.button] } : {}) };
    }
  };
}

const movementGoal = (say: GoalDefinition<StructuralResultSummary>["say"]): GoalDefinition<StructuralResultSummary> => ({
  sense: "at_most",
  tolerance: CONVERGED_WITHIN.displacement,
  order: 2,
  values: ({ summary }) => [movementMm(summary)],
  recorded: (record) => figureOf(record, "displacement", (maxDisplacement, maxDisplacementUnits) => movementMm({ maxDisplacement, maxDisplacementUnits })),
  text: (value, unitSystem) => formatLength(value, "mm", unitSystem),
  say
});

const movementText = ({ summary, unitSystem }: SolvedRun<StructuralResultSummary>) => formatLength(movementMm(summary), "mm", unitSystem);

/** The solver's factor against yield; zero stands for a part without stress. */
const yieldFactorOf = ({ maxStress, safetyFactor }: StructuralResultSummary) => (maxStress === 0 ? Number.POSITIVE_INFINITY : safetyFactor > 0 ? safetyFactor : Number.NaN);

const NO_STRENGTH: [string, string] = ["No safety factor was found.", "The strength of the material is not known."];
const known = (value: number) => (Number.isNaN(value) ? [] : [value]);
const recordedFactor = (record: RunHistoryRecord, { factorBasis }: SolvedRun<StructuralResultSummary>) => figureOf(record, "safety_factor", (factor) => factor * factorBasis);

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

const dampingValue = ({ ratio, isMeasured }: UsedDamping) => `${percent(ratio)}, ${isMeasured ? "measured" : "assumed"}`;

function responseOf({ summary, study }: SolvedRun<StructuralResultSummary>) {
  const response = summary.frequencyResponse!;
  const { peakFrequencyHz, modeFrequenciesHz } = response;
  const damping = usedDamping(study, response.dampingRatio);
  return {
    ...response,
    damping,
    // Only there does the swing go with 1/damping.
    isAtResonance: modeFrequenciesHz.some((frequency) => Math.abs(frequency - peakFrequencyHz) <= Math.max(damping.ratio, SAME_FREQUENCY) * frequency)
  };
}

const usualMost = `${percent(USUAL_DAMPING.most)}`;

const frequencyResponse: AnalysisDefinition<StructuralResultSummary> = {
  reads: (summary) => isStructuralResultSummary(summary) && summary.frequencyResponse !== undefined,
  startingGoal: {},
  goals: {
    maxDisplacementMm: movementGoal(({ found, asked }, run) => `Moves ${found} at ${hertz(responseOf(run).peakFrequencyHz)}, asked at most ${asked}.`)
  },
  // Stress is known at one frequency only, so strength speaks where the part yields and never says that it holds.
  hardLimit: (run) => {
    if (!(yieldFactorOf(run.summary) < 1)) return null;
    const { damping: { ratio, isMeasured }, peakFrequencyHz, isAtResonance } = responseOf(run);
    const place = stressPlace(run);
    const where = ` at ${hertz(peakFrequencyHz)}`;
    if (!place.rest || place.rest.safetyFactor >= 1) return yieldsAtOpenPlace(place, `${where}${place.at ? "," : ""}`);
    const { safetyFactor } = place.rest;
    const yields = `The material yields${where}, at ${formatResultNumber(safetyFactor)} of this load.`;
    if (isMeasured) return { kind: "no", sentence: yields, line: `That is with the measured damping of ${percent(ratio)}.` };
    if (!isAtResonance) return { kind: "no", sentence: yields, line: "It is not at a natural frequency, so damping changes little there." };
    if (safetyFactor * USUAL_DAMPING.most / ratio < 1) return { kind: "no", sentence: yields, line: `Even ${usualMost} damping would not change that.` };
    return {
      kind: "undecided",
      sentence: `With ${percent(ratio)} damping the material yields${where}.`,
      line: `With ${percent(roundedUp(ratio / safetyFactor))} or more it does not. The ${percent(ratio)} is an assumption.`,
      button: ENTER_DAMPING
    };
  },
  checks: (run) => {
    const { damping, peakFrequencyHz, minimumHz, maximumHz, modeFrequenciesHz, warning, isAtResonance } = responseOf(run);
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
          button: ENTER_DAMPING,
          lowers: ({ met, value, limit }: HeldValue): Lowering | null => {
            const turn = ratio * value / limit;
            const text = met
              ? turn > USUAL_DAMPING.least
                ? `It holds as long as the damping is above ${turningPercent(turn, ratio)}. The ${percent(ratio)} is an assumption.`
                : `It holds with as little as ${percent(USUAL_DAMPING.least)} damping, but the damping was not measured.`
              : `With ${percent(roundedUp(turn))} damping or more it would hold. The ${percent(ratio)} is an assumption.`;
            if (!met && !(isAtResonance && turn <= USUAL_DAMPING.most)) return null;
            return { to: met && turn <= USUAL_DAMPING.least ? "probably" : "undecided", text, buttons: [ENTER_DAMPING] };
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
        detail: `Stress is worked out only at the frequency of the largest movement. It can be higher at ${joined(others.slice(0, 2).map((frequency) => formatResultNumber(frequency)), "or")} Hz, so no goal for strength is offered here.`
      }] : []),
      placeCheck(run, "probably")
    ];
  },
  line: (run, { value, verdict }) => {
    const { damping: { ratio, isMeasured }, isAtResonance } = responseOf(run);
    if (verdict !== "no") return null;
    if (isMeasured) return `That is with the measured damping of ${percent(ratio)}.`;
    if (!isAtResonance) return "It is not at a natural frequency, so damping changes little there.";
    return `It would take ${percent(roundedUp(ratio * value / run.goal.maxDisplacementMm!))} damping. One metal part has ${usualMost} at most.`;
  },
  plain: (run) => {
    const { peakFrequencyHz, damping: { ratio, isMeasured } } = responseOf(run);
    return [`Moves most at ${hertz(peakFrequencyHz)}, by ${movementText(run)}.`, `That is with ${percent(ratio)} damping, which is ${isMeasured ? "measured" : "assumed"}.`];
  }
};

/* ---- Load over time ---- */

/** How high the first swing after a sudden load goes, against the movement it settles at. */
const overshoot = (damping: number) => 1 + Math.exp(-Math.PI * damping);

function motionOf({ summary, study, isCurrent, worstMomentSeconds }: SolvedRun<StructuralResultSummary>) {
  const transient = summary.transient!;
  const { startTime, endTime, timeStep, outputInterval, peakDisplacementTimeSeconds, dampingRatio } = transient;
  const settings = isCurrent && study.type === "dynamic_structural" ? study.solverSettings : undefined;
  const frequency = summary.solveRecord?.fundamentalFrequencyHz;
  const swingsUntil = (time: number | undefined) => (frequency === undefined || time === undefined ? undefined : (time - startTime) * frequency);
  const mesh = summary.solveRecord?.mesh;
  const finest = mesh ? shortestOutputInterval(Math.min(transientFrameBudget(mesh, BROWSER_SOLVE_LIMITS.transientFieldBytes), BROWSER_SOLVE_LIMITS.maxFrames), transient) : timeStep;
  return {
    ...transient,
    damping: dampingRatio === undefined ? undefined : usedDamping(study, dampingRatio),
    /** Natural swings up to the largest movement, and up to the worst saved moment for the strength. */
    swings: { maxDisplacementMm: swingsUntil(peakDisplacementTimeSeconds), safetyFactor: swingsUntil(worstMomentSeconds) },
    isSudden: (summary.provenance?.loadProfile ?? settings?.loadProfile) === "step",
    isStillGrowing: peakDisplacementTimeSeconds >= endTime - Math.max(outputInterval, timeStep) - 1e-9,
    keepsEveryStep: outputInterval <= timeStep * (1 + 1e-9),
    /** The shortest interval between saved moments that fits in memory. */
    finest: Math.max(finest, timeStep)
  };
}

/** Half a swing, and some more: the first peak comes a little later where several shapes swing together. */
const FIRST_SWING = 0.6;

type Motion = ReturnType<typeof motionOf>;
type MotionKey = keyof Motion["swings"];

const isFirstSwing = ({ isSudden, swings }: Motion, key: MotionKey) => isSudden && (swings[key] ?? Number.POSITIVE_INFINITY) <= FIRST_SWING;

/** What another damping does to the largest movement or stress: up to twice what it settles at without any, and what is left of it with the most a metal part has. */
function dampingRange(motion: Motion, key: MotionKey): { most: number; least: number } {
  const ratio = motion.damping?.ratio ?? 0;
  if (isFirstSwing(motion, key)) return { most: 2 / overshoot(ratio), least: Math.min(1, overshoot(USUAL_DAMPING.most) / overshoot(ratio)) };
  // An estimate: the part that swings dies away with every swing, and the part that stays does not, so about this much can come or go.
  const swings = motion.swings[key] ?? motion.swings.maxDisplacementMm ?? 1;
  return { most: Math.exp(2 * Math.PI * ratio * swings), least: Math.exp(-2 * Math.PI * Math.max(USUAL_DAMPING.most - ratio, 0) * swings) };
}

const assumedDamping = ({ damping }: Motion) => (damping ? `The ${percent(damping.ratio)} is an assumption.` : "The damping is an assumption.");

function dampingOverTime(motion: Motion): DefinedCheck {
  const { damping } = motion;
  const movesFirst = isFirstSwing(motion, "maxDisplacementMm") && damping !== undefined;
  if (damping?.isMeasured) return { id: "damping", state: "ok", label: "Damping", value: dampingValue(damping), detail: "It sets how fast the swing dies away." };
  const ratio = damping?.ratio ?? 0;
  const assumption = assumedDamping(motion);
  /** The damping at which a first swing this many times as high, against now, meets the goal exactly. */
  const turning = (share: number) => -Math.log(share * overshoot(ratio) - 1) / Math.PI;
  return {
    id: "damping",
    // The end of the run speaks for a movement that has not turned back.
    state: movesFirst || motion.isStillGrowing ? "info" : "assumed",
    loweredState: "assumed",
    label: "Damping",
    value: damping ? dampingValue(damping) : "Assumed",
    detail: movesFirst ? `It changes how fast the swing dies away. The largest swing is the first one: without any damping it would be ${formatPercent(dampingRange(motion, "maxDisplacementMm").most - 1)} larger.` : "Later swings depend on it.",
    button: ENTER_DAMPING,
    lowers: ({ key: heldKey, met, value, limit }) => {
      if (motion.isStillGrowing) return null;
      const key = heldKey as MotionKey;
      const { most, least } = dampingRange(motion, key);
      /** What the goal allows, against what the run gives. */
      const share = key === "safetyFactor" ? value / limit : limit / value;
      if (!damping || !isFirstSwing(motion, key)) {
        if (met && share < most) return { to: "undecided", text: `With less damping it could miss. ${assumption}`, buttons: [ENTER_DAMPING] };
        if (met) return { to: "probably", text: damping ? `The ${percent(ratio)} damping is an assumption, and later swings depend on it.` : "The damping is an assumption, and later swings depend on it.", buttons: [ENTER_DAMPING] };
        return share >= least ? { to: "undecided", text: `With more damping it could hold. ${assumption}`, buttons: [ENTER_DAMPING] } : null;
      }
      if (met) return share < most ? { to: "undecided", text: `It holds as long as the damping is above ${turningPercent(turning(share), ratio)}. ${assumption}`, buttons: [ENTER_DAMPING] } : null;
      return share >= least ? { to: "undecided", text: `With ${percent(roundedUp(turning(share)))} damping or more it would hold. ${assumption}`, buttons: [ENTER_DAMPING] } : null;
    }
  };
}

const loadOverTime: AnalysisDefinition<StructuralResultSummary> = {
  reads: (summary) => isStructuralResultSummary(summary) && summary.transient !== undefined,
  startingGoal: STARTING_GOAL,
  goals: {
    safetyFactor: {
      sense: "at_least",
      tolerance: CONVERGED_WITHIN.peak_stress,
      order: 1,
      values: ({ summary, factorBasis }) => known(yieldFactorOf(summary) * factorBasis),
      recorded: recordedFactor,
      missing: NO_STRENGTH,
      place: (run) => stressPlace(run).place,
      text: factorText,
      say: ({ found, asked }, { worstMomentSeconds, caseName }) => `Safety factor ${found}${forCase(caseName)} at the worst saved moment, ${worstMomentSeconds === undefined ? "" : `${seconds(worstMomentSeconds)}, `}asked ${asked}.`
    },
    maxDisplacementMm: movementGoal(({ found, asked }, run) => `Moves ${found}${forCase(run.caseName)} at ${seconds(motionOf(run).peakDisplacementTimeSeconds)}, asked at most ${asked}.`)
  },
  hardLimit: (run) => {
    if (!(yieldFactorOf(run.summary) < 1)) return null;
    const place = stressPlace(run);
    if (!place.rest || place.rest.safetyFactor >= 1) return yieldsAtOpenPlace(place, forCase(run.caseName));
    const motion = motionOf(run);
    const { at, rest: { safetyFactor } } = place;
    const yields = `The material yields under this load${forCase(run.caseName)}, at ${formatResultNumber(safetyFactor)} of it.`;
    if (!motion.damping?.isMeasured && safetyFactor / dampingRange(motion, "safetyFactor").least >= 1) return { kind: "undecided", sentence: yields, line: `With more damping it could hold. ${assumedDamping(motion)}`, button: ENTER_DAMPING };
    return { kind: "no", sentence: yields, line: `This is away from ${at ? SINGULAR_PLACES[at].name : "sharp corners and the edge of the support"}, at the worst saved moment.` };
  },
  checks: (run) => {
    const motion = motionOf(run);
    const { startTime, endTime, timeStep, outputInterval, frameCount, finest, peakDisplacementTimeSeconds } = motion;
    const save = finest < outputInterval * (1 - 1e-9) ? { button: runWith({ outputInterval: finest }, `Save every ${seconds(finest)} and run`) } : {};
    const longerSeconds = Math.min(startTime + 2 * (endTime - startTime), BROWSER_SOLVE_LIMITS.endTimeSeconds);
    const longer = longerSeconds > endTime ? { button: runWith({ endTime: longerSeconds }, `Run to ${seconds(longerSeconds)}`) } : {};
    return [
      ...(motion.keepsEveryStep ? [] : [{
        id: "between", state: "open" as const, label: "Stress between saved moments", value: "Not looked at", ...save, touches: ["safetyFactor"] as const,
        detail: `Stress is kept at ${count(frameCount)} saved moments; the calculation took ${count(Math.round((endTime - startTime) / timeStep))} steps.${save.button ? "" : " More moments do not fit in memory with this mesh."}`,
        lowers: ({ met, value, limit }: HeldValue): Lowering | null => (met ? {
          to: value * (1 - UNSAVED_STRESS_MARGIN) < limit ? "undecided" : "probably",
          text: `Stress is looked at in ${count(frameCount)} saved moments only. Between them it can be higher.`,
          ...(save.button ? { buttons: [save.button] } : {})
        } : null)
      }]),
      placeCheck(run, "probably"),
      dampingOverTime(motion),
      motion.isStillGrowing
        ? { id: "late", state: "open", label: "Largest swing before the end", value: "Still growing", detail: "The movement is still growing at the last moment.", ...longer, lowers: whenMet("undecided", undefined, longer.button) }
        : { id: "late", state: "ok", label: "Largest swing before the end", value: `${formatResultNumber(peakDisplacementTimeSeconds)} of ${seconds(endTime)}`, detail: "The movement has turned back and stays lower after it." },
      ...run.quality.flatMap(({ id, status, value }): DefinedCheck[] => (id === "equilibrium" && status === "pass" ? [{ id, state: "ok", label: "Forces balance", value, detail: "Loads, inertia and supports cancel out at every saved moment." }] : []))
    ];
  },
  line: (run, { key, verdict }) => {
    const motion = motionOf(run);
    if (!isFirstSwing(motion, key as MotionKey)) return null;
    if (verdict === "no") return "That is the first swing after the load starts.";
    return verdict === "yes" && !motion.damping?.isMeasured ? "It holds even without any damping." : null;
  },
  plain: (run) => [
    `Moves up to ${movementText(run)}${forCase(run.caseName)}, at ${seconds(motionOf(run).peakDisplacementTimeSeconds)}.`,
    `Stress up to ${formatStress(Math.abs(run.summary.maxStress), run.summary.maxStressUnits, run.unitSystem)} and safety factor ${factorText(yieldFactorOf(run.summary) * run.factorBasis)} at the worst saved moment.`
  ]
};

/* ---- Yielding ---- */

/** A stress this close to the strength counts as yielding: rounding leaves it a little to either side. */
const AT_YIELD = 0.9999;

function plasticityOf({ summary }: SolvedRun<StructuralResultSummary>) {
  const { loadFraction, loadSteps, plasticity } = summary.nonlinear!;
  const { maxPlasticStrain, yieldedElements, elementCount } = plasticity!;
  const regions = summary.solveRecord?.stress?.regions;
  const reaches = (region: StressRegion, limit: number) => (regions?.[region]?.safetyFactor ?? Number.POSITIVE_INFINITY) < limit;
  return {
    loadFraction,
    loadSteps,
    maxPlasticStrain,
    yields: yieldedElements > 0,
    yieldedText: `${count(yieldedElements)} of ${count(elementCount)} elements`,
    /** The places, whose stress belongs to the mesh, that yield; the rest of the part is told apart from them. */
    openPlaces: (["corner", "held_edge"] as const).filter((region) => reaches(region, 2 - AT_YIELD)),
    restYields: regions ? reaches("rest", AT_YIELD) : undefined,
    isStretched: maxPlasticStrain > LARGEST_FOLLOWED_STRAIN
  };
}

const STRETCHED = "It stretches more than this calculation can follow";
const PAST_YIELDING = `${STRETCHED}, so the numbers past yielding do not hold.`;

function yieldsWhere({ yields, restYields, openPlaces, yieldedText }: ReturnType<typeof plasticityOf>): { value: string; reason: string } {
  if (!yields) return { value: "Nowhere", reason: "" };
  if (restYields) return { value: openPlaces.includes("corner") ? "Away from the corner too" : "Away from sharp corners", reason: "" };
  if (restYields === undefined || !openPlaces.length) return { value: "Not known", reason: `${yieldedText} yield, and where they are is not known. What a sharp corner or the edge of a support reads depends on the mesh.` };
  const names = joined(openPlaces.map((place) => SINGULAR_PLACES[place].name), "and");
  const reads = openPlaces.includes("corner") ? "What a sharp corner reads depends on the mesh." : "What that edge reads depends on the mesh.";
  return { value: openPlaces.length > 1 ? "Sharp corner and edge of the support only" : `${SINGULAR_PLACES[openPlaces[0]!].within} only`, reason: `Only ${names} ${openPlaces.length > 1 ? "yield" : "yields"}, ${yieldedText}. ${reads}` };
}

const yielding: AnalysisDefinition<StructuralResultSummary> = {
  // While nothing yields, the run is the elastic one, whose strength `answerFor` judges with all its open places.
  reads: (summary, study) => {
    const { loadFraction = 1, plasticity } = (isStructuralResultSummary(summary) && summary.nonlinear) || {};
    return plasticity !== undefined && (plasticity.yieldedElements > 0 || loadFraction < 1 || (study.type === "static_stress" && study.goal?.maxPlasticStrain !== undefined));
  },
  startingGoal: STARTING_GOAL,
  goals: {
    maxDisplacementMm: movementGoal(({ found, asked }, { caseName }) => `Carries the whole load${forCase(caseName)} and moves ${found}, asked at most ${asked}.`),
    maxPlasticStrain: {
      sense: "at_most",
      tolerance: CONVERGED_WITHIN.peak_stress,
      order: 1,
      values: (run) => [plasticityOf(run).maxPlasticStrain],
      recorded: (record) => figureOf(record, "plastic_strain"),
      isUnsettled: (run) => plasticityOf(run).yields,
      text: percent,
      say: ({ found, asked }, run) => (plasticityOf(run).isStretched
        ? `Permanent strain ${found}${forCase(run.caseName)}, asked at most ${asked}.`
        : `Carries the whole load${forCase(run.caseName)}, with ${found} permanent strain, asked at most ${asked}.`)
    },
    safetyFactor: {
      sense: "at_least",
      tolerance: CONVERGED_WITHIN.peak_stress,
      order: 1,
      // At the yield strength the stress stops rising, so its factor measures nothing any more.
      values: (run) => (plasticityOf(run).yields ? [0] : known(yieldFactorOf(run.summary) * run.factorBasis)),
      recorded: recordedFactor,
      missing: NO_STRENGTH,
      isUnsettled: (run) => plasticityOf(run).yields,
      text: factorText,
      say: ({ found, asked }, run) => (plasticityOf(run).yields ? `The material yields under this load${forCase(run.caseName)}, asked a safety factor of ${asked}.` : `Safety factor ${found}${forCase(run.caseName)}, asked ${asked}.`)
    }
  },
  hardLimit: (run) => {
    const { loadFraction, loadSteps, isStretched } = plasticityOf(run);
    if (loadFraction >= 1) return null;
    if (isStretched) return { kind: "no", isUnreal: true, sentence: `Gives way before the full load${forCase(run.caseName)}, at ${percent(Math.min(Math.round(loadFraction * 1000) / 1000, 0.999))} of it at the latest.`, line: "Past that the part stretches without carrying more. How far it moves there is not shown, because it is not real." };
    const finer = Math.min(4 * loadSteps, MAX_LOAD_STEPS);
    return {
      kind: "undecided", isUnreal: true,
      // Rounded down, so that nearly all of the load does not read as all of it.
      sentence: `Solved up to ${percent(Math.floor(loadFraction * 1000) / 1000)} of the load only${forCase(run.caseName)}.`,
      line: "The calculation stopped there without the part giving way.",
      ...(finer > loadSteps ? { button: runWith({ loadSteps: finer }, `Run in ${finer} load steps`) } : {})
    };
  },
  checks: (run) => {
    const state = plasticityOf(run);
    const { yields, restYields, openPlaces, yieldedText, isStretched, loadSteps } = state;
    const where = yieldsWhere(state);
    const strainButtons = [JUDGE_BY_MOVEMENT, ...(openPlaces.includes("corner") && !(isStretched && restYields) ? [USE_FILLETS] : [])];
    return [
      ...(yields ? [{
        id: "spot", state: "open" as const, label: "Place of the largest strain", value: "Not kept", button: JUDGE_BY_MOVEMENT, touches: ["maxPlasticStrain"] as const,
        detail: "At a sharp inside corner the strain grows with every finer mesh and has no true value. The run does not say yet whether the largest one sits there.",
        lowers: ({ met, other, agrees }: HeldValue): Lowering | null => {
          if (!met && isStretched && restYields) return null;
          if (agrees) return { to: "probably", text: "The strain sits at one spot, and the run does not say where.", buttons: strainButtons };
          const text = other
            ? `It was ${percent(other.value)} on the ${other.isFiner ? "finer" : "coarser"} mesh. It ${other.isFiner === other.value > run.summary.nonlinear!.plasticity!.maxPlasticStrain ? "grows with" : "changes with"} the mesh, so it has no settled value.`
            : "The highest strain of one mesh says little: at a sharp corner it grows with every finer mesh.";
          return { to: "undecided", text, buttons: strainButtons };
        }
      }] : []),
      {
        id: "yields", state: "info", label: "Where it yields", value: where.value, detail: yields ? `${yieldedText} yield.` : "No element reaches the strength of its material.",
        ...(yields && openPlaces.includes("corner") ? { button: USE_FILLETS } : {}),
        ...(yields ? {
          touches: ["safetyFactor"] as const,
          lowers: (): Lowering | null => (restYields ? null : { to: "undecided", text: where.reason, ...(openPlaces.includes("corner") ? { buttons: [USE_FILLETS] } : {}) })
        } : {})
      },
      ...(isStretched ? [{ id: "stretch", state: "open" as const, label: "Size of the strain", value: `Over ${percent(LARGEST_FOLLOWED_STRAIN)}`, detail: PAST_YIELDING, touches: ["maxDisplacementMm"] as const, lowers: (): Lowering => ({ to: "undecided" }) }] : []),
      ...(yields ? [] : [placeCheck(run, "undecided")]),
      { id: "load_carried", state: "ok", label: "Load carried", value: percent(1), detail: `The part reached balance under the full load, in ${count(loadSteps)} ${loadSteps === 1 ? "step" : "steps"}.` }
    ];
  },
  line: (run, { key, verdict }) => {
    const { isStretched, yields, yieldedText, openPlaces } = plasticityOf(run);
    if (verdict !== "no") return null;
    if (isStretched) return `${STRETCHED}.`;
    return key === "safetyFactor" && yields ? `${yieldedText} yield${openPlaces.includes("corner") ? ", not only the sharp corner" : ""}. A goal for the movement says how much yielding is allowed.` : null;
  },
  plain: (run) => {
    const { isStretched, yields, yieldedText } = plasticityOf(run);
    if (isStretched) return [`The material yields${forCase(run.caseName)}, with permanent strain over ${percent(LARGEST_FOLLOWED_STRAIN)}.`, PAST_YIELDING];
    return yields
      ? [`Carries the whole load${forCase(run.caseName)}. The material yields.`, `${yieldedText} yield. Moves ${movementText(run)}.`]
      : [`Carries the whole load${forCase(run.caseName)}. Nothing yields.`, `Moves ${movementText(run)}.`];
  }
};

/* ---- Heat ---- */

const celsius = (value: number, units: string) => (units === "K" ? value - 273.15 : temperatureForUnits(value, units, "SI").value);
const hottest = ({ summary }: SolvedRun<ThermalResultSummary>) => celsius(summary.maxTemperature, summary.temperatureUnits);
const coldest = ({ summary }: SolvedRun<ThermalResultSummary>) => celsius(summary.minTemperature, summary.temperatureUnits);

function temperatureText(value: number, unitSystem: UnitSystem): string {
  const shown = temperatureForUnits(value, "°C", unitSystem);
  return formatResultMetric(shown.value, shown.units);
}

/** What the air takes, and at what. Null when no face touches a fluid. */
function airOf({ summary, study, isCurrent }: SolvedRun<ThermalResultSummary>) {
  const convections = study.constraints.filter(({ type }) => type === "convection");
  if (!convections.length) return null;
  const { appliedHeat, generatedHeat, reactionHeat } = summary;
  // What goes in and does not leave at a fixed temperature leaves to the air.
  const toAir = appliedHeat + generatedHeat + reactionHeat;
  const passing = [appliedHeat, generatedHeat, reactionHeat, -toAir].reduce((total, heatRate) => total + Math.max(heatRate, 0), 0);
  const inputs = convections.map(({ parameters }) => ({ coefficient: Number(parameters.coefficient), fluid: Number(parameters.ambientTemperature) }));
  const [first] = inputs;
  const isOneFluid = isCurrent && inputs.every(({ coefficient, fluid }) => coefficient === first!.coefficient && fluid === first!.fluid);
  return { entryId: convections[0]!.id, share: passing > 0 ? Math.abs(toAir) / passing : 0, leaves: toAir > 0, ...(isOneFluid ? { fluid: first! } : {}) };
}

type Air = NonNullable<ReturnType<typeof airOf>>;

function coefficientText(value: number, unitSystem: UnitSystem, digits?: number): string {
  const shown = toDisplayUnit(value, "heat_transfer_coefficient", unitSystem);
  return formatResultNumber(digits ? roundedUp(shown, digits) : shown);
}

const coefficientUnit = (unitSystem: UnitSystem) => displayUnit("heat_transfer_coefficient", unitSystem).symbol;

/**
 * The value for the air at which the warmest place just meets the goal, or null
 * when no value does. The skin warms as 1/value and the difference inside the
 * part stays, which is an approximation: tried with 10, 20 and 40 W/(m²·K), it
 * was right within 1%. Undefined where not all heat leaves to one fluid.
 */
function neededCoefficient(run: SolvedRun<ThermalResultSummary>, air: Air | null, limit: number): number | null | undefined {
  if (!air?.fluid || !air.leaves || air.share <= ALL_HEAT || coldest(run) <= air.fluid.fluid) return undefined;
  const left = limit - air.fluid.fluid - (hottest(run) - coldest(run));
  return left > 0 ? air.fluid.coefficient * (coldest(run) - air.fluid.fluid) / left : null;
}

const WARMED_UP = "This is after it has warmed up fully.";

const heat: AnalysisDefinition<ThermalResultSummary> = {
  reads: isThermalResultSummary,
  startingGoal: {},
  goals: {
    maxTemperatureC: {
      sense: "at_most",
      tolerance: CONVERGED_WITHIN.displacement,
      order: 2,
      values: (run) => [hottest(run)],
      recorded: (record) => figureOf(record, "temperature", celsius),
      scale: (run) => hottest(run) - coldest(run),
      text: temperatureText,
      say: ({ found, asked }) => `Warmest place ${found}, asked at most ${asked}.`
    },
    minTemperatureC: {
      sense: "at_least",
      tolerance: CONVERGED_WITHIN.displacement,
      order: 2,
      values: (run) => [coldest(run)],
      recorded: (record) => figureOf(record, "coldest", celsius),
      scale: (run) => hottest(run) - coldest(run),
      text: temperatureText,
      say: ({ found, asked }) => `Coldest place ${found}, asked at least ${asked}.`
    }
  },
  checks: (run) => {
    const { unitSystem, quality } = run;
    const air = airOf(run);
    const airChecks = (known: Air): DefinedCheck[] => {
      const { share, leaves, fluid, entryId } = known;
      const typed = fluid && `${coefficientText(fluid.coefficient, unitSystem)} ${coefficientUnit(unitSystem)}`;
      const note = `${share > ALL_HEAT ? "All" : formatPercent(share)} of the heat ${leaves ? "leaves to" : "comes from"} the air. How much depends on ${typed ? `the ${typed} that were typed in` : "the values that were typed in"}.`;
      const change: AnalysisButton = { action: { id: "edit_support", entryId }, label: "Change the value" };
      return [{
        id: "air", state: share >= AIR_COUNTS_FROM ? "assumed" : "info", label: "Heat to the air", value: typed ? `${typed}, typed in` : "Typed in", detail: note, button: change, touches: ["maxTemperatureC"],
        ...(share >= AIR_COUNTS_FROM ? {
          lowers: ({ met, limit }: HeldValue): Lowering | null => {
            if (!met) return null;
            const needed = neededCoefficient(run, known, limit);
            return { to: "probably", text: needed ? `It holds as long as the air takes at least ${coefficientText(needed, unitSystem, 3)} ${coefficientUnit(unitSystem)}. ${coefficientText(fluid!.coefficient, unitSystem)} were typed in.` : note, buttons: [change] };
          }
        } : {})
      }];
    };
    return [
      ...(air ? airChecks(air) : []),
      {
        id: "radiation", state: "info", loweredState: "assumed", label: "Radiation", value: "Not included", detail: "A hot, bare part also loses heat by radiation, so it would stay cooler than shown.", touches: ["minTemperatureC"],
        ...(air ? { lowers: whenMet("probably", "Radiation is not included, and it can cool the coldest place further.") } : {})
      },
      { id: "conductivity", state: "info", label: "Heat conduction", value: "One fixed value", detail: "Real metals conduct a little better or worse when hot. Over a rise of some hundred degrees that counts." },
      ...quality.flatMap(({ id, status, value }): DefinedCheck[] => (id === "equilibrium" && status === "pass" ? [{ id, state: "ok", label: "Heat in equals heat out", value, detail: "What goes in comes out." }] : []))
    ];
  },
  line: (run, { key, verdict }) => {
    const air = airOf(run);
    const needed = key === "maxTemperatureC" && verdict === "no" ? neededCoefficient(run, air, run.goal.maxTemperatureC!) : undefined;
    if (needed === null) return "No air flow alone would be enough.";
    if (needed !== undefined) return `It would take ${coefficientText(needed, run.unitSystem, 3)} ${coefficientUnit(run.unitSystem)} to the air. ${coefficientText(air!.fluid!.coefficient, run.unitSystem)} were typed in.`;
    return `${WARMED_UP} How long that takes is not computed.`;
  },
  plain: (run) => [`From ${temperatureText(coldest(run), run.unitSystem)} to ${temperatureText(hottest(run), run.unitSystem)}.`, WARMED_UP]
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

/** What a study asks for, by its own goal or by the one it starts with. */
export const analysisGoalOf = (study: Study): StudyGoal => (study.type !== "unsupported" && study.goal) || ANALYSES[study.type]?.startingGoal || {};
