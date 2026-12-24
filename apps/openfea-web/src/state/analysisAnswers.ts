import { geometrySourceForStudy, structuredBlockGrid } from "@openfea/core-adapter";
import { materialCatalog } from "@openfea/materials";
import { classifyResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, ResultSummary, RunHistoryRecord, RunVariantRef, Study, StudyGoal } from "@openfea/schema";
import { formatPercent } from "../meshConvergenceAnalysis";
import { resultTierChip } from "../resultProvenance";
import { assessResultQuality } from "../resultQuality";
import { worstSavedMoment } from "../resultFields";
import { carriedShare } from "../resultAssessment";
import { ENVELOPE_NAME, runRecordsOf } from "../runHistory";
import { resolveSafetyFactorBasis } from "../safetyFactorBasis";
import { formatResultNumber } from "../unitDisplay";
import {
  definitionFor, distanceFromBand, roundedUp, sharedChecks, unloadedLimit,
  type AnalysisButton, type AnalysisCheck, type CheckState, type DefinedCheck, type GoalMoment, type HardLimit, type HeldValue, type LimitSource, type SolvedRun, type SpokenGoal, type Verdict
} from "./analysisDefinitions";
import { judgedByRule } from "./answerRule";
import { forCase, type AnswerKind, type AnswerPlace, type GoalState } from "./answer";
import { GOALS, goalOf, isAtLeast, isAtMost, isStartingGoal, type GoalKey } from "./goals";
import { MESH_PRESETS, finerMeshLabel, finerMeshSizing } from "./meshCommands";
import { meshRoom, secondMesh } from "./meshRoom";
import { caseSummaries, type ResultData } from "./resultSession";
import { setupFingerprint } from "./runInputs";

type AnalysisDefinition = NonNullable<ReturnType<typeof definitionFor>>;

/** Why a goal does not get the best word, and the check that says so. */
export interface GoalReason {
  checkId: string;
  to: "probably" | "undecided";
  text: string;
  buttons: readonly AnalysisButton[];
}

/** One value that is held against a goal: of a band every natural frequency, of any other goal the only one. */
export interface GoalReading extends GoalMoment {
  value: number;
  state: GoalState;
  /** How far it lies on the good side of what is asked; below zero on the bad one. */
  distance: number;
}

/** One thing that is asked, at the load case that does worst by it. Values are in the units of the stored goal. */
export interface AnalysisGoal extends GoalMoment {
  key: GoalKey;
  label: string;
  /** Absent where the run has none that means anything. */
  value?: number;
  found: string;
  asked: string;
  state: GoalState;
  verdict: Verdict;
  /** Whether this goal makes the word of the answer. */
  decides: boolean;
  place: AnswerPlace;
  readings: GoalReading[];
  /** The deciding value on both meshes, the coarser one first; empty where there is one mesh only. */
  meshes: Array<{ nodes: number; value: number }>;
  /** What each load case gives, the worst first; empty where there is only one. */
  cases: Array<{ variantId: string; caseName: string; value?: number; found: string; state: GoalState; place: AnswerPlace }>;
  /** What made the word comes first. A miss that nothing can turn has none. */
  reasons: GoalReason[];
}

export interface AnalysisAnswer {
  kind: AnswerKind;
  /** Stands in front of the sentence; empty where nothing is asked. */
  word: string;
  sentence: string;
  /** The second line: what the word hangs on, or what the sentence leaves out. */
  line: string;
  /** Every reason behind the word, the most important first. */
  reasons: string[];
  /** What to offer next, the most useful first. The report is always there and not listed. */
  buttons: AnalysisButton[];
  goal: StudyGoal;
  /** The study stores no goal, so the starting one applies. */
  isStartingGoal: boolean;
  goals: AnalysisGoal[];
  /** What a part that yields, buckles or gives way was read from, where that speaks before any goal does. */
  limit?: LimitSource;
  /** The figures are those of no state the part can be in, so none is shown. */
  figuresAreUnreal: boolean;
  /** The lines of "Can it be trusted?". One that lowers a goal is never settled. */
  checks: AnalysisCheck[];
}

export interface AnalysisAnswerInput {
  project: Pick<Project, "customMaterials" | "geometryFiles" | "runHistory" | "studies" | "unitSystem">;
  study: Study;
  displayModel: DisplayModel;
  /** The last run as it is stored, on the solver's yield basis; null before the first one. */
  result: (Pick<ResultData, "activeVariantId" | "fields" | "summary" | "variantRefs" | "variants"> & { runId: string; outdatedBy: string | null }) | null;
}

const RANK: Record<Verdict, number> = { yes: 0, probably: 1, undecided: 2, no: 3 };
const WORDS: Record<Verdict, string> = { yes: "Yes", probably: "Probably", undecided: "Undecided", no: "No" };
/** From the first a reader has to see to the last. */
const CHECK_STATES: readonly CheckState[] = ["concern", "open", "assumed", "info", "ok"];

/**
 * The one answer of every analysis that is not a plain static one, for which
 * `answerFor` speaks. Null where this study has none.
 */
export function analysisAnswerFor(input: AnalysisAnswerInput): AnalysisAnswer | null {
  const { study, result } = input;
  const goal = goalOf(study);
  const answer = (kind: AnswerKind, word: string, rest: Partial<AnalysisAnswer>): AnalysisAnswer => ({
    kind, word, sentence: "", line: "", reasons: [], buttons: [], goal, isStartingGoal: isStartingGoal(study), goals: [], figuresAreUnreal: false, checks: [], ...rest
  });
  if (!result) return study.type === "static_stress" || study.type === "unsupported" ? null : answer("not_run", "Not run yet", { buttons: [{ action: { id: "run" }, label: "Run simulation" }] });
  const definition = definitionFor(study, result.summary);
  if (!definition || !judgedByRule(study, { data: result })) return null;

  const compare = comparisonFor(input);
  const runs = solvedRuns(input, goal).map((run): SolvedRun => ({ ...run, elsewhere: compare(run, true).record }));
  const tier = classifyResultProvenance(result.summary.provenance);
  if (tier !== "production_fea" && tier !== "imported_file") {
    if (result.outdatedBy) return answer("outdated", "Outdated", { sentence: result.outdatedBy, buttons: [{ action: { id: "run_again" }, label: "Run again" }] });
    const chip = resultTierChip(result.summary.provenance);
    const impossible = definition.impossible?.(runs[0]!);
    return answer("about", chip.label, { checks: impossible ? [impossible] : [], sentence: definition.plain(runs[0]!)[0], line: chip.description, reasons: [chip.description], goals: askedOf(definition, goal).map((key) => unjudged(definition, key, runs[0]!)), buttons: [{ action: { id: "run" }, label: "Run simulation" }] });
  }
  const judged = judge(definition, runs, compare, unopenedCases(result));
  if (!result.outdatedBy) return answer(judged.kind, judged.word, judged);
  return answer("outdated", "Outdated", {
    sentence: result.outdatedBy,
    line: `Before the change: ${[judged.word && `${judged.word}.`, judged.sentence].filter(Boolean).join(" ")}`,
    buttons: [{ action: { id: "run_again" }, label: "Run again" }],
    figuresAreUnreal: judged.figuresAreUnreal,
    goals: judged.goals.map((item) => ({
      ...item, state: "open", reasons: [],
      readings: item.readings.map((reading) => ({ ...reading, state: "open" })),
      cases: item.cases.map((solved) => ({ ...solved, state: "open" }))
    })),
    checks: judged.checks
  });
}

/* ---- The rule ---- */

type Judged = Pick<AnalysisAnswer, "kind" | "word" | "sentence" | "line" | "reasons" | "buttons" | "goals" | "limit" | "figuresAreUnreal" | "checks">;

interface JudgedRun {
  run: SolvedRun;
  checks: DefinedCheck[];
  concern?: DefinedCheck;
}

/** The run of another mesh a case can be compared with. */
type Comparison = (run: SolvedRun, isWorstCase: boolean) => ReturnType<typeof secondMesh>;

interface JudgedGoal extends Omit<AnalysisGoal, "decides" | "cases"> {
  run: SolvedRun;
  met: boolean;
  spoken: SpokenGoal;
  /** The value that decides, where it is compared with the one of another mesh. */
  compared?: Reading;
  /** What the other mesh says of a miss. */
  otherMesh: string;
}

const askedOf = (definition: AnalysisDefinition, goal: StudyGoal) => (Object.keys(definition.goals) as GoalKey[]).filter((key) => goal[key] !== undefined);

function askedText(definition: AnalysisDefinition, key: GoalKey, { goal, unitSystem }: SolvedRun): string {
  const limit = goal[key]!;
  const { text } = definition.goals[key]!;
  return typeof limit === "number" ? text(limit, unitSystem) : `${formatResultNumber(limit[0])} and ${text(limit[1], unitSystem)}`;
}

/** A goal that these figures cannot be held against. */
const unjudged = (definition: AnalysisDefinition, key: GoalKey, run: SolvedRun): AnalysisGoal => ({
  key, label: GOALS[key].label, found: "Not judged", asked: askedText(definition, key, run), state: "open", verdict: "undecided", decides: false, place: {}, reasons: [], readings: [], meshes: [], cases: []
});

function judge(definition: AnalysisDefinition, runs: readonly SolvedRun[], compare: Comparison, unopened: readonly DefinedCheck[]): Judged {
  const limitOf = (run: SolvedRun) => unloadedLimit(run) ?? definition.hardLimit?.(run);
  const cases = runs.map((run): JudgedRun => {
    const own = definition.checks(run);
    const checks = [...own, ...sharedChecks(run, limitOf(run)?.isUnreal).filter(({ id }) => own.every((check) => check.id !== id)), ...unopened];
    return { run, checks, concern: checks.find(({ state }) => state === "concern") };
  });
  const givesWay = cases.filter(({ run }) => limitOf(run)?.isUnreal);
  const keys = askedOf(definition, runs[0]!.goal);
  const stop = cases.flatMap(({ run, concern }) => {
    const limit = limitOf(run);
    return limit ? [{ ...limit, concern }] : [];
  }).sort((left, right) => RANK[right.kind] - RANK[left.kind])[0];
  // Every case is asked, and the one that does worst answers.
  const figuresAreUnreal = stop?.isUnreal === true;
  // Of a run that stopped early nothing is known but the misses that more load cannot undo.
  const missedAlready = (key: GoalKey) => (stop?.kind === "undecided" ? cases : [])
    .flatMap((solved) => {
      const { run } = solved;
      const onBoth = judgeGoal(definition, key, solved, compare(run, true), true);
      if (!limitOf(run)) return onBoth;
      if (!definition.goals[key]!.staysMissed?.(run)) return [];
      const alone = judgeGoal(definition, key, solved, {}, true);
      // The run of the other mesh carried the whole load, so only a lower value there speaks against this one.
      return onBoth.verdict !== "no" && onBoth.compared && onBoth.compared.other! < onBoth.compared.value ? [] : alone;
    })
    .filter(({ verdict }) => verdict === "no")
    .sort((left, right) => right.value! - left.value!);
  const inAllCases = figuresAreUnreal ? keys.map(missedAlready).filter(({ length }) => length > 0) : keys.map((key) => {
    const worst = worstRunFor(definition, key, runs);
    const worstFirst = [...cases].sort((left, right) => Number(right.run === worst) - Number(left.run === worst));
    return worstFirst.map((solved) => judgeGoal(definition, key, solved, compare(solved.run, solved.run === worst), solved.run === worst)).sort(byWeight);
  });
  const goals = inAllCases.map(([first]) => first!);
  const [top] = [...goals].sort(byWeight);
  // What the numbers miss for certain is missed, whatever cannot be told about the limit.
  const stops = stop !== undefined && !(stop.kind === "undecided" && top?.verdict === "no");
  const judged = inAllCases.map((solved): AnalysisGoal => {
    const { run: _run, met: _met, spoken: _spoken, compared: _compared, otherMesh: _otherMesh, ...item } = solved[0]!;
    return { ...item, decides: solved[0] === top && !stops, cases: casesOf(solved) };
  });
  const result = {
    figuresAreUnreal,
    goals: keys.map((asked) => judged.find(({ key }) => key === asked) ?? unjudged(definition, asked, runs[0]!)).map((item) => (stop?.fails && item.verdict !== "no" ? missedBy(stop.fails, stop.source, item) : item)),
    checks: [meshCheck(definition, runs[0]!, compare, goals, keys.length > 0 || figuresAreUnreal), ...mergedChecks(cases, figuresAreUnreal ? givesWay : cases, inAllCases.flatMap((solved) => solved.filter(({ verdict }) => verdict === solved[0]!.verdict)))]
  };

  if (stops) return { ...result, ...stoppedBy(stop!) };
  if (!top) {
    const [sentence, line] = definition.plain(runs[0]!, runs);
    const concern = cases.find((solved) => solved.concern)?.concern;
    return {
      ...result, kind: "figures", word: "", sentence, line: concern?.detail ?? line, reasons: concern ? [concern.detail] : [],
      buttons: [...(concern?.button ? [concern.button] : []), { action: { id: "set_goal" }, label: "Set a goal" }]
    };
  }
  const kind = top.verdict;
  const said = kind === "yes" ? goals : [top];
  const reasons = [...top.reasons, ...goals.flatMap((item) => (item === top ? [] : item.reasons))].sort((left, right) => RANK[right.to] - RANK[left.to]);
  const changes = goals.flatMap(({ run, key, compared }) => (compared && !definition.goals[key]!.isUnsettled?.(run) ? [compared.change!] : []));
  const line = top.reasons[0]?.text ?? said.map((item) => definition.line(item.run, item.spoken)).find(Boolean) ?? (kind === "no" ? top.otherMesh : "");
  return {
    ...result,
    kind,
    word: WORDS[kind],
    sentence: said.map(({ key, run, spoken }) => sentenceOf(definition, key, run, spoken)).join(" "),
    line: [line, kind === "yes" && changes.length ? agreement(Math.max(...changes)) : ""].filter(Boolean).join(" "),
    reasons: kind === "no" ? [] : [...new Set(reasons.map(({ text }) => text))],
    // Where nothing helps against the first reason, what helps against another does not change the word.
    buttons: top.reasons[0]?.buttons.length ? distinct(top.reasons.flatMap(({ buttons }) => buttons)).slice(0, kind === "undecided" ? 2 : 1) : []
  };
}

const byWeight = (left: JudgedGoal, right: JudgedGoal) => RANK[right.verdict] - RANK[left.verdict] || Number(left.met) - Number(right.met);

function stoppedBy({ kind, sentence, line, button, source, concern }: HardLimit & { concern?: DefinedCheck }): Pick<Judged, "kind" | "word" | "sentence" | "line" | "reasons" | "buttons" | "limit"> {
  // A solve that failed says little about why the part does.
  const second = concern?.detail ?? line;
  return { kind, word: WORDS[kind], sentence, line: second, reasons: kind === "no" ? [] : [second], buttons: [concern?.button ?? button].flatMap((item) => item ?? []), ...(source ? { limit: source } : {}) };
}

/** No goal reads as met or open while the part fails. */
const missedBy = (found: string, source: LimitSource | undefined, { key, label, asked, cases }: AnalysisGoal): AnalysisGoal => {
  const { place = {}, timeSeconds, frequencyHz } = source ?? {};
  return {
    key, label, asked, found, place, state: "missed", verdict: "no", decides: false, readings: [], meshes: [], reasons: [],
    ...(timeSeconds === undefined ? {} : { timeSeconds }), ...(frequencyHz === undefined ? {} : { frequencyHz }),
    cases: cases.map((item) => (item.variantId === place.variantId ? { ...item, state: "missed" } : item))
  };
};

const sentenceOf = (definition: AnalysisDefinition, key: GoalKey, run: SolvedRun, spoken: SpokenGoal) => (Number.isNaN(spoken.value) ? missingOf(definition, key, run)[0] : definition.goals[key]!.say(spoken, run));
const missingOf = (definition: AnalysisDefinition, key: GoalKey, run: SolvedRun) => definition.goals[key]!.missing ?? definition.plain(run);

const agreement = (change: number) => (change < 0.001 ? "Two meshes agree to better than 0.1%." : `Two meshes agree within ${within(change)}.`);
const within = (change: number) => `${formatResultNumber(roundedUp(change) * 100)}%`;

const distinct = (buttons: readonly AnalysisButton[]) => buttons.filter(({ label }, index) => buttons.findIndex((other) => other.label === label) === index);

/** How far a value is on the good side of its limit; below zero on the bad one. */
function slackOf(sense: "at_least" | "at_most" | "outside", value: number, limit: number | readonly [number, number]): number {
  if (typeof limit !== "number") return distanceFromBand(value, limit);
  return sense === "at_least" ? value - limit : limit - value;
}

const casesOf = (solved: readonly JudgedGoal[]): AnalysisGoal["cases"] => (solved.length < 2 ? [] : solved.map(({ run, value, found, state, place }) => ({
  variantId: run.variantId!, caseName: run.caseName!, ...(value === undefined ? {} : { value }), found, state, place
})));

/** The first one, if several do as badly. A miss at a corner or support edge alone, which nothing settles, comes after one of the rest of the part. */
function worstRunFor(definition: AnalysisDefinition, key: GoalKey, runs: readonly SolvedRun[]): SolvedRun {
  const { values, place } = definition.goals[key]!;
  const { sense } = GOALS[key];
  const slack = (run: SolvedRun) => Math.min(...values(run).map((value) => slackOf(sense, value, run.goal[key]!)));
  const isSettledMiss = (run: SolvedRun) => slack(run) < 0 && (place?.(run).region ?? "rest") === "rest";
  return runs.reduce((worst, run) => {
    const order = Number(isSettledMiss(run)) - Number(isSettledMiss(worst));
    return order > 0 || (order === 0 && slack(run) < slack(worst)) ? run : worst;
  });
}

interface Reading {
  value: number;
  other?: number;
  /** Between the two meshes, as a share of the value. */
  change?: number;
  /** How far the true value can lie from this one. */
  room: number;
  settles: boolean;
}

/** What each value of a goal is worth on this mesh. Null where there is none to compare. */
function readingsOf(definition: AnalysisDefinition, key: GoalKey, run: SolvedRun, record: RunHistoryRecord | undefined): Reading[] | null {
  const goal = definition.goals[key]!;
  const values = goal.values(run);
  if (!values.length || !values.every(Number.isFinite)) return null;
  const others = record && goal.recorded(record, run);
  return values.map((value, index): Reading => {
    const scale = Math.abs(goal.scale?.(run) ?? value);
    const other = others?.[index];
    if (other === undefined) return { value, room: goal.tolerance * scale, settles: false };
    const room = meshRoom({ value, mesh: run.summary.solveRecord!.mesh }, { value: other, mesh: record!.mesh! });
    return { value, other, change: value === other ? 0 : scale ? Math.abs(value - other) / scale : 1, room, settles: room <= goal.tolerance * scale };
  });
}

function judgeGoal(definition: AnalysisDefinition, key: GoalKey, { run, checks, concern }: JudgedRun, comparison: ReturnType<typeof secondMesh>, isWorstCase: boolean): JudgedGoal {
  const { text, values, place, moment, instead, isExact, isUnsettled } = definition.goals[key]!;
  const { label, sense } = GOALS[key];
  const { record } = comparison;
  const limit = run.goal[key]!;
  const asked = askedText(definition, key, run);
  const standsFor = instead?.(run) ?? null;
  // A better case has more room for the mesh than the worst one, which speaks for it.
  const readings = isWorstCase && !isExact?.(run) ? readingsOf(definition, key, run, record) : null;
  const weighed = (readings ?? values(run).map((value): Reading => ({ value, room: 0, settles: true }))).map((reading) => {
    const slack = slackOf(sense, reading.value, limit);
    const met = typeof limit !== "number" ? slack > 0 : sense === "at_least" ? isAtLeast(reading.value, limit) : isAtMost(reading.value, limit);
    return { ...reading, slack, met, turns: met ? slack < reading.room : -slack <= reading.room };
  });
  // Of several values the one that decides: the first sure miss, then what a finer mesh could turn, then the nearest.
  const [deciding] = [...weighed].sort((left, right) => Number(left.met) - Number(right.met) || (left.met ? Number(right.turns) - Number(left.turns) : Number(left.turns) - Number(right.turns)) || (left.met ? left.slack - right.slack : 0));
  // Of a solve that failed nothing else is worth saying.
  const reasons: GoalReason[] = [];
  if (concern) reasons.push({ checkId: concern.id, to: "undecided", text: concern.detail, buttons: concern.button ? [concern.button] : [] });
  const isFiner = record !== undefined && record.mesh!.elements > run.summary.solveRecord!.mesh.elements;
  const finish = (met: boolean, value: number, found: string): JudgedGoal => {
    const verdict = met ? reasons.reduce<Verdict>((worst, { to }) => (RANK[to] > RANK[worst] ? to : worst), "yes") : reasons.some(({ to }) => to === "undecided") ? "undecided" : "no";
    const state = verdict === "yes" || (verdict === "probably" && met) ? "met" : verdict === "no" ? "missed" : "open";
    const hasValue = !Number.isNaN(value) && standsFor === null;
    const compared = hasValue && deciding?.other !== undefined ? deciding : undefined;
    return {
      key, label, run, met, found, asked, verdict, state,
      ...(hasValue ? { value, ...moment?.(run, value) } : {}),
      ...(compared ? { compared } : {}),
      readings: hasValue ? weighed.map((reading) => ({ value: reading.value, ...moment?.(run, reading.value), state: state === "open" || reading.turns ? "open" : reading.met ? "met" : "missed", distance: reading.slack })) : [],
      meshes: compared ? [{ nodes: run.summary.solveRecord!.mesh.nodes, value }, { nodes: record!.mesh!.nodes, value: compared.other! }].sort((left, right) => left.nodes - right.nodes) : [],
      otherMesh: compared ? `It was ${text(compared.other!, run.unitSystem)} on the ${isFiner ? "finer" : "coarser"} mesh.` : notCompared(comparison),
      place: place?.(run) ?? (run.variantId ? { variantId: run.variantId, caseName: run.caseName } : {}),
      spoken: { key, value, found, asked, verdict },
      reasons: verdict === "no" ? [] : reasons.sort((left, right) => RANK[right.to] - RANK[left.to] || Number(right.buttons.length > 0) - Number(left.buttons.length > 0))
    };
  };
  if (!deciding) {
    reasons.push({ checkId: "value", to: "undecided", text: missingOf(definition, key, run)[1], buttons: [] });
    return finish(false, Number.NaN, "none");
  }

  const { value, other, met, turns, change, settles } = deciding;
  const meshDecides = readings !== null && !concern && !isUnsettled?.(run);
  const held: HeldValue = {
    key, value, met, limit: typeof limit === "number" ? limit : limit[1], agrees: readings !== null && settles,
    ...(other !== undefined ? { other: { value: other, isFiner } } : {})
  };
  const isCompared = change !== undefined;
  const byMesh = (to: GoalReason["to"], words: string) => reasons.push({ checkId: "meshes", to, text: words, buttons: [otherMeshButton(comparison, run)] });
  if (meshDecides && turns) byMesh("undecided", isCompared ? "It is too close to the goal: a finer mesh could still change the word." : "It is too close to the goal to tell on one mesh.");
  for (const { id, detail, button, touches, lowers } of concern ? [] : checks) {
    const lowering = !touches || touches.includes(key) ? lowers?.(held) : null;
    if (lowering) reasons.push({ checkId: id, to: lowering.to, text: lowering.text ?? detail, buttons: lowering.buttons ?? (button ? [button] : []) });
  }
  if (meshDecides && met && !settles) {
    byMesh("probably", isCompared ? `It still changes by ${formatPercent(change)} from mesh to mesh.` : notCompared(comparison));
  }
  const found = standsFor ?? text(value, run.unitSystem);
  // Rounding must not make a shortfall read as met.
  return finish(met, value, !met && found === asked ? `just ${sense === "at_least" ? "under" : "over"} ${asked}` : found);
}

function finerMeshButton({ study: { meshSettings }, unitSystem }: SolvedRun): AnalysisButton {
  const finer = finerMeshSizing(meshSettings);
  return { action: finer ? { id: "use_finer_mesh" } : { id: "go_to", step: "mesh" }, label: finerMeshLabel(finer, unitSystem) };
}

/** Why there is no value of another mesh. */
function notCompared({ record, refused }: ReturnType<typeof secondMesh>): string {
  if (record) return "The run on the other mesh has no value to compare with this one.";
  if (refused === "this") return "This mesh has too many poorly shaped elements to compare it with another.";
  if (refused === "other") return "The other mesh has too many poorly shaped elements to compare with.";
  if (refused === "file") return "The run on the other mesh came with a project file. Run it again to compare.";
  if (refused === "alike") return "The meshes of its runs are nearly the same size, so they show nothing about each other.";
  return "It was solved on one mesh only.";
}

/** Solves the mesh of a run from a file again, where its record names a preset; else the next finer one, by its size where the presets come out alike. */
function otherMeshButton({ fromFile, refused }: ReturnType<typeof secondMesh>, run: SolvedRun): AnalysisButton {
  const sizeMm = refused === "alike" ? elementSizeMm(run) : undefined;
  if (sizeMm !== undefined) {
    const finer = finerMeshSizing({ preset: run.study.meshSettings.preset, targetSizeMm: sizeMm })!;
    return { action: { id: "run_on_mesh", ...finer }, label: finerMeshLabel(finer, run.unitSystem) };
  }
  const name = fromFile?.setup.find(({ key }) => key === "mesh")?.parts[0];
  const preset = MESH_PRESETS.find((candidate) => candidate === name);
  return preset ? { action: { id: "run_on_mesh", preset }, label: finerMeshLabel({ preset }, run.unitSystem) } : finerMeshButton(run);
}

/** The cells of a plain block can be longer one way, and the mean of their sides says how fine it is. */
function elementSizeMm({ summary, study, displayModel }: SolvedRun): number | undefined {
  if (geometrySourceForStudy(study, displayModel)?.kind !== "structured_block") return summary.solveRecord?.mesh.elementSizeMm;
  const { x, y, z, units } = displayModel.dimensions!;
  const [along, across, up] = structuredBlockGrid(displayModel, study.meshSettings).divisions;
  return Math.cbrt((x * y * z) / (along * across * up)) * (units === "m" ? 1000 : 1);
}

/* ---- The list of checks ---- */

/** What another mesh says of what is asked, or of everything the analysis finds while nothing is. */
function meshCheck(definition: AnalysisDefinition, first: SolvedRun, compare: Comparison, asked: readonly JudgedGoal[], isAsked: boolean): AnalysisCheck {
  const lowers = asked.some(({ reasons }) => reasons.some(({ checkId }) => checkId === "meshes"));
  const compared = isAsked
    ? asked.flatMap(({ run, compared: reading }) => (reading ? [{ run, reading }] : []))
    : (Object.keys(definition.goals) as GoalKey[]).filter((key) => !definition.goals[key]!.isUnsettled?.(first)).flatMap((key) => (readingsOf(definition, key, first, compare(first, true).record) ?? []).flatMap((reading) => (reading.other === undefined ? [] : [{ run: first, reading }])));
  const run = compared[0]?.run ?? asked.find(({ reasons }) => reasons.some(({ checkId }) => checkId === "meshes"))?.run ?? first;
  const comparison = compare(run, true);
  const base = { id: "meshes", label: "Mesh check" };
  if (asked.length && asked.every(({ key, run: solved }) => definition.goals[key]!.isExact?.(solved))) return { ...base, state: "ok", value: "Not needed", detail: "What is asked for follows from the temperatures that were typed in, whatever the mesh." };
  if (!compared.length) {
    const detail = comparison.refused ? notCompared(comparison) : "Run the study again with a finer mesh. The two runs are then compared automatically.";
    return { ...base, state: lowers || !isAsked ? "open" : "info", value: "Not compared", detail, button: otherMeshButton(comparison, run) };
  }
  const change = Math.max(...compared.map(({ reading }) => reading.change!));
  const beside = definition.unsettledShare?.(run) ?? null;
  const settles = compared.every(({ reading }) => reading.settles);
  const nodes = [comparison.record!.mesh!.nodes, run.summary.solveRecord!.mesh.nodes].sort((left, right) => left - right).map((count) => count.toLocaleString());
  return {
    ...base,
    state: lowers || !settles || beside !== null ? "open" : "ok",
    value: !settles ? `Changes by ${formatPercent(change)}` : beside !== null ? `Yielding changes by ${formatPercent(beside)}` : change < 0.001 ? "Agrees" : `Agrees within ${within(change)}`,
    detail: `Runs on ${nodes[0]} and ${nodes[1]} nodes with the same setup. What is asked for ${settles ? "hardly changes" : "still changes with a finer mesh"}${beside === null ? "" : `${settles ? ", but" : ", and"} the load at which the material yields does`}.`,
    ...(settles && !lowers ? {} : { button: finerMeshButton(run) })
  };
}

/** One list for all load cases, each line from the one of `speaking` where it counts most. `judged` has what the word of each goal hangs on. */
function mergedChecks(cases: readonly JudgedRun[], speaking: readonly JudgedRun[], judged: readonly JudgedGoal[]): AnalysisCheck[] {
  const stated = cases.map(({ run, checks }) => checks.map(({ touches: _touches, lowers: _lowers, loweredState, ...check }): AnalysisCheck => {
    const isLowering = judged.some((item) => item.run === run && item.reasons.some(({ checkId }) => checkId === check.id));
    return { ...check, state: isLowering && (check.state === "ok" || check.state === "info") ? loweredState ?? "open" : check.state };
  }));
  const all = stated.flatMap((checks, index) => checks.map((check) => ({ check, solved: cases[index]! })));
  const own = all.filter(({ solved }) => speaking.includes(solved));
  return [...new Set(own.map(({ check }) => check.id))].map((id) => {
    const lines = all.filter(({ check }) => check.id === id);
    const { check, solved } = own.filter((line) => line.check.id === id).reduce((worst, line) => (CHECK_STATES.indexOf(line.check.state) < CHECK_STATES.indexOf(worst.check.state) ? line : worst));
    const isSameEverywhere = lines.length === cases.length && lines.every((line) => line.check.state === check.state && line.check.value === check.value);
    return isSameEverywhere ? check : { ...check, label: `${check.label}${forCase(solved.run.caseName)}` };
  });
}

/* ---- What was run ---- */

/** Each load case and combination; the envelope only repeats their extremes. */
function solvedRuns({ project, study, displayModel, result }: AnalysisAnswerInput, goal: StudyGoal): SolvedRun[] {
  const { summary: shown, activeVariantId, fields, outdatedBy } = result!;
  const { unitSystem } = project;
  const all = caseSummaries(result!).filter(({ kind }) => kind !== "envelope");
  const solved = all.flatMap(({ summary, ...variant }) => (summary ? [{ summary, variant }] : []));
  const isOneOfSeveral = all.length > 1;
  const basis = resolveSafetyFactorBasis({ study, customMaterials: project.customMaterials, displayModel, unitSystem });
  const bucklingStudies = new Set(project.studies.filter(({ type }) => type === "linear_buckling").map(({ id }) => id));
  const bucklingWasRun = project.runHistory?.some(({ studyId }) => bucklingStudies.has(studyId)) ?? false;
  const assigned = new Set(study.materialAssignments.map(({ materialId }) => materialId));
  const materials = materialCatalog(project.customMaterials).filter(({ id }) => assigned.has(id));
  const entries: Array<{ summary: ResultSummary; variant?: RunVariantRef }> = solved.length ? solved : [{ summary: shown }];
  return entries.map(({ summary, variant }): SolvedRun => ({
    summary, study, displayModel, unitSystem, goal, materials, bucklingWasRun,
    quality: assessResultQuality({ summary, study, displayModel, unitSystem }).lines,
    factorBasis: basis.factor,
    isCurrent: outdatedBy === null,
    ...(variant && isOneOfSeveral ? { variantId: variant.id, caseName: variant.name } : {}),
    // Runs of earlier versions did not keep it, so only the shown one can tell.
    worstMomentSeconds: (isStructuralResultSummary(summary) ? summary.solveRecord?.stress?.worstMomentSeconds : undefined) ?? (!variant || variant.id === activeVariantId ? worstSavedMoment(summary, fields) : undefined)
  })).sort((left, right) => loadCarried(left) - loadCarried(right) || factorIn(left) - factorIn(right));
}

const loadCarried = ({ summary }: SolvedRun) => (isStructuralResultSummary(summary) ? carriedShare(summary) : 1);
const factorIn = ({ summary }: SolvedRun) => (isStructuralResultSummary(summary) ? summary.safetyFactor : 0);

/** Runs over time of earlier versions kept the figures of a case only with the case itself. */
function unopenedCases(result: Pick<ResultData, "variantRefs" | "variants">): DefinedCheck[] {
  const missing = caseSummaries(result).find(({ kind, summary }) => kind !== "envelope" && !summary);
  if (!missing) return [];
  const button: AnalysisButton = { action: { id: "show_result", variantId: missing.id }, label: `Show ${missing.name}` };
  return [{
    id: "cases", state: "open", label: "Other load cases", value: "Not looked at", detail: "What this load case gave is not known until it is shown. It can do worse.", button,
    lowers: ({ met }) => (met ? { to: "undecided", buttons: [button] } : null)
  }];
}

/** The same setup on another mesh, from the records of the study. */
function comparisonFor({ project, study, displayModel, result }: AnalysisAnswerInput): Comparison {
  const records = runRecordsOf(project, study.id);
  const { runId, outdatedBy, variants } = result!;
  // A changed study no longer says what its last run solved; the record of that run does.
  const fingerprint = outdatedBy ? records.find((record) => record.runId === runId)?.setupFingerprint : setupFingerprint(project, study, displayModel);
  const envelope = variants.find(({ kind }) => kind === "envelope")?.name ?? ENVELOPE_NAME;
  return ({ summary, caseName }, isWorstCase) => secondMesh(summary.solveRecord?.mesh, fingerprint, records.filter((record) => record.caseName === caseName || (isWorstCase && record.caseName === envelope)));
}
