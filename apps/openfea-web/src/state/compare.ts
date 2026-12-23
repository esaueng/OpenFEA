import { classifyResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, ResultSummary, RunHistoryRecord, RunVariantRef, Study } from "@openfea/schema";
import { solvedLoadCaseId } from "../meshConvergence";
import { analyzeConvergence, analyzeRegionStress, formatPercent, type ConvergenceAnalysis } from "../meshConvergenceAnalysis";
import { resultTierChip } from "../resultProvenance";
import { isMovementRelative } from "../resultHeadlineLabels";
import { definitionOf, figureChange, figureForUnits, runFigures, SAME_WITHIN, type RunFigure, type RunFigureId } from "../runHistory";
import { runSetupChanges, type RunSetup } from "../runSetup";
import { resolveSafetyFactorBasis, type ResolvedSafetyFactorBasis } from "../safetyFactorBasis";
import { formatLength, formatResultMetric, formatResultNumber, lengthForUnits, stressForUnits, type UnitSystem } from "../unitDisplay";
import type { ResultMode } from "../workspaceViewTypes";
import { answerFor, goalOf, judgedPeakOf, meshCheckOf, regionsOf, type Answer, type AnswerInput, type OpenPointId } from "./answer";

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
  id: "refused_change" | "left_out" | "goals" | "mesh" | "geometry" | "only_figures" | "from_file" | "worst_frequency";
  text: string;
  /** Absent where it is about all of them. */
  about?: readonly RunFigureId[];
}

/** From here on a ratio is told in times. */
const ALIKE_WITHIN = 1.05;
/** A mesh that can change a value by less than this is not worth a word. */
const NOTABLE_ROOM = 0.001;
/** Beyond this a ratio says no more than that one side has next to nothing. */
const HARDLY = 1000;

const STRESSES: readonly RunFigureId[] = ["stress", "safety_factor"];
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
  /** For the value that is there when the other one is zero, and for the side without one. */
  lone?: { has: string; none: string; neither: string };
}

const WORDS: Record<RunFigureId, FigureWords> = {
  stress: { mode: "stress", times: (times) => `is stressed ${times} as high as`, alike: "is stressed about as high as", same: "are stressed the same", lone: { has: "is stressed up to", none: "not at all", neither: "Neither is stressed" } },
  displacement: { mode: "displacement", times: (times) => `moves ${times} as far as`, alike: "moves about as far as", same: "move the same distance", lone: { has: "moves", none: "not at all", neither: "Neither moves" } },
  safety_factor: { mode: "safety_factor", times: (times) => `has ${times} the safety factor of`, alike: "has about the same safety factor as", same: "have the same safety factor" },
  resonance: { times: (times) => `is at its worst at ${times} the frequency of`, alike: "is at its worst at about the same frequency as", same: "are at their worst at the same frequency" },
  frequency: { mode: "mode_shape", times: (times) => `first vibrates at ${times} the frequency of`, alike: "first vibrates at about the same frequency as", same: "first vibrate at the same frequency" },
  load_factor: { mode: "mode_shape", times: (times) => `has ${times} the buckling load factor of`, alike: "has about the same buckling load factor as", same: "have the same buckling load factor" },
  temperature: { mode: "temperature", times: () => "", alike: "gets about as hot as", same: "get equally hot" },
  heat_flux: { times: (times) => `has ${times} the highest heat flux of`, alike: "has about the same highest heat flux as", same: "have the same highest heat flux", lone: { has: "has a heat flux of up to", none: "none", neither: "Neither has a heat flux" } }
};

/** The figure that a picture is about, or none. */
export const figureOfMode = ({ figures }: ComparedCase, mode: ResultMode) => figures.find(({ id }) => WORDS[id as RunFigureId]?.mode === mode);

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
  const answer = answerFor({ project, study, displayModel, result: { summary: (envelope ?? cases[0]!).summary, variants, outdatedBy: null } });
  return {
    runId,
    name,
    type: study.type,
    cases: cases.map((item): ComparedCase => {
      const { summary } = item;
      if (!answer || !isStructuralResultSummary(summary)) {
        const pointMm = isStructuralResultSummary(summary) ? summary.solveRecord?.stress?.peakPointMm : undefined;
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

/** The cases two runs share: of one study the same case, of two studies the one with the same name. */
export function sharedCases(left: ComparedRun, right: ComparedRun): Array<{ name: string; left: string; right: string }> {
  const isSameStudy = left.setup !== undefined && left.setup.studyId === right.setup?.studyId;
  return left.cases.flatMap((item) => {
    const match = right.cases.find((other) => item.kind === other.kind && (item.kind === "envelope" || (isSameStudy ? item.id === other.id : item.name === other.name)));
    return match ? [{ name: match.name, left: item.id, right: match.id }] : [];
  });
}

export function compareRuns(left: ComparedSide, right: ComparedSide, unitSystem: UnitSystem): Comparison {
  const sides = named(left, right);
  const refused = whyRefused(sides);
  if (refused) return { refused, quantities: [], relation: "", changes: [], limits: [] };
  const rooms = meshRooms(sides);
  const loadShares = sides.map(loadFractionOf);
  const gaveWay = loadShares[0] === loadShares[1] ? undefined : `${sides.flatMap(({ name }, index) => (loadShares[index] === undefined ? [] : [`${name} gave way at ${formatPercent(loadShares[index]!)} of its load`])).join(", ")}, so the figures are not those of the same load.`;
  const relative = sides.filter(({ solved }) => solved.summary && isStructuralResultSummary(solved.summary) && isMovementRelative(solved.summary));
  const bases = sides.map(({ run }) => run.judging?.basis.shortLabel);
  const refusals: ComparisonLimit[] = [
    ...(gaveWay ? [{ id: "refused_change" as const, text: gaveWay }] : []),
    ...(relative.length ? [{ id: "refused_change" as const, text: `Nothing holds the part in some direction in ${listed(relative)}, so how far it moves there is not known.`, about: ["displacement" as const] }] : []),
    ...(bases[0] && bases[1] && bases[0] !== bases[1] ? [{ id: "refused_change" as const, text: `The safety factor is taken against another strength in each: ${bases[0]} in ${sides[0].name} and ${bases[1]} in ${sides[1].name}.`, about: ["safety_factor" as const] }] : [])
  ];
  const quantities = (Object.keys(WORDS) as RunFigureId[]).flatMap((id): ComparedQuantity[] => {
    const figures = sides.map(({ solved }) => solved.figures.find((figure) => figure.id === id));
    if (!figures[0] || !figures[1]) return [];
    const refusal = refusals.find(({ about }) => !about || about.includes(id));
    return [comparedQuantity(id, sides, [figures[0], figures[1]], refusal?.text, STRESSES.includes(id) ? rooms.peak_stress : id === "displacement" ? rooms.displacement : [undefined, undefined], STRESSES.includes(id) && !isJudgedAlike(sides, unitSystem), unitSystem)];
  });
  const isStressCompared = quantities.some(({ id }) => id === "stress") && !refusals.some(({ about }) => !about);
  const isStructural = quantities.some(({ id }) => id === "stress" || id === "displacement");
  return {
    quantities,
    ...changesBetween(sides, unitSystem),
    limits: [
      ...refusals,
      ...leftOutLimits(sides, unitSystem),
      ...(isStressCompared ? sameLeftOut(sides, unitSystem) : []),
      ...worstFrequencyLimit(sides),
      ...meshLimits(sides, rooms, isStructural),
      ...geometryLimit(sides),
      ...goalLimit(sides, unitSystem),
      ...sourceLimits(sides, isStructural)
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

const listed = (sides: readonly NamedSide[]) => sides.map(({ name }) => name).join(" and ");

function whyRefused(sides: Sides): string | undefined {
  const [left, right] = sides;
  if (left.run.type !== right.run.type) return `${left.name} and ${right.name} are different analyses.`;
  // A run of the history is always a computed one.
  const other = sides.find(({ solved: { summary } }) => summary && !["production_fea", "imported_file"].includes(classifyResultProvenance(summary.provenance)));
  return other ? `Only computed results can be compared, and ${other.name} is marked “${resultTierChip(other.solved.summary!.provenance).label}”.` : undefined;
}

function loadFractionOf({ run, solved }: NamedSide): number | undefined {
  const fractions = (solved.kind === "envelope" ? run.cases : [solved]).flatMap(({ summary }) => (summary && isStructuralResultSummary(summary) ? summary.nonlinear?.loadFraction ?? [] : []));
  const lowest = run.judging ? Math.min(1, ...fractions) : run.record?.loadFraction ?? 1;
  return lowest < 1 ? lowest : undefined;
}

function comparedQuantity(id: RunFigureId, sides: Sides, figures: [RunFigure, RunFigure], refusal: string | undefined, rooms: MeshRooms, isJudgedApart: boolean, unitSystem: UnitSystem): ComparedQuantity {
  const [left, right] = figures.map((figure) => figureForUnits(figure, unitSystem)) as [Value, Value];
  const { label, change } = definitionOf(id);
  const { mode } = WORDS[id];
  return {
    id,
    label: STRESSES.includes(id) && sides.every(({ run }) => run.answer) ? `${label}, judged` : label,
    ...(mode ? { mode } : {}),
    left: valueText(left),
    right: valueText(right),
    change: refusal ? null : figureChange(left.value, right.value, change),
    sentence: sentenceOf(id, { ...sides[0], ...left, room: rooms[0] }, { ...sides[1], ...right, room: rooms[1] }, refusal, isJudgedApart)
  };
}

interface Value {
  value: number;
  units: string;
}

type Valued = NamedSide & Value & { room: MeshRoom };

export const valueText = ({ value, units }: Value) => (units ? formatResultMetric(value, units) : formatResultNumber(value));

function sentenceOf(id: RunFigureId, left: Valued, right: Valued, refusal?: string, isJudgedApart = false): string {
  const words = WORDS[id];
  const [high, low] = left.value >= right.value ? [left, right] : [right, left];
  const against = `${formatResultNumber(high.value)} against ${valueText(low)}`;
  if (refusal) return `${high.name} and ${low.name} cannot be compared here: ${against}. ${refusal}`;
  const asJudged = isJudgedApart ? ", as each is judged" : "";
  if (high.value === low.value || figureChange(low.value, high.value, undefined) === "same") {
    return high.value === 0 && words.lone ? `${words.lone.neither}.` : `${left.name} and ${right.name} ${words.same}${asJudged}: ${valueText(high)}.`;
  }
  const readsTheSame = formatResultNumber(high.value) === formatResultNumber(low.value);
  const values = readsTheSame ? `both ${valueText(high)}` : against;
  const isMeasured = Number.isFinite(high.room) && Number.isFinite(low.room);
  const onThese = isMeasured ? "" : isSameMesh([left, right]) ? " on this mesh" : " on these meshes";
  if (isMeasured && high.value * (1 - high.room!) <= low.value * (1 + low.room!)) return `${high.name} and ${low.name} differ by less than their meshes can tell${asJudged}: ${values}.`;
  // Degrees start anywhere, so only their difference says something.
  if (id === "temperature") {
    return readsTheSame ? `${high.name} ${words.alike} ${low.name}: ${values}.` : `${high.name} gets ${valueText({ value: high.value - low.value, units: high.units })} hotter than ${low.name}${onThese}: ${values}.`;
  }
  const ratio = high.value / low.value;
  if (low.value <= 0 || ratio > HARDLY) {
    if (!words.lone) return `${high.name} has ${valueText(high)}, ${low.name} ${valueText(low)}.`;
    return `${high.name} ${words.lone.has} ${valueText(high)}, ${low.name} ${low.value > 0 ? `hardly: ${valueText(low)}` : words.lone.none}.`;
  }
  return `${high.name} ${ratio < ALIKE_WITHIN ? words.alike : words.times(timesText(ratio))} ${low.name}${onThese}${asJudged}: ${values}.`;
}

function timesText(ratio: number): string {
  return `${ratio.toLocaleString(undefined, { maximumFractionDigits: ratio < 2 ? 2 : ratio < 10 ? 1 : 0 })} times`;
}

/** What the changes from left to right are, and how to introduce them. */
function changesBetween([left, right]: Sides, unitSystem: UnitSystem): Pick<Comparison, "relation" | "changes"> {
  if (left.run.runId === right.run.runId) return { relation: `Two cases of ${left.run.name}.`, changes: [] };
  if (!left.run.setup || !right.run.setup) return { relation: "What was changed between them is not known.", changes: [] };
  const changes = runSetupChanges(left.run.setup, right.run.setup, unitSystem);
  return { relation: changes.length ? `Changed from ${left.run.name} to ${right.run.name}:` : "Nothing was changed between them.", changes };
}

function geometryLimit([left, right]: Sides): ComparisonLimit[] {
  return isSamePart(left.run, right.run) === false ? [{ id: "geometry", text: `${left.run.name} and ${right.run.name} are runs of different parts, or of different versions of one.` }] : [];
}

/** Undefined where one of them does not say. */
function isSamePart(left: ComparedRun, right: ComparedRun): boolean | undefined {
  const [one, other] = [left, right].map(({ setup }) => setup?.setup.find(({ key }) => key === "geometry")?.digest);
  return one === undefined || other === undefined ? undefined : one === other;
}

function sourceLimits(sides: Sides, isStructural: boolean): ComparisonLimit[] {
  const isFromFile = ({ run, solved }: NamedSide) => run.record?.importedFromFile || classifyResultProvenance(solved.summary?.provenance) === "imported_file";
  const [bare, fromFile] = [sides.filter(({ run }) => !run.judging), sides.filter(isFromFile)];
  return [
    ...(bare.length ? [{ id: "only_figures" as const, text: `Of ${listed(bare)} only the highest values are kept.${isStructural ? " The stress is that of the whole part, a sharp corner included." : ""}` }] : []),
    ...(fromFile.length ? [{ id: "from_file" as const, text: `The figures of ${listed(fromFile)} came with a project file.` }] : [])
  ];
}

function goalLimit(sides: Sides, unitSystem: UnitSystem): ComparisonLimit[] {
  const goals = sides.flatMap(({ run: { judging, answer } }) => (judging && answer ? [goalText(judging.study, unitSystem)] : []));
  return goals.length === 2 && goals[0] !== goals[1] ? [{ id: "goals", text: `They answer different goals: ${sides[0].name} asks for ${goals[0]}, ${sides[1].name} for ${goals[1]}.` }] : [];
}

function goalText(study: Study, unitSystem: UnitSystem): string {
  const { safetyFactor, maxDisplacementMm } = goalOf(study);
  return [
    ...(safetyFactor === undefined ? [] : [`a safety factor of ${formatResultNumber(safetyFactor)}`]),
    ...(maxDisplacementMm === undefined ? [] : [`at most ${formatLength(maxDisplacementMm, "mm", unitSystem)} of movement`])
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

/** Where the stress of each side is held against its goal, as far as the two differ in it. */
function leftOutLimits(sides: Sides, unitSystem: UnitSystem): ComparisonLimit[] {
  return PLACES.flatMap((place) => {
    const placeName = PLACE_NAMES[place];
    const [left, right] = sides.map((side) => ({ side, ...howJudged(side, place) })) as [HowJudged & { side: NamedSide }, HowJudged & { side: NamedSide }];
    const [out, other] = left.how === "left_out" ? [left, right] : [right, left];
    if (out.how !== "left_out") return [];
    const within = (mm: number | undefined) => withinText(mm, unitSystem);
    if (other.how === "left_out") {
      if (within(out.mm) === within(other.mm)) return [];
      return [{ id: "left_out" as const, about: STRESSES, text: `The two are judged from different distances: the stress at ${placeName.both} is left out${within(left.mm) || " as far as an earlier version did"} in ${left.side.name} and${within(right.mm) || " as far as an earlier version did"} in ${right.side.name}.` }];
    }
    const rest = { judged: "judges it", absent: "has none", unknown: "does not say whether it has one" }[other.how];
    return [{ id: "left_out" as const, about: STRESSES, text: `${out.side.name} leaves the stress at ${placeName.own} out${within(out.mm)}, ${other.side.name} ${rest}.` }];
  });
}

/** What the two would say with the same places left out in both, where they are judged apart and their results tell it. */
function sameLeftOut(sides: Sides, unitSystem: UnitSystem): ComparisonLimit[] {
  if (isJudgedAlike(sides, unitSystem)) return [];
  const points = PLACES.flatMap((id) => {
    const out = sides.map((side) => howJudged(side, id)).filter(({ how }) => how === "left_out");
    const distances = out.flatMap(({ mm }) => mm ?? []);
    return out.length ? [{ id, ...(distances.length ? { judgedFrom: { mm: Math.max(...distances) } } : {}) }] : [];
  });
  const values = sides.map(({ run, solved }): (Value & Pick<ComparedCase, "pointMm">) | undefined => {
    const cases = solved.kind === "envelope" ? run.cases.filter(({ kind }) => kind !== "envelope") : [solved];
    const peaks = cases.map(({ summary }) => judgedPeakIn(summary, points)?.peak);
    const { summary } = solved;
    if (!summary || !isStructuralResultSummary(summary) || !peaks.length || peaks.some((peak) => !peak)) return undefined;
    const { stress, pointMm } = peaks.reduce((highest, peak) => (peak!.stress > highest!.stress ? peak : highest))!;
    return { ...figureForUnits({ id: "stress", value: stress, units: summary.maxStressUnits }, unitSystem), pointMm };
  });
  if (!values[0] || !values[1]) return [];
  // The rooms are those of the stresses the answers judge, which are not these.
  const room = isSameMesh(sides) && isSamePoint(values[0].pointMm, values[1].pointMm) ? 0 : undefined;
  return [{ id: "left_out", about: STRESSES, text: `With the same left out in both: ${sentenceOf("stress", { ...sides[0], ...values[0], room }, { ...sides[1], ...values[1], room })}` }];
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

/** By the check with finer meshes. Only a load case of a static analysis has one. */
function meshRoomOf({ run: { answer, judging, cases }, solved }: NamedSide, quantity: SettledQuantity): MeshRoom {
  const { id, kind, caseId, summary } = (answer && solved.kind === "envelope" && decidingCase(cases, answer)) || solved;
  if (!answer || judging?.study.type !== "static_stress" || !summary || !isStructuralResultSummary(summary)) return undefined;
  const { study, project, displayModel } = judging;
  const checkedCase = solvedLoadCaseId(study, kind && { kind, caseId });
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

function meshLimits(sides: Sides, rooms: Record<SettledQuantity, MeshRooms>, isStructural: boolean): ComparisonLimit[] {
  const isOneMesh = isSameMesh(sides);
  const [left, right] = sides.map(({ run }) => run.judging?.setupFingerprint);
  if (!isOneMesh && left !== undefined && left === right) return [{ id: "mesh", text: "Only the mesh was changed, so all of the difference comes from it." }];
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
