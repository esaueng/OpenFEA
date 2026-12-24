import { classifyResultProvenance, isBucklingResultSummary, isModalResultSummary, isStructuralResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { DisplayModel, ResultSummary, RunHistoryRecord, RunVariantRef, Study } from "@openfea/schema";
import { solvedLoadCaseId } from "../meshConvergence";
import { analyzeConvergence, analyzeRegionStress, formatPercent, type ConvergenceAnalysis } from "../meshConvergenceAnalysis";
import { carriedShare, formatPlasticStrain, givesWayAt, restBehindPeak, yieldsAnywhere } from "../resultAssessment";
import { resultTierChip } from "../resultProvenance";
import { isMovementRelative } from "../resultHeadlineLabels";
import { hasLetGo, isUnreal, definitionOf, factorLabel, figureChange, figureForUnits, JUDGED_FIGURES as STRESSES, runFigures, SAME_WITHIN, strengthText, type RunFigure, type RunFigureId } from "../runHistory";
import { setupChangesBetween, type RunSetup } from "../runSetup";
import { assessResultQuality, type QualityLine } from "../resultQuality";
import { resolveSafetyFactorBasis, YIELD_SAFETY_FACTOR_BASIS, type ResolvedSafetyFactorBasis } from "../safetyFactorBasis";
import { formatLength, formatResultMetric, formatResultNumber, lengthForUnits, stressForUnits, type UnitSystem } from "../unitDisplay";
import type { ResultMode } from "../workspaceViewTypes";
import { answerFor, judgedPeakOf, meshCheckOf, regionsOf, YIELDS, type Answer, type AnswerInput, type OpenPointId } from "./answer";
import { judgedByRule } from "./answerRule";
import { goalOf } from "./goals";

/** One load case, combination or envelope of a run. A run without them has one with an empty id. */
export interface ComparedCase {
  id: string;
  name: string;
  kind?: RunVariantRef["kind"];
  caseId?: string;
  combinationId?: string;
  /** Absent where only the figures of the run are left. */
  summary?: ResultSummary;
  /** In the solver's units, with the stress and the safety factor as the answer judges them. */
  figures: RunFigure[];
  /** Where the stress was found, in the solver frame. */
  pointMm?: [number, number, number];
}

/** What a run is judged by. */
export interface RunJudging {
  project: AnswerInput["project"];
  study: Study;
  displayModel: DisplayModel;
  setupFingerprint: string;
}

/** A run ready to compare, judged once for all its cases. */
export interface ComparedRun {
  runId: string;
  /** As sentences name it: "Run 3". */
  name: string;
  type: Study["type"];
  cases: ComparedCase[];
  record?: RunHistoryRecord;
  setup?: RunSetup;
  /** Absent where only the figures of the run are left. */
  judging?: RunJudging & { basis: ResolvedSafetyFactorBasis };
  /** Null for an analysis without a goal. */
  answer: Answer | null;
}

export interface ComparedSide {
  run: ComparedRun;
  /** One of `run.cases`. */
  caseId: string;
}

export interface Comparison {
  /** Why these two say nothing about each other. Nothing else is filled in then. */
  refused?: string;
  /** What both sides have, the most important first. */
  quantities: ComparedQuantity[];
  /** What the two are to each other: "Two cases of Run 3.", or what introduces `changes`. */
  relation: string;
  /** What the right side was set up differently from the left, in words. */
  changes: string[];
  /** What each side has of the first of them, where there are words for it: "Steel". */
  own?: { left: string; right: string };
  /** What makes the two not comparable, or only partly. */
  limits: ComparisonLimit[];
}

export interface ComparedQuantity {
  id: RunFigureId;
  label: string;
  /** What to draw for it. Absent for a frequency or a factor, which have no picture of their own. */
  mode?: ResultMode;
  /** With their units. */
  left: string;
  right: string;
  /** From left to right: "−62%", "+12.3°" or "same". Null where a change means nothing. */
  change: string | null;
  sentence: string;
}

export interface ComparisonLimit {
  id: "refused_change" | "doubtful" | "left_out" | "goals" | "mesh" | "geometry" | "only_figures" | "from_file" | "worst_frequency" | "twin_shapes" | "coldest";
  text: string;
  /** Absent where it is about all of them. */
  about?: readonly RunFigureId[];
}

/** From here on a ratio is told in times. */
const ALIKE_WITHIN = 1.05;
/** A mesh that can change a value by less than this is not worth a word. */
const NOTABLE_ROOM = 0.001;
/** Shapes whose frequencies or factors are closer than this can change places with the mesh. */
const TWINS_WITHIN = 0.01;
/** Beyond this a ratio says no more than the two values do. */
const LARGEST_RATIO = 1000;

const PLACE_NAMES: Record<OpenPointId, { own: string; both: string }> = {
  corner: { own: "its sharp corner", both: "the sharp corner" },
  held_edge: { own: "the edge of its held face", both: "the edge of the held face" }
};

interface FigureWords {
  mode?: ResultMode;
  /** Between the names of the sides, for the higher one. `times` reads "2.6 times". */
  times: (times: string) => string;
  alike: string;
  same: string;
  /** For values too far apart for a ratio: "Run 1 first vibrates at 120 Hz, Run 2 at 0 Hz." */
  each: { is: string; and: string };
  /** For a side where a zero is nothing at all, and for two of them. */
  zero?: { one: string; both: string };
}

const WORDS: Record<RunFigureId, FigureWords> = {
  stress: { mode: "stress", times: (times) => `is stressed ${times} as high as`, alike: "is stressed about as high as", same: "are stressed the same", each: { is: "is stressed up to", and: "up to" }, zero: { one: "not at all", both: "Neither is stressed" } },
  displacement: { mode: "displacement", times: (times) => `moves ${times} as far as`, alike: "moves about as far as", same: "move the same distance", each: { is: "moves", and: "" }, zero: { one: "not at all", both: "Neither moves" } },
  safety_factor: { mode: "safety_factor", times: (times) => `has ${times} the safety factor of`, alike: "has about the same safety factor as", same: "have the same safety factor", each: { is: "has a safety factor of", and: "of" } },
  resonance: { times: (times) => `is at its worst at ${times} the frequency of`, alike: "is at its worst at about the same frequency as", same: "are at their worst at the same frequency", each: { is: "is at its worst at", and: "at" } },
  frequency: { mode: "mode_shape", times: (times) => `first vibrates at ${times} the frequency of`, alike: "first vibrates at about the same frequency as", same: "first vibrate at the same frequency", each: { is: "first vibrates at", and: "at" } },
  load_factor: { mode: "mode_shape", times: (times) => `has ${times} the buckling load factor of`, alike: "has about the same buckling load factor as", same: "have the same buckling load factor", each: { is: "has a buckling load factor of", and: "of" } },
  temperature: { mode: "temperature", times: () => "", alike: "gets about as hot as", same: "get equally hot", each: { is: "gets up to", and: "up to" } },
  heat_flux: { times: (times) => `has ${times} the highest heat flux of`, alike: "has about the same highest heat flux as", same: "have the same highest heat flux", each: { is: "has a heat flux of up to", and: "of up to" }, zero: { one: "none", both: "Neither has a heat flux" } }
};

/** The figure that a picture is about, or none. */
export const figureOfMode = ({ figures }: ComparedCase, mode: ResultMode) => figures.find(({ id }) => WORDS[id as RunFigureId]?.mode === mode);

/** Where nothing but a strain is asked, the stress is judged by the goal a study starts with. */
function withoutStrainGoal(study: Study): Study {
  if (study.type !== "static_stress" || study.goal?.maxPlasticStrain === undefined) return study;
  const { maxPlasticStrain: _strain, ...others } = study.goal;
  return { ...study, goal: Object.keys(others).length ? others : undefined };
}

/** A run in which nothing yields has the stress of an elastic one, whatever strain is allowed. */
const isJudgedByRule = (study: Study, summary: ResultSummary, variants: ReadonlyArray<{ summary?: ResultSummary }>) => judgedByRule(withoutStrainGoal(study), { data: { summary, variants } });

/** Prepares a run from what is kept of it. `cases` are as they were solved. */
export function comparedRun({ runId, name, cases, judging, record, setup = record }: {
  runId: string;
  name: string;
  cases: ReadonlyArray<Omit<ComparedCase, "figures" | "pointMm" | "summary"> & { summary: ResultSummary }>;
  judging: RunJudging;
  record?: RunHistoryRecord;
  setup?: RunSetup;
}): ComparedRun {
  const { project, study, displayModel } = judging;
  const basis = resolveSafetyFactorBasis({ study, customMaterials: project.customMaterials, displayModel, unitSystem: project.unitSystem });
  const envelope = cases.find(({ kind }) => kind === "envelope");
  const variants = cases.flatMap(({ kind, ...item }) => (kind ? [{ ...item, kind, fields: [] }] : []));
  const { summary: worst } = envelope ?? cases[0]!;
  // Yielding is judged by another rule, which leaves no stress out.
  const answer = isJudgedByRule(study, worst, variants) ? null : answerFor({ project, study: withoutStrainGoal(study), displayModel, result: { summary: worst, variants, outdatedBy: null } });
  return {
    runId,
    name,
    type: study.type,
    cases: cases.map((item): ComparedCase => {
      const { summary } = item;
      if (!answer || !isStructuralResultSummary(summary)) {
        const pointMm = highestPointOf(summary);
        return { ...item, figures: rebased(runFigures(summary), basis.factor), ...(pointMm ? { pointMm } : {}) };
      }
      const judged = judgedPeakIn(item.kind === "envelope" ? decidingCase(cases, answer)?.summary : summary, answer.openPoints);
      const others = runFigures(summary).filter(({ id }) => !STRESSES.includes(id as RunFigureId));
      if (!judged) return { ...item, figures: others };
      const { stress, safetyFactor, pointMm } = judged.peak;
      return {
        ...item,
        figures: [
          { id: "stress", value: stress, units: summary.maxStressUnits },
          ...others,
          ...(safetyFactor !== undefined ? rebased([{ id: "safety_factor", value: safetyFactor, units: "" }], basis.factor) : [])
        ],
        ...(pointMm ? { pointMm } : {})
      };
    }),
    ...(record ? { record } : {}),
    ...(setup ? { setup } : {}),
    judging: { ...judging, basis },
    answer
  };
}

/** A run of which the history of the project has the figures, and nothing else is left. */
export function comparedRunOfRecord(name: string, type: Study["type"], record: RunHistoryRecord): ComparedRun {
  return { runId: record.runId, name, type, cases: [{ id: "", name: record.caseName ?? "", figures: record.figures }], record, setup: record, answer: null };
}

const rebased = (figures: RunFigure[], factor: number) => figures.map((figure) => (figure.id === "safety_factor" ? { ...figure, value: figure.value * factor } : figure));

const judgedPeakIn = (summary: ResultSummary | undefined, openPoints: Parameters<typeof judgedPeakOf>[1]) =>
  summary && isStructuralResultSummary(summary) ? judgedPeakOf(regionsOf(summary), openPoints) : undefined;

/** The case the envelope has its judged stress from. */
function decidingCase<Case extends Pick<ComparedCase, "id" | "kind">>(cases: readonly Case[], { judgedStress }: Answer): Case | undefined {
  const solved = cases.filter(({ kind }) => kind !== "envelope");
  return solved.length === 1 ? solved[0] : solved.find(({ id }) => id === judgedStress?.place.variantId);
}

/** Whether its highest stress and lowest factor count a corner or support edge that the answer of the other analyses leaves out. */
export const countsOpenPlaces = ({ judging, cases }: ComparedRun, { summary }: ComparedCase): boolean =>
  judging !== undefined && summary !== undefined && isStructuralResultSummary(summary) && isJudgedByRule(judging.study, summary, cases) && restBehindPeak(summary) !== undefined;

/** A load case is stored in another way once a load in it has a factor, but keeps its id. */
const columnIdOf = ({ id, caseId, combinationId }: ComparedCase) => caseId ?? combinationId ?? id;

/**
 * The cases two runs share: of one study the same case, of two studies the one with the same name.
 * The history has one case of a run: its envelope by name, or without a name the only one there was.
 */
export function sharedCases(left: ComparedRun, right: ComparedRun): Array<{ name: string; left: string; right: string }> {
  const isSameStudy = left.setup !== undefined && left.setup.studyId === right.setup?.studyId;
  const isShared = (item: ComparedCase, other: ComparedCase) => {
    if (!item.kind || !other.kind) return item.name === other.name || (left.cases.length === 1 && right.cases.length === 1 && [item, other].some(({ kind, name }) => !kind && !name));
    if (item.kind === "envelope" || other.kind === "envelope") return item.kind === other.kind;
    return isSameStudy ? columnIdOf(item) === columnIdOf(other) : item.name === other.name;
  };
  return left.cases.flatMap((item) => {
    const match = right.cases.find((other) => isShared(item, other));
    return match ? [{ name: match.name || item.name, left: item.id, right: match.id }] : [];
  });
}

/** The highest stress away from a sharp corner or a held edge, which a result of an earlier version does not always tell. */
const isJudgedStressUnknown = ({ run, caseId }: ComparedSide) =>
  run.answer !== null && !run.cases.find(({ id }) => id === caseId)?.figures.some(({ id }) => id === "stress");

/**
 * Of a run of the history only the highest values of the whole part are known, so a run that is
 * set against one is taken by the same: with the stress its answer leaves out, and against yield.
 */
export function onOneFooting<Side extends ComparedSide>(left: Side, right: Side): [Side, Side] {
  if ([left, right].every((side) => side.run.judging && !isJudgedStressUnknown(side))) return [left, right];
  const wholePart = ({ judging, ...run }: ComparedRun): ComparedRun => ({
    ...run,
    answer: null,
    ...(judging ? { judging: { ...judging, basis: YIELD_SAFETY_FACTOR_BASIS } } : {}),
    cases: run.cases.map((item) => (item.summary ? { ...item, figures: runFigures(item.summary), pointMm: highestPointOf(item.summary) } : item))
  });
  return [{ ...left, run: wholePart(left.run) }, { ...right, run: wholePart(right.run) }];
}

const highestPointOf = (summary: ResultSummary) => (isStructuralResultSummary(summary) ? summary.solveRecord?.stress?.peakPointMm : undefined);

export function compareRuns(left: ComparedSide, right: ComparedSide, unitSystem: UnitSystem): Comparison {
  const sides = named(...onOneFooting(left, right));
  const refused = whyRefused(sides);
  if (refused) return { refused, quantities: [], relation: "", changes: [], limits: [] };
  const rooms = meshRooms(sides);
  const otherRooms: MeshRooms = isSameMesh(sides) && isSameQuestion(sides, unitSystem) ? [0, 0] : [undefined, undefined];
  const loadShares = sides.map(loadFractionOf);
  const isApart = isJudgedApart(sides, unitSystem);
  const gaveWay = loadShares[0] === loadShares[1] ? undefined : `${sides.flatMap(({ name }, index) => (loadShares[index] === undefined ? [] : [`${name} gave way at ${loadShares[index]} of its load`])).join(", ")}, so the figures are not those of the full load.`;
  const relative = sides.filter(({ solved }) => solved.summary && isStructuralResultSummary(solved.summary) && isMovementRelative(solved.summary));
  const bases = sides.map(({ run }) => run.judging?.basis.shortLabel);
  const refusals: ComparisonLimit[] = [
    ...(gaveWay ? [{ id: "refused_change" as const, text: gaveWay }] : []),
    ...(relative.length ? [{ id: "refused_change" as const, text: `Nothing holds the part in some direction in ${listed(relative)}, so how far it moves there is not known.`, about: ["displacement" as const] }] : []),
    ...(bases[0] && bases[1] && bases[0] !== bases[1] ? [{ id: "refused_change" as const, text: `The safety factor is taken against another strength in each: ${bases[0]} in ${sides[0].name} and ${bases[1]} in ${sides[1].name}.`, about: ["safety_factor" as const] }] : [])
  ];
  const inCase = sharedCaseText(sides);
  const quantities = (Object.keys(WORDS) as RunFigureId[]).flatMap((id): ComparedQuantity[] => {
    const figures = sides.map(({ solved }) => solved.figures.find((figure) => figure.id === id));
    if (!figures[0] || !figures[1]) return [];
    const refusal = refusals.find(({ about }) => !about || about.includes(id));
    const quantity = comparedQuantity(id, sides, [figures[0], figures[1]], refusal?.text, STRESSES.includes(id) ? rooms.peak_stress : id === "displacement" ? rooms.displacement : otherRooms, unitSystem);
    if (refusal || !isApart || !STRESSES.includes(id)) return [{ ...quantity, sentence: `${inCase}${quantity.sentence}` }];
    // A ratio of two stresses that are not taken by the same rule would mislead.
    const sentence = [`${sides[0].name} and ${sides[1].name} are not judged by the same stress: ${valuesText(figureForUnits(figures[0], unitSystem), figureForUnits(figures[1], unitSystem))}.`, ...(id === "stress" ? sameLeftOutText(sides, unitSystem) : [])].join(" ");
    return [{ ...quantity, change: null, sentence: `${inCase}${sentence}` }];
  });
  const isStructural = quantities.some(({ id }) => id === "stress" || id === "displacement");
  return {
    quantities,
    ...changesBetween(sides, unitSystem),
    limits: [
      ...refusals,
      ...doubts(sides, loadShares[0], unitSystem),
      ...geometryLimit(sides),
      ...onlyFiguresLimits(sides, isStructural, sides.filter((_, index) => isJudgedStressUnknown([left, right][index]!))),
      ...leftOutLimits(sides, unitSystem),
      ...worstFrequencyLimit(sides),
      ...twinShapesLimit(sides),
      ...coldestLimit(sides, unitSystem),
      ...meshLimits(sides, rooms, isStructural, unitSystem),
      ...goalLimit(sides, unitSystem),
      ...fromFileLimit(sides)
    ]
  };
}

interface NamedSide {
  run: ComparedRun;
  solved: ComparedCase;
  name: string;
}

type Sides = readonly [NamedSide, NamedSide];

function named(...sides: [ComparedSide, ComparedSide]): Sides {
  const [left, right] = sides.map(({ run, caseId }) => ({ run, solved: run.cases.find(({ id }) => id === caseId) ?? run.cases[0]! }));
  const isSameRun = left!.run.runId === right!.run.runId;
  const isSameCase = left!.solved.name === right!.solved.name || (left!.run.cases.length === 1 && right!.run.cases.length === 1);
  const nameOf = ({ run, solved }: typeof left & object) => (isSameRun ? solved.name : isSameCase || !solved.name ? run.name : `${run.name} (${solved.name})`);
  return [{ ...left!, name: nameOf(left!) }, { ...right!, name: nameOf(right!) }];
}

/** Goes in front of a sentence that holds for one of several load cases of both runs, where another case can differ more. */
function sharedCaseText(sides: Sides): string {
  const [left, right] = sides;
  if (left.run.runId === right.run.runId || Math.max(left.run.cases.length, right.run.cases.length) < 2 || !isSameCase(sides)) return "";
  if (left.solved.kind === "envelope") return "Over all load cases, ";
  return left.solved.name && left.solved.name === right.solved.name ? `For ${left.solved.name}, ` : "";
}

/** What the sentences call the two. */
export function sideNames(left: ComparedSide, right: ComparedSide): [string, string] {
  const sides = named(left, right);
  return [sides[0].name, sides[1].name];
}

const listed = (sides: readonly NamedSide[]) => sides.map(({ name }) => name).join(" and ");

function whyRefused(sides: Sides): string | undefined {
  const [left, right] = sides;
  if (left.run.type !== right.run.type) return `${left.name} and ${right.name} are different analyses.`;
  const ends = sides.map(({ run, solved }) => endedEarly(run, solved));
  const unreal = sides.filter((_, index) => ends[index]);
  if (unreal.length) {
    const how = unreal.length > 1 && ends[0] !== ends[1] ? sides.map(({ name }, index) => `${name} ${ends[index]}`).join(" and ") : `${listed(unreal)} ${ends[0] ?? ends[1]}`;
    return `${how}, so ${unreal.length > 1 ? "they have" : "it has"} no figures to compare.`;
  }
  // A run of the history is always a computed one.
  const other = sides.find(({ solved: { summary } }) => summary && !["production_fea", "imported_file"].includes(classifyResultProvenance(summary.provenance)));
  return other ? `Only computed results can be compared, and ${other.name} is marked “${resultTierChip(other.solved.summary!.provenance).label}”.` : undefined;
}

/** How a run of a part that yields ended before the whole load in that case, or in any that an envelope is made of. Its figures are then those of no state the part can be in. */
export function endedEarly(run: ComparedRun, solved: ComparedCase): string | undefined {
  const words = (letGo: boolean) => (letGo ? "gave way before the whole load" : "stopped before the whole load");
  if (!run.judging) return run.record && isUnreal(run.record) ? words(hasLetGo(run.record)) : undefined;
  const early = (solved.kind === "envelope" ? run.cases : [solved]).flatMap(({ summary }) => (summary && isStructuralResultSummary(summary) && yieldsAnywhere(summary) && carriedShare(summary) < 1 ? [summary] : []));
  return early.length ? words(early.some((summary) => givesWayAt(summary) !== null)) : undefined;
}

/** The share of its load at which the part gave way, as text. */
function loadFractionOf({ run, solved }: NamedSide): string | undefined {
  const fractions = (solved.kind === "envelope" ? run.cases : [solved]).flatMap(({ summary }) => (summary && isStructuralResultSummary(summary) ? summary.nonlinear?.loadFraction ?? [] : []));
  const lowest = run.judging ? Math.min(1, ...fractions) : run.record?.loadFraction ?? 1;
  return lowest < 1 ? formatPercent(lowest) : undefined;
}

/** Measurements that can take the meaning from every figure of a run. */
const DOUBTFUL: ReadonlySet<QualityLine["id"]> = new Set(["equilibrium", "residual", "displacement_size", "time_step"]);

/** What is wrong with the figures of a side themselves. `gaveWayAt` is the share of the load where both gave way at the same. */
function doubts(sides: Sides, gaveWayAt: string | undefined, unitSystem: UnitSystem): ComparisonLimit[] {
  const gaveWay = gaveWayAt !== undefined && loadFractionOf(sides[1]) === gaveWayAt ? [`Both gave way at ${gaveWayAt} of their load, and these are the figures at that share.`] : [];
  const [left, right] = sides.map(({ run: { judging, cases }, solved }): string[] => {
    if (!judging) return [];
    const { project, study, displayModel } = judging;
    const summaries = (solved.kind === "envelope" ? cases.filter(({ kind }) => kind !== "envelope") : [solved]).flatMap(({ summary }) => summary ?? []);
    return [...new Set(summaries.flatMap((summary) => {
      const own = isJudgedByRule(study, summary, cases) ? null : answerFor({ project, study, displayModel, result: { summary, variants: [], outdatedBy: null } });
      const { lines } = assessResultQuality({ summary, study, displayModel, unitSystem });
      const isSweepTooShort = ({ id, status }: QualityLine) => id === "peak_in_sweep" && status !== "pass";
      return [
        ...[own?.sentence, ...(own?.reasons ?? [])].filter((text) => text === YIELDS),
        ...lines.filter((line) => (line.status === "concern" && DOUBTFUL.has(line.id)) || isSweepTooShort(line)).map(({ detail }) => detail)
      ];
    }))] as string[];
  }) as [string[], string[]];
  const own = [...new Set([...left, ...right])].map((text) => `${listed(sides.filter((_, index) => [left, right][index]!.includes(text)))}: ${text}`);
  return [...gaveWay, ...own].map((text) => ({ id: "doubtful", text }));
}

function comparedQuantity(id: RunFigureId, sides: Sides, figures: [RunFigure, RunFigure], refusal: string | undefined, rooms: MeshRooms, unitSystem: UnitSystem): ComparedQuantity {
  const [left, right] = figures.map((figure) => figureForUnits(figure, unitSystem)) as [Value, Value];
  const { label, change } = definitionOf(id);
  const { mode } = WORDS[id];
  return {
    id,
    label: `${id === "safety_factor" ? factorLabel(sides.map(({ run }) => strengthText(run.judging?.basis))) : label}${STRESSES.includes(id) ? sides.every(({ run }) => run.answer) ? ", judged" : sides.some(({ run, solved }) => countsOpenPlaces(run, solved)) ? ", whole part" : "" : ""}`,
    ...(mode ? { mode } : {}),
    left: valueText(left),
    right: valueText(right),
    // A percentage of next to nothing, or of nearly all, says no more than the values.
    change: refusal || (id !== "temperature" && Math.max(left.value / right.value, right.value / left.value) > LARGEST_RATIO) ? null : figureChange(left.value, right.value, change),
    sentence: sentenceOf(id, { ...sides[0], ...left, room: rooms[0] }, { ...sides[1], ...right, room: rooms[1] }, refusal)
  };
}

interface Value {
  value: number;
  units: string;
}

type Valued = NamedSide & Value & { room: MeshRoom };

export const valueText = ({ value, units }: Value) => (units ? formatResultMetric(value, units) : formatResultNumber(value));

const valuesText = (one: Value, other: Value) => (formatResultNumber(one.value) === formatResultNumber(other.value) ? `both ${valueText(one)}` : `${formatResultNumber(one.value)} against ${valueText(other)}`);

function sentenceOf(id: RunFigureId, left: Valued, right: Valued, refusal?: string): string {
  const words = WORDS[id];
  const [high, low] = left.value >= right.value ? [left, right] : [right, left];
  const readsTheSame = formatResultNumber(high.value) === formatResultNumber(low.value);
  const values = valuesText(high, low);
  if (refusal) return `${high.name} and ${low.name} cannot be compared here: ${values}. ${refusal}`;
  const isMeasured = Number.isFinite(high.room) && Number.isFinite(low.room);
  const onThese = isMeasured ? "" : isSameMesh([left, right]) ? " on this mesh" : " on these meshes";
  if (high.value === low.value || figureChange(low.value, high.value, undefined) === "same") {
    return high.value === 0 && words.zero ? `${words.zero.both}.` : `${left.name} and ${right.name} ${words.same}${onThese}: ${valueText(high)}.`;
  }
  if (isMeasured && high.value * (1 - high.room!) <= low.value * (1 + low.room!)) return `${high.name} and ${low.name} differ by less than their meshes can tell: ${values}.`;
  // Degrees start anywhere, so only their difference says something.
  if (id === "temperature") {
    return readsTheSame ? `${high.name} ${words.alike} ${low.name}: ${values}.` : `${high.name} gets ${valueText({ value: high.value - low.value, units: high.units })} hotter than ${low.name}${onThese}: ${values}.`;
  }
  const ratio = high.value / low.value;
  if (!(ratio > 0 && ratio <= LARGEST_RATIO)) {
    const other = low.value === 0 && words.zero ? words.zero.one : `${words.each.and} ${valueText(low)}`.trimStart();
    return `${high.name} ${words.each.is} ${valueText(high)}, ${low.name} ${other}.`;
  }
  return `${high.name} ${ratio < ALIKE_WITHIN ? words.alike : words.times(timesText(ratio))} ${low.name}${onThese}: ${values}.`;
}

function timesText(ratio: number): string {
  return `${ratio.toLocaleString(undefined, { maximumFractionDigits: ratio < 2 ? 2 : ratio < 10 ? 1 : 0 })} times`;
}

/** What the changes from left to right are, and how to introduce them. */
function changesBetween(sides: Sides, unitSystem: UnitSystem): Pick<Comparison, "relation" | "changes" | "own"> {
  const [left, right] = sides;
  if (left.run.runId === right.run.runId) return { relation: `Two cases of ${left.run.name}.`, changes: [] };
  if (!left.run.setup || !right.run.setup) return { relation: "What was changed between them is not known.", changes: [] };
  const found = setupChangesBetween(left.run.setup, right.run.setup, unitSystem);
  const changes = found.map(({ text }) => text);
  // The pictures are not those of another load case that was changed.
  const others = sides.flatMap(({ run, solved }) => (solved.kind === "envelope" ? [] : run.cases.filter(({ name }) => name && name !== solved.name).map(({ name }) => `Load case "${name}"`)));
  const { before, after } = found.find(({ text }) => !others.some((label) => text.startsWith(label))) ?? {};
  const isOneCase = isSameCase(sides);
  if (!changes.length) return { relation: isOneCase ? "Nothing was changed between them." : "Nothing but the load case differs between them.", changes };
  return { relation: `Changed from ${left.run.name} to ${right.run.name}${isOneCase ? "" : ", besides the load case"}:`, changes, ...(before && after ? { own: { left: before, right: after } } : {}) };
}

const isSameCase = ([left, right]: Sides) => sharedCases(left.run, right.run).some((pair) => pair.left === left.solved.id && pair.right === right.solved.id);

function geometryLimit([left, right]: Sides): ComparisonLimit[] {
  return isSamePart(left.run, right.run) === false ? [{ id: "geometry", text: `${left.run.name} and ${right.run.name} are runs of different parts, or of different versions of one, each drawn to the same size.` }] : [];
}

/** Undefined where one of them does not say. */
function isSamePart(left: ComparedRun, right: ComparedRun): boolean | undefined {
  const [one, other] = [left, right].map(({ setup }) => setup?.setup.find(({ key }) => key === "geometry")?.digest);
  return one === undefined || other === undefined ? undefined : one === other;
}

function onlyFiguresLimits(sides: Sides, isStructural: boolean, unjudged: readonly NamedSide[]): ComparisonLimit[] {
  const bare = sides.filter(({ run }) => !run.judging);
  return [
    ...(bare.length ? [{ id: "only_figures" as const, text: `Of ${listed(bare)} only the highest values are kept${isStructural ? ", so the stress is that of the whole part in both, a sharp corner included" : ""}.` }] : []),
    ...(unjudged.length ? [{ id: "only_figures" as const, about: STRESSES, text: `The stress of ${listed(unjudged)} away from its sharp corner or held edge is not known, so the stress is that of the whole part in both.` }] : [])
  ];
}

function fromFileLimit(sides: Sides): ComparisonLimit[] {
  const fromFile = sides.filter(({ run, solved }) => run.record?.importedFromFile || classifyResultProvenance(solved.summary?.provenance) === "imported_file");
  return fromFile.length ? [{ id: "from_file", text: `The figures of ${listed(fromFile)} came with a project file.` }] : [];
}

function goalLimit(sides: Sides, unitSystem: UnitSystem): ComparisonLimit[] {
  const goals = sides.flatMap(({ run: { judging, answer } }) => (judging && answer ? [goalText(judging.study, unitSystem)] : []));
  return goals.length === 2 && goals[0] !== goals[1] ? [{ id: "goals", text: `They answer different goals: ${sides[0].name} asks for ${goals[0]}, ${sides[1].name} for ${goals[1]}.` }] : [];
}

function goalText(study: Study, unitSystem: UnitSystem): string {
  const { safetyFactor, maxDisplacementMm, maxPlasticStrain } = goalOf(study);
  return [
    ...(safetyFactor === undefined ? [] : [`a safety factor of ${formatResultNumber(safetyFactor)}`]),
    ...(maxDisplacementMm === undefined ? [] : [`at most ${formatLength(maxDisplacementMm, "mm", unitSystem)} of movement`]),
    ...(maxPlasticStrain === undefined ? [] : [`at most ${formatPlasticStrain(maxPlasticStrain)} of permanent strain`])
  ].join(" and ") || "nothing";
}

const PLACES: readonly OpenPointId[] = ["corner", "held_edge"];
const withinText = (mm: number | undefined, unitSystem: UnitSystem) => (mm === undefined ? "" : ` within ${formatLength(mm, "mm", unitSystem)}`);

/** Whether the stress that one side leaves out is left out in the other one too, or is not there. */
function isJudgedAlike(sides: Sides, unitSystem: UnitSystem): boolean {
  return PLACES.every((place) => {
    const [left, right] = sides.map((side) => howJudged(side, place)) as [HowJudged, HowJudged];
    if (left.how === "left_out" && right.how === "left_out") return withinText(left.mm, unitSystem) === withinText(right.mm, unitSystem);
    return ![left, right].some(({ how }) => how === "left_out") || [left, right].some(({ how }) => how === "absent");
  });
}

/** Whether the two are judged by stresses that say nothing about each other. The same place on one mesh always does. */
function isJudgedApart(sides: Sides, unitSystem: UnitSystem): boolean {
  if (isJudgedAlike(sides, unitSystem) || (isSameMesh(sides) && isSamePoint(sides[0].solved.pointMm, sides[1].solved.pointMm))) return false;
  // Nor do different distances matter where the stresses are the same ones from either.
  const alike = sameLeftOut(sides, unitSystem);
  return !alike || sides.some(({ solved: { figures } }, index) => {
    const judged = figures.find(({ id }) => id === "stress");
    return !judged || figureChange(figureForUnits(judged, unitSystem).value, alike[index]!.value, undefined) !== "same";
  });
}

/** Where the stress of each side is held against its goal. */
function leftOutLimits(sides: Sides, unitSystem: UnitSystem): ComparisonLimit[] {
  return PLACES.flatMap((place) => {
    const placeName = PLACE_NAMES[place];
    const [left, right] = sides.map((side) => ({ side, ...howJudged(side, place) })) as [HowJudged & { side: NamedSide }, HowJudged & { side: NamedSide }];
    const [out, other] = left.how === "left_out" ? [left, right] : [right, left];
    if (out.how !== "left_out") return [];
    const within = (mm: number | undefined) => withinText(mm, unitSystem);
    if (other.how === "left_out") {
      if (within(out.mm) === within(other.mm)) return [{ id: "left_out" as const, about: STRESSES, text: `Both leave the stress at ${placeName.both} out${within(out.mm)}.` }];
      return [{ id: "left_out" as const, about: STRESSES, text: `The two are judged from different distances: ${left.side.name} leaves the stress at ${placeName.both} out${within(left.mm) || " as far as an earlier version did"}, ${right.side.name}${within(right.mm) || " as far as an earlier version did"}.` }];
    }
    const rest = { judged: "counts it in", absent: "has none", unknown: "does not say whether it has one" }[other.how];
    return [{ id: "left_out" as const, about: STRESSES, text: `${out.side.name} leaves the stress at ${placeName.own} out${within(out.mm)}, ${other.side.name} ${rest}.` }];
  });
}

type FoundStress = Value & Pick<ComparedCase, "pointMm">;

/** The stresses of the two with the same places left out in both, where their results tell them. */
function sameLeftOut(sides: Sides, unitSystem: UnitSystem): [FoundStress, FoundStress] | undefined {
  const points = PLACES.flatMap((id) => {
    const out = sides.map((side) => howJudged(side, id)).filter(({ how }) => how === "left_out");
    const distances = out.flatMap(({ mm }) => mm ?? []);
    return out.length ? [{ id, ...(distances.length ? { judgedFrom: { mm: Math.max(...distances) } } : {}) }] : [];
  });
  const [left, right] = sides.map(({ run, solved }): FoundStress | undefined => {
    const cases = solved.kind === "envelope" ? run.cases.filter(({ kind }) => kind !== "envelope") : [solved];
    const peaks = cases.map(({ summary }) => judgedPeakIn(summary, points)?.peak);
    const { summary } = solved;
    if (!summary || !isStructuralResultSummary(summary) || !peaks.length || peaks.some((peak) => !peak)) return undefined;
    const { stress, pointMm } = peaks.reduce((highest, peak) => (peak!.stress > highest!.stress ? peak : highest))!;
    return { ...figureForUnits({ id: "stress", value: stress, units: summary.maxStressUnits }, unitSystem), pointMm };
  });
  return left && right && [left, right];
}

/** What the two say then. */
function sameLeftOutText(sides: Sides, unitSystem: UnitSystem): string[] {
  const values = sameLeftOut(sides, unitSystem);
  if (!values) return [];
  // The rooms are those of the stresses the answers judge, which are not these.
  const room = isSameMesh(sides) && isSamePoint(values[0].pointMm, values[1].pointMm) ? 0 : undefined;
  return [`With the same left out in both, ${sentenceOf("stress", { ...sides[0], ...values[0], room }, { ...sides[1], ...values[1], room })}`];
}

interface HowJudged {
  how: "left_out" | "judged" | "absent" | "unknown";
  mm?: number;
}

function howJudged({ run: { answer, cases }, solved }: NamedSide, place: OpenPointId): HowJudged {
  const point = answer?.openPoints.find(({ id }) => id === place);
  if (point) return { how: "left_out", mm: point.leftOutWithin?.mm };
  const { summary } = (answer && solved.kind === "envelope" && decidingCase(cases, answer)) || solved;
  const regions = summary && isStructuralResultSummary(summary) ? summary.solveRecord?.stress?.regions : undefined;
  return { how: !regions ? "unknown" : regions[place] ? "judged" : "absent" };
}

function worstFrequencyLimit(sides: Sides): ComparisonLimit[] {
  const [left, right] = sides.map(({ solved }) => solved.figures.find(({ id }) => id === "resonance")?.value);
  if (left === undefined || right === undefined || Math.abs(left - right) <= SAME_WITHIN * left) return [];
  return [{ id: "worst_frequency", about: ["stress", "displacement", "safety_factor"], text: "Each is taken at its own worst frequency." }];
}

/** Of two shapes with almost the same frequency, as the two ways a square bar bends, either can come first. */
function twinShapesLimit(sides: Sides): ComparisonLimit[] {
  const twins = sides.filter(({ solved: { summary } }) => {
    const [first, second] = !summary ? [] : isModalResultSummary(summary) ? summary.modes.map(({ frequencyHz }) => frequencyHz) : isBucklingResultSummary(summary) ? summary.modes.map(({ loadFactor }) => loadFactor) : [];
    return first !== undefined && second !== undefined && Math.abs(second - first) <= TWINS_WITHIN * Math.abs(first);
  });
  const quantity = sides[0].run.type === "linear_buckling" ? "load factor" : "frequency";
  return twins.length ? [{ id: "twin_shapes", text: `The first two shapes of ${listed(twins)} have almost the same ${quantity}, so which of them is drawn is chance.` }] : [];
}

/** Where a part is cooled, the highest temperature can be one that is held and tell nothing. */
function coldestLimit(sides: Sides, unitSystem: UnitSystem): ComparisonLimit[] {
  const [left, right] = sides.map(({ name, solved: { summary } }) => {
    if (!summary || !isThermalResultSummary(summary)) return undefined;
    const inUnits = (value: number) => figureForUnits({ id: "temperature", value, units: summary.temperatureUnits }, unitSystem);
    return { name, highest: inUnits(summary.maxTemperature).value, lowest: inUnits(summary.minTemperature) };
  });
  if (!left || !right || Math.abs(left.lowest.value - right.lowest.value) <= Math.abs(left.highest - right.highest)) return [];
  const [colder, other] = left.lowest.value < right.lowest.value ? [left, right] : [right, left];
  return [{ id: "coldest", about: ["temperature"], text: `They differ more where they are coldest: ${valueText(colder.lowest)} in ${colder.name} and ${valueText(other.lowest)} in ${other.name}.` }];
}

/**
 * How far the settled value can be from the one of a run, as a share of it. Undefined where nothing
 * measured it, and without limit where the value keeps rising.
 */
type MeshRoom = number | undefined;
type MeshRooms = readonly [MeshRoom, MeshRoom];
type SettledQuantity = "peak_stress" | "displacement";

function meshRooms(sides: Sides): Record<SettledQuantity, MeshRooms> {
  const [left, right] = sides;
  // On one mesh both are off in the same way, as long as they are highest at the same place.
  const of = (quantity: SettledQuantity, isSamePlace: boolean): MeshRooms => (isSamePlace && isSameMesh(sides) ? [0, 0] : [meshRoomOf(left, quantity), meshRoomOf(right, quantity)]);
  const [movedMost, other] = sides.map(({ solved: { summary } }) => (summary && isStructuralResultSummary(summary) ? summary.peakLocations?.displacement : undefined));
  return {
    peak_stress: of("peak_stress", isSamePoint(left.solved.pointMm, right.solved.pointMm)),
    displacement: of("displacement", movedMost !== undefined && movedMost.surfaceNodeIndex === other?.surfaceNodeIndex)
  };
}

const isSamePoint = (left: ComparedCase["pointMm"], right: ComparedCase["pointMm"]) => left !== undefined && right !== undefined && Math.hypot(...left.map((value, axis) => value - right[axis]!)) < 1e-6;

function isSameMesh([{ run: left }, { run: right }]: Sides): boolean {
  if (left.runId === right.runId) return true;
  const [one, other] = [left, right].map(meshOf);
  return isSamePart(left, right) === true && one !== undefined && one.nodes === other?.nodes && one.elements === other.elements;
}

const meshOf = ({ record, cases }: ComparedRun): { nodes: number; elements: number } | undefined => record?.mesh ?? cases[0]!.summary?.solveRecord?.mesh;

/** Whether nothing but the mesh can make a difference. */
function isSameQuestion(sides: Sides, unitSystem: UnitSystem): boolean {
  const [left, right] = sides.map(({ run }) => run.judging?.setupFingerprint);
  return left !== undefined && left === right && isSameCase(sides) && isJudgedAlike(sides, unitSystem);
}

/** By the check with finer meshes. Only a load case of a static analysis has one. */
function meshRoomOf({ run: { answer, judging, cases }, solved }: NamedSide, quantity: SettledQuantity): MeshRoom {
  const { id, kind, caseId, combinationId, summary } = (answer && solved.kind === "envelope" && decidingCase(cases, answer)) || solved;
  if (!answer || judging?.study.type !== "static_stress" || !summary || !isStructuralResultSummary(summary)) return undefined;
  const { study, project, displayModel } = judging;
  const checkedCase = solvedLoadCaseId(study, kind && { id, caseId, combinationId });
  if (checkedCase === undefined) return undefined;
  const { record, gap } = meshCheckOf({ project, study, displayModel, caseId: checkedCase }, summary);
  const value = valueInMetric(cases.find((item) => item.id === id)!, quantity);
  if (!record || gap || value === undefined) return undefined;
  const judged = record.rungs.map((rung) => ({ ...rung, regions: rung.regions && { rest: judgedPeakOf(rung.regions, answer.openPoints)?.peak } }));
  const analysis = quantity === "displacement" ? analyzeConvergence(record).displacement : analyzeRegionStress({ rungs: judged as typeof record.rungs }, ["rest"]);
  return analysis ? roomIn(analysis, value) : undefined;
}

function roomIn({ verdict, values, extrapolated, uneven }: ConvergenceAnalysis, value: number): MeshRoom {
  if (verdict === "inconclusive" || value === 0) return undefined;
  if (verdict === "singular_suspected") return Infinity;
  const [medium, fine] = values.slice(-2) as [number, number];
  const toSettled = extrapolated === undefined
    // Without a steady trend only what the meshes differ by bounds the rest.
    ? Math.max(...values) - Math.min(...values)
    : Math.max(Math.abs(extrapolated - fine), uneven ? Math.abs(fine - medium) : 0);
  return (Math.abs(fine - value) + toSettled) / Math.abs(value);
}

function valueInMetric({ figures }: ComparedCase, quantity: SettledQuantity): number | undefined {
  const figure = figures.find(({ id }) => id === (quantity === "displacement" ? quantity : "stress"));
  return figure && (quantity === "displacement" ? lengthForUnits : stressForUnits)(figure.value, figure.units, "SI").value;
}

function meshLimits(sides: Sides, rooms: Record<SettledQuantity, MeshRooms>, isStructural: boolean, unitSystem: UnitSystem): ComparisonLimit[] {
  const isOneMesh = isSameMesh(sides);
  if (isSameQuestion(sides, unitSystem)) return isOneMesh ? [] : [{ id: "mesh", text: "Only the mesh differs, so all of the difference comes from it." }];
  const limitsOf = (quantity: SettledQuantity, name: string, about?: readonly RunFigureId[]): ComparisonLimit[] => {
    const those = (isOne: (room: MeshRoom) => boolean) => sides.filter((_, index) => isOne(rooms[quantity][index]));
    const rising = those((room) => room === Infinity);
    const unchecked = those((room) => room === undefined);
    const measured = sides.flatMap((side, index) => {
      const room = rooms[quantity][index];
      return room !== undefined && room !== Infinity && room >= NOTABLE_ROOM ? [`by up to ${formatPercent(room)} in ${side.name}`] : [];
    });
    return [
      ...(rising.length ? [`The ${name} of ${listed(rising)} keeps rising with finer meshes, so it has no settled value.`] : []),
      ...(unchecked.length ? [`How much finer meshes would change the ${name} of ${listed(unchecked)} has not been checked, so a part of the difference can come from the ${isOneMesh ? "mesh" : "meshes"}.`] : []),
      ...(measured.length ? [`Finer meshes can still change the ${name} ${measured.join(" and ")}.`] : [])
    ].map((text) => ({ id: "mesh", text, ...(about ? { about } : {}) }));
  };
  const isChecked = Object.values(rooms).some((pair) => pair.some((room) => room !== undefined));
  if (!isStructural || !isChecked) return limitsOf("displacement", "result");
  return [...limitsOf("peak_stress", "stress", STRESSES), ...limitsOf("displacement", "movement", ["displacement"])];
}
