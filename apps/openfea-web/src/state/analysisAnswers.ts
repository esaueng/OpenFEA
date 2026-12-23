import { classifyResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, ResultField, ResultSummary, RunHistoryRecord, RunVariantRef, Study, StudyGoal } from "@openfea/schema";
import { formatPercent } from "../meshConvergenceAnalysis";
import { resultTierChip } from "../resultProvenance";
import { assessResultQuality } from "../resultQuality";
import { runRecordsOf } from "../runHistory";
import { resolveSafetyFactorBasis } from "../safetyFactorBasis";
import { formatResultNumber } from "../unitDisplay";
import {
  analysisGoalOf, definitionFor, distanceFromBand, roundedUp, sharedChecks,
  type AnalysisButton, type AnalysisCheck, type CheckState, type DefinedCheck, type GoalKey, type HardLimit, type HeldValue, type SolvedRun, type SpokenGoal, type Verdict
} from "./analysisDefinitions";
import { forCase, type AnswerKind, type AnswerPlace, type GoalState } from "./answer";
import { finerMeshLabel, finerMeshSizing } from "./meshCommands";
import { meshRoom, secondMesh } from "./meshRoom";
import type { ResultData } from "./resultSession";
import { setupFingerprint } from "./runInputs";

type AnalysisDefinition = NonNullable<ReturnType<typeof definitionFor>>;

/** Why a goal does not get the best word, and the check that says so. */
export interface GoalReason {
  checkId: string;
  to: "probably" | "undecided";
  text: string;
  buttons: readonly AnalysisButton[];
}

/** One thing that is asked, at the load case that does worst by it. */
export interface AnalysisGoal {
  key: GoalKey;
  /** In the units of the stored goal; absent where the run has none. */
  value?: number;
  found: string;
  asked: string;
  state: GoalState;
  verdict: Verdict;
  place: AnswerPlace;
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
  const goal = analysisGoalOf(study);
  const answer = (kind: AnswerKind, word: string, rest: Partial<AnalysisAnswer>): AnalysisAnswer => ({
    kind, word, sentence: "", line: "", reasons: [], buttons: [], goal, isStartingGoal: study.type !== "unsupported" && !study.goal, goals: [], checks: [], ...rest
  });
  if (!result) return study.type === "static_stress" || study.type === "unsupported" ? null : answer("not_run", "Not run yet", { buttons: [{ action: { id: "run" }, label: "Run simulation" }] });
  const definition = definitionFor(study, result.summary);
  if (!definition) return null;

  const runs = solvedRuns(input, goal);
  const tier = classifyResultProvenance(result.summary.provenance);
  if (tier !== "production_fea" && tier !== "imported_file") {
    const chip = resultTierChip(result.summary.provenance);
    return answer("about", chip.label, { sentence: definition.plain(runs[0]!)[0], line: chip.description, reasons: [chip.description], buttons: [{ action: { id: "run" }, label: "Run simulation" }] });
  }
  const judged = judge(definition, runs, comparisonFor(input), unopenedCases(result));
  if (!result.outdatedBy) return answer(judged.kind, judged.word, judged);
  return answer("outdated", "Outdated", {
    sentence: result.outdatedBy,
    line: `Before the change: ${[judged.word && `${judged.word}.`, judged.sentence].filter(Boolean).join(" ")}`,
    buttons: [{ action: { id: "run_again" }, label: "Run again" }],
    goals: judged.goals.map((item) => ({ ...item, state: "open", reasons: [] })),
    checks: judged.checks
  });
}

/* ---- The rule ---- */

type Judged = Pick<AnalysisAnswer, "kind" | "word" | "sentence" | "line" | "reasons" | "buttons" | "goals" | "checks">;

interface JudgedRun {
  run: SolvedRun;
  checks: DefinedCheck[];
  concern?: DefinedCheck;
}

/** The run of another mesh a case can be compared with. */
type Comparison = (run: SolvedRun, isWorstCase: boolean) => ReturnType<typeof secondMesh>;

interface JudgedGoal extends AnalysisGoal {
  run: SolvedRun;
  met: boolean;
  spoken: SpokenGoal;
  /** The largest difference between the two meshes, where there are two. */
  change?: number;
}

function judge(definition: AnalysisDefinition, runs: readonly SolvedRun[], compare: Comparison, unopened: readonly DefinedCheck[]): Judged {
  const cases = runs.map((run): JudgedRun => {
    const own = definition.checks(run);
    const checks = [...own, ...sharedChecks(run).filter(({ id }) => own.every((check) => check.id !== id)), ...unopened];
    return { run, checks, concern: checks.find(({ state }) => state === "concern") };
  });
  const keys = (Object.keys(definition.goals) as GoalKey[]).filter((key) => runs[0]!.goal[key] !== undefined);
  const stop = cases.flatMap(({ run, concern }) => {
    const limit = definition.hardLimit?.(run);
    return limit ? [{ ...limit, concern }] : [];
  }).sort((left, right) => RANK[right.kind] - RANK[left.kind])[0];
  // Every case is asked, and the one that does worst answers.
  const inAllCases = stop?.isUnreal ? [] : keys.map((key) => {
    const worst = worstRunFor(definition, key, runs);
    const worstFirst = [...cases].sort((left, right) => Number(right.run === worst) - Number(left.run === worst));
    return worstFirst.map((solved) => judgeGoal(definition, key, solved, compare(solved.run, solved.run === worst), solved.run === worst)).sort(byWeight);
  });
  const goals = inAllCases.map(([first]) => first!);
  const checks = [meshCheck(definition, keys, runs, compare, inAllCases.flat()), ...mergedChecks(cases, inAllCases.flat())];
  const result = { goals: goals.map(({ run: _run, met: _met, spoken: _spoken, change: _change, ...item }) => item), checks };
  const [top] = [...goals].sort(byWeight);

  // What the numbers miss for certain is missed, whatever cannot be told about the limit.
  if (stop && !(stop.kind === "undecided" && top?.verdict === "no")) return { ...result, ...stoppedBy(stop) };
  if (!top) {
    const [sentence, line] = definition.plain(runs[0]!);
    const concern = cases.find((solved) => solved.concern)?.concern;
    return {
      ...result, kind: "figures", word: "", sentence, line: concern?.detail ?? line, reasons: concern ? [concern.detail] : [],
      buttons: [...(concern?.button ? [concern.button] : []), { action: { id: "set_goal" }, label: "Set a goal" }]
    };
  }
  const kind = top.verdict;
  const said = kind === "yes" ? goals : [top];
  const reasons = [...top.reasons, ...goals.flatMap((item) => (item === top ? [] : item.reasons))].sort((left, right) => RANK[right.to] - RANK[left.to]);
  const changes = goals.flatMap(({ change }) => (change === undefined ? [] : [change]));
  const line = top.reasons[0]?.text ?? said.map((item) => definition.line(item.run, item.spoken)).find(Boolean);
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

function stoppedBy({ kind, sentence, line, button, concern }: HardLimit & { concern?: DefinedCheck }): Omit<Judged, "goals" | "checks"> {
  // A solve that failed says little about why the part does.
  const second = concern?.detail ?? line;
  return { kind, word: WORDS[kind], sentence, line: second, reasons: kind === "no" ? [] : [second], buttons: [concern?.button ?? button].flatMap((item) => item ?? []) };
}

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

/** The first one, if several do as badly. */
function worstRunFor(definition: AnalysisDefinition, key: GoalKey, runs: readonly SolvedRun[]): SolvedRun {
  const { sense, values } = definition.goals[key]!;
  const slack = (run: SolvedRun) => Math.min(...values(run).map((value) => slackOf(sense, value, run.goal[key]!)));
  return runs.reduce((worst, run) => (slack(run) < slack(worst) ? run : worst));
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
    const room = meshRoom({ value, mesh: run.summary.solveRecord!.mesh }, { value: other, mesh: record!.mesh! }, goal.order);
    return { value, other, change: value === other ? 0 : scale ? Math.abs(value - other) / scale : 1, room, settles: room <= goal.tolerance * scale };
  });
}

function judgeGoal(definition: AnalysisDefinition, key: GoalKey, { run, checks, concern }: JudgedRun, { record, refused }: ReturnType<typeof secondMesh>, isWorstCase: boolean): JudgedGoal {
  const { sense, text, values, place, isUnsettled } = definition.goals[key]!;
  const limit = run.goal[key]!;
  const asked = typeof limit === "number" ? text(limit, run.unitSystem) : `${formatResultNumber(limit[0])} and ${text(limit[1], run.unitSystem)}`;
  // A better case has more room for the mesh than the worst one, which speaks for it.
  const readings = isWorstCase ? readingsOf(definition, key, run, record) : null;
  const weighed = (readings ?? values(run).map((value): Reading => ({ value, room: 0, settles: true }))).map((reading) => {
    const slack = slackOf(sense, reading.value, limit);
    const met = typeof limit === "number" ? slack >= 0 : slack > 0;
    return { ...reading, slack, met, turns: met ? slack < reading.room : -slack <= reading.room };
  });
  // Of several values the one that decides: the first sure miss, then what a finer mesh could turn, then the nearest.
  const [deciding] = weighed.sort((left, right) => Number(left.met) - Number(right.met) || (left.met ? Number(right.turns) - Number(left.turns) : Number(left.turns) - Number(right.turns)) || (left.met ? left.slack - right.slack : 0));
  // Of a solve that failed nothing else is worth saying.
  const reasons: GoalReason[] = [];
  if (concern) reasons.push({ checkId: concern.id, to: "undecided", text: concern.detail, buttons: concern.button ? [concern.button] : [] });
  const finish = (met: boolean, value: number, found: string): JudgedGoal => {
    const verdict = met ? reasons.reduce<Verdict>((worst, { to }) => (RANK[to] > RANK[worst] ? to : worst), "yes") : reasons.some(({ to }) => to === "undecided") ? "undecided" : "no";
    const changes = weighed.flatMap(({ change }) => change ?? []);
    return {
      key, run, met, found, asked, verdict,
      ...(Number.isNaN(value) ? {} : { value }),
      ...(changes.length && !isUnsettled?.(run) ? { change: Math.max(...changes) } : {}),
      state: verdict === "yes" || (verdict === "probably" && met) ? "met" : verdict === "no" ? "missed" : "open",
      place: place?.(run) ?? (run.variantId ? { variantId: run.variantId, caseName: run.caseName } : {}),
      spoken: { key, value, found, asked, verdict },
      reasons: verdict === "no" ? [] : reasons.sort((left, right) => RANK[right.to] - RANK[left.to] || Number(right.buttons.length > 0) - Number(left.buttons.length > 0))
    };
  };
  if (!deciding) {
    reasons.push({ checkId: "value", to: "undecided", text: missingOf(definition, key, run)[1], buttons: [] });
    return finish(false, Number.NaN, "none");
  }

  const { value, other, met, turns, change } = deciding;
  const settles = weighed.every((reading) => reading.settles);
  const meshDecides = readings !== null && !concern && !isUnsettled?.(run);
  const held: HeldValue = {
    key, value, met, limit: typeof limit === "number" ? limit : limit[1], agrees: readings !== null && settles,
    ...(other !== undefined ? { other: { value: other, isFiner: record!.mesh!.elements > run.summary.solveRecord!.mesh.elements } } : {})
  };
  const isCompared = change !== undefined;
  const byMesh = (to: GoalReason["to"], words: string) => reasons.push({ checkId: "meshes", to, text: words, buttons: [finerMeshButton(run)] });
  if (meshDecides && turns) byMesh("undecided", isCompared ? "It is too close to the goal: a finer mesh could still change the word." : "It is too close to the goal to tell on one mesh.");
  for (const { id, detail, button, touches, lowers } of concern ? [] : checks) {
    const lowering = !touches || touches.includes(key) ? lowers?.(held) : null;
    if (lowering) reasons.push({ checkId: id, to: lowering.to, text: lowering.text ?? detail, buttons: lowering.buttons ?? (button ? [button] : []) });
  }
  if (meshDecides && met && !settles) {
    byMesh("probably", isCompared
      ? `It still changes by ${formatPercent(change)} from mesh to mesh.`
      : refused === "this" ? "This mesh has too many poorly shaped elements to compare it with another." : refused ? "The other mesh has too many poorly shaped elements to compare with." : "It was solved on one mesh only.");
  }
  const found = text(value, run.unitSystem);
  // Rounding must not make a shortfall read as met.
  return finish(met, value, !met && found === asked ? `just ${sense === "at_least" ? "under" : "over"} ${asked}` : found);
}

function finerMeshButton({ study: { meshSettings }, unitSystem }: SolvedRun): AnalysisButton {
  const finer = finerMeshSizing(meshSettings);
  return { action: finer ? { id: "use_finer_mesh" } : { id: "go_to", step: "mesh" }, label: finerMeshLabel(finer, unitSystem) };
}

/* ---- The list of checks ---- */

/** What another mesh says of what is asked, or of everything the analysis finds while nothing is. */
function meshCheck(definition: AnalysisDefinition, asked: readonly GoalKey[], runs: readonly SolvedRun[], compare: Comparison, judged: readonly JudgedGoal[]): AnalysisCheck {
  const base = { id: "meshes", label: "Finer mesh" };
  const lowers = judged.some(({ reasons }) => reasons.some(({ checkId }) => checkId === "meshes"));
  const keys = asked.length ? asked : (Object.keys(definition.goals) as GoalKey[]);
  const compared = keys.flatMap((key) => {
    const run = asked.length ? worstRunFor(definition, key, runs) : runs[0]!;
    if (definition.goals[key]!.isUnsettled?.(run)) return [];
    const { record } = compare(run, true);
    const readings = readingsOf(definition, key, run, record);
    return record && readings?.every(({ change }) => change !== undefined) ? [{ readings, run, record }] : [];
  });
  const [first] = compared;
  if (!first) return { ...base, state: lowers || !asked.length ? "open" : "info", value: "Not compared", detail: "Two runs that differ only in the mesh are compared by themselves.", button: finerMeshButton(runs[0]!) };
  const readings = compared.flatMap((item) => item.readings);
  const change = Math.max(...readings.map((reading) => reading.change!));
  const settles = readings.every((reading) => reading.settles);
  const nodes = [first.record.mesh!.nodes, first.run.summary.solveRecord!.mesh.nodes].sort((left, right) => left - right).map((count) => count.toLocaleString());
  return {
    ...base,
    state: lowers || !settles ? "open" : "ok",
    value: settles ? (change < 0.001 ? "Agrees" : `Agrees within ${within(change)}`) : `Changes by ${formatPercent(change)}`,
    detail: `Runs on ${nodes[0]} and ${nodes[1]} nodes with the same setup. What is asked for ${settles ? "hardly changes" : "still changes with a finer mesh"}.`,
    ...(settles && !lowers ? {} : { button: finerMeshButton(first.run) })
  };
}

/** One list for all load cases, each line from the case where it counts most. */
function mergedChecks(cases: readonly JudgedRun[], judged: readonly JudgedGoal[]): AnalysisCheck[] {
  const stated = cases.map(({ run, checks }) => checks.map(({ touches: _touches, lowers: _lowers, loweredState, ...check }): AnalysisCheck => {
    const isLowering = judged.some((item) => item.run === run && item.reasons.some(({ checkId }) => checkId === check.id));
    return { ...check, state: isLowering && (check.state === "ok" || check.state === "info") ? loweredState ?? "open" : check.state };
  }));
  const ids = [...new Set(stated.flat().map(({ id }) => id))];
  return ids.map((id) => {
    const lines = stated.flatMap((checks, index) => checks.filter((check) => check.id === id).map((check) => ({ check, caseName: cases[index]!.run.caseName })));
    const { check, caseName } = lines.reduce((worst, line) => (CHECK_STATES.indexOf(line.check.state) < CHECK_STATES.indexOf(worst.check.state) ? line : worst));
    const isSameEverywhere = lines.every((line) => line.check.state === check.state && line.check.value === check.value);
    return isSameEverywhere ? check : { ...check, label: `${check.label}${forCase(caseName)}` };
  });
}

/* ---- What was run ---- */

/** Each load case and combination; the envelope only repeats their extremes. */
function solvedRuns({ project, study, displayModel, result }: AnalysisAnswerInput, goal: StudyGoal): SolvedRun[] {
  const { summary: shown, variants, variantRefs, activeVariantId, fields, outdatedBy } = result!;
  const { unitSystem } = project;
  const solved = variants.filter(({ kind }) => kind !== "envelope");
  const isOneOfSeveral = Math.max(solved.length, variantRefs.filter(({ kind }) => kind !== "envelope").length) > 1;
  const basis = resolveSafetyFactorBasis({ study, customMaterials: project.customMaterials, displayModel, unitSystem });
  const bucklingStudies = new Set(project.studies.filter(({ type }) => type === "linear_buckling").map(({ id }) => id));
  const bucklingWasRun = project.runHistory?.some(({ studyId }) => bucklingStudies.has(studyId)) ?? false;
  const entries: Array<{ summary: ResultSummary; variant?: RunVariantRef }> = solved.length ? solved.map((variant) => ({ summary: variant.summary, variant })) : [{ summary: shown }];
  return entries.map(({ summary, variant }): SolvedRun => ({
    summary, study, displayModel, unitSystem, goal, bucklingWasRun,
    quality: assessResultQuality({ summary, study, displayModel, unitSystem }).lines,
    factorBasis: basis.factor,
    isCurrent: outdatedBy === null,
    ...(variant && isOneOfSeveral ? { variantId: variant.id, caseName: variant.name } : {}),
    worstMomentSeconds: !variant || !isOneOfSeveral || variant.id === activeVariantId ? worstMoment(fields, summary) : undefined
  })).sort((left, right) => loadReached(left) - loadReached(right) || factorIn(left) - factorIn(right));
}

const loadReached = ({ summary }: SolvedRun) => (isStructuralResultSummary(summary) ? summary.nonlinear?.loadFraction : undefined) ?? 1;
const factorIn = ({ summary }: SolvedRun) => (isStructuralResultSummary(summary) ? summary.safetyFactor : 0);

/** When the lowest safety factor of the saved moments occurs. A moment without stress has a zero. */
function worstMoment(fields: readonly ResultField[], summary: ResultSummary): number | undefined {
  const lowest = isStructuralResultSummary(summary) ? summary.safetyFactor : 0;
  return fields.find(({ type, location, min }) => type === "safety_factor" && location === "element" && lowest > 0 && Math.abs(min - lowest) <= 1e-6 * lowest)?.timeSeconds;
}

/** After a reload only the shown case of a run over time is in memory. */
function unopenedCases({ variants, variantRefs }: Pick<ResultData, "variantRefs" | "variants">): DefinedCheck[] {
  const [missing] = variantRefs.filter(({ id, kind }) => kind !== "envelope" && variants.every((variant) => variant.id !== id));
  if (!missing) return [];
  const button: AnalysisButton = { action: { id: "show_case", variantId: missing.id }, label: `Show ${missing.name}` };
  return [{
    id: "cases", state: "open", label: "Other load cases", value: "Not looked at", detail: "Only one load case is in memory. Another one can do worse.", button,
    lowers: ({ met }) => (met ? { to: "undecided", buttons: [button] } : null)
  }];
}

/** The same setup on another mesh, from the records of the study. */
function comparisonFor({ project, study, displayModel, result }: AnalysisAnswerInput): Comparison {
  const records = runRecordsOf(project, study.id);
  const { runId, outdatedBy, variants } = result!;
  // A changed study no longer says what its last run solved; the record of that run does.
  const fingerprint = outdatedBy ? records.find((record) => record.runId === runId)?.setupFingerprint : setupFingerprint(project, study, displayModel);
  const envelope = variants.find(({ kind }) => kind === "envelope")?.name;
  return ({ summary, caseName }, isWorstCase) => secondMesh(summary.solveRecord?.mesh, fingerprint, records.filter((record) => record.caseName === caseName || (isWorstCase && record.caseName === envelope)));
}
