import { classifyResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import type { AcceptedPoint, DisplayModel, JudgedFromMm, MeshConvergenceRecord, MeshConvergenceRung, Project, RunVariantRef, StressCurve, StressRegion, StructuralResultSummary, Study, StudyGoal } from "@openfea/schema";
import { loadColumns, loadsInNoColumn } from "@openfea/study-core";
import { CHECK_FROM_FILE_NOTE, comparedMeshes, convergenceRecordForCase, solvedLoadCaseId, type ConvergenceSetup } from "../meshConvergence";
import { CONVERGED_WITHIN, analyzeConvergence, analyzeRegionStress, distanceFromFinest, formatPercent, inconclusiveAdvice, lastMeshesAgree, type ConvergenceAnalysis } from "../meshConvergenceAnalysis";
import { moreLoaded } from "../peakStressSite";
import { assessStructuralResult } from "../resultAssessment";
import { isMovementRelative } from "../resultHeadlineLabels";
import { resultTierChip } from "../resultProvenance";
import { assessResultQuality, contactStep, type QualityLine } from "../resultQuality";
import { resolveSafetyFactorBasis } from "../safetyFactorBasis";
import { regionsBeyond } from "../stressCurve";
import { capitalize } from "../textCase";
import { formatLength, formatResultNumber, formatStress, lengthForUnits, stressForUnits } from "../unitDisplay";
import { inNoLoadCase } from "./loadTable";
import { goalOf, isAtLeast, isAtMost, isStartingGoal } from "./goals";
import type { ResultData } from "./resultSession";
import type { ResultQuantity } from "./resultView";
import { setupFingerprint } from "./runInputs";
import type { StepId } from "./steps";

export type OpenPointId = AcceptedPoint["point"];

/** Millimetres, for each place whose stress is left out. */
export type LeftOutWithin = Partial<Record<OpenPointId, number>>;

/** With this many times the asked factor, a stress that keeps rising with the mesh cannot take the margin away. */
export const AMPLE_ROOM = 10;

/** `figures` is a result nobody asks anything of, and `about` one that is no solve of this part. */
export type AnswerKind = "not_run" | "outdated" | "about" | "figures" | "yes" | "probably" | "undecided" | "no";

export type AnswerAction =
  | { id: "run" | "run_again" | "use_part_with_fillets" | "report" }
  /** Past the finest mesh of the check, where that one has not settled either. */
  | { id: "use_finer_mesh"; beyondCheck?: true }
  | { id: "check_finer_meshes"; caseId: string }
  | { id: "accept"; point: OpenPointId }
  | { id: "go_to"; step: StepId };

/** A solve on finer meshes. */
export type MeshStep = Extract<AnswerAction, { id: "check_finer_meshes" | "use_finer_mesh" }>;

/** Where a value was found. The case is absent when there is only one, the region and point for movement. */
export interface AnswerPlace {
  variantId?: string;
  caseName?: string;
  region?: StressRegion;
  /** In the solver frame. */
  pointMm?: [number, number, number];
  /** The moment of a run over time, where it is known. */
  timeSeconds?: number;
  /** What it is a place of; stress where nothing is said. */
  quantity?: Pick<ResultQuantity, "resultMode" | "stressComponent">;
}

/** Open where the run cannot tell. */
export type GoalState = "met" | "missed" | "open";

/** What an answer hangs on comes first. */
const STATES_BY_WEIGHT: readonly GoalState[] = ["missed", "open", "met"];

/** One thing the goal asks, against the worst value over all load cases. */
export interface GoalResult {
  quantity: "safety_factor" | "movement";
  /** On the study's safety factor basis, or in millimetres. */
  value: number;
  limit: number;
  /** The same as text, in the project's units. */
  found: string;
  asked: string;
  state: GoalState;
  place: AnswerPlace;
}

/** A place where the stress belongs to the mesh, so that it cannot be held against the goal. */
export interface OpenPoint {
  id: OpenPointId;
  /** What the reasons say about it. */
  note: string;
  /** Highest stress there on this mesh, and the safety factor it gives. */
  stress: string;
  safetyFactor: string;
  /** How far from it the stress is left out, on the scale of the stress curve. Absent for a result of an earlier version. */
  leftOutWithin?: { mm: number; text: string };
  /** The distance the study chose instead of the usual one. */
  judgedFrom?: { mm: number; text: string };
  place: AnswerPlace;
  /** Whether it stands between the part and a yes. */
  blocks: boolean;
  /** The user's reason to go on without it. */
  acceptedReason?: string;
  /** The reason the user gave for a setup, or for a distance, that has changed since. */
  lapsedReason?: string;
  /** The distance that reason was given for, where only that has grown. */
  lapsedFrom?: string;
}

/** One load case or combination, on the stress that is held against the goal. */
export interface JudgedCase {
  /** Absent when there is only one. */
  variantId?: string;
  /** Both absent where the stress outside the places left out is not known, the factor also without a strength. */
  stress?: string;
  safetyFactor?: number;
  place: AnswerPlace;
  movementMm: number;
  state: GoalState;
  /** The state of each goal by itself. */
  goals: Partial<Record<GoalResult["quantity"], GoalState>>;
  /** Whether the answer hangs on this one of several. */
  decides: boolean;
}

/** A value an answer rests on, and where it is. */
export interface Deciding {
  quantity: GoalResult["quantity"];
  /** Absent where the run cannot tell it. */
  value?: string;
  place: AnswerPlace;
}

export interface Answer {
  kind: AnswerKind;
  /** Stands in front of the sentence: "Yes", "Undecided", or the label of a result that is no solve of this part. */
  word: string;
  sentence: string;
  /** What stands behind it, the most important first. */
  reasons: string[];
  goal: StudyGoal;
  /** The study stores no goal, so the starting one applies. */
  isStartingGoal: boolean;
  goals: GoalResult[];
  openPoints: OpenPoint[];
  /** The places judged at a distance of zero whose stress does not settle. */
  judgedAtPlace?: OpenPointId[];
  /** The places whose stress finer meshes have settled, so that it counts like any other. */
  settledPlaces?: OpenPointId[];
  cases: JudgedCase[];
  /** What the answer hangs on: the goal that is missed, what keeps it undecided, or else the goal with the least room. Only current results of this part have it. */
  decides?: Deciding;
  /** The highest stress that is held against the goal. */
  judgedStress?: Deciding;
  /** How many times larger the loads can be until the first goal is only just met. Absent where something else decides before that. */
  loadMultiplier?: number;
  /** The part gave way before its full load was on, so the goals hold what it had at the last state that held. */
  isOfPartLoad?: true;
  /** What finer meshes say, as one of the checks of the result. Only a solve of this part has it. */
  meshes?: QualityLine;
  /** How far the stress is from yield, as another one. Absent where the run or the material does not say. */
  yields?: QualityLine;
  /** The solves on finer meshes that could still change it, the comparisons first. Absent where something else has to be put right before. */
  meshSteps?: MeshStep[];
  /** The typed element size that would be as fine as the finest mesh compared, where the study has a typed one. */
  comparedSizeMm?: number;
  /** What to offer next, the most useful first. */
  next: AnswerAction[];
}

export interface AnswerInput {
  project: Pick<Project, "convergenceRecords" | "customMaterials" | "geometryFiles" | "studies" | "unitSystem">;
  study: Study;
  displayModel: DisplayModel;
  /** The last run as it is stored, on the solver's yield basis; null before the first one. */
  result: (Pick<ResultData, "summary" | "variants"> & { outdatedBy: string | null }) | null;
}

interface Peak {
  stress: number;
  /** Against yield, as stored. */
  safetyFactor?: number;
  pointMm?: [number, number, number];
  bandMm?: number;
  meshTooCoarse?: boolean;
  curve?: StressCurve;
}

type SolvedRegions = Partial<Record<StressRegion, Peak>>;

/** What a goal is held against: one load case on one mesh. */
interface Reading {
  regions: SolvedRegions;
  movementMm: number;
}

interface SolvedCase extends Reading {
  /** Absent when there is only one. */
  name?: string;
  variantId?: string;
  /** Absent where the result does not say which load case it is of. */
  caseId?: string;
  loadIds: readonly string[];
  summary: StructuralResultSummary;
  /** `regions` for a run that told them apart; earlier versions kept only the highest stress, and some of them its `site`. */
  known: "regions" | "site" | "peak";
  quality: QualityLine[];
  check: MeshCheck;
}

/** A finer-mesh check of a load case, and why it cannot be relied on as it is. */
interface MeshCheck {
  record?: MeshConvergenceRecord;
  /** Elements of the finest mesh solved, also where the meshes could not be compared. */
  finestElements?: number;
  gap?: Gap;
}

/** Something that is not shown yet. The lowest rank is named first. */
interface Gap {
  rank: number;
  text: string;
  action?: AnswerAction;
}

/** A goal before the doubts about the run are weighed. */
type Measured = Omit<GoalResult, "state">;

interface Found {
  solved: SolvedCase;
  region: StressRegion;
  peak: Peak;
}

const STRESS_REGIONS = ["corner", "held_edge", "rest"] as const;
const PLACE_NAMES: Record<StressRegion, string> = { corner: "the sharp corner", held_edge: "the edge of the held face", rest: "the rest of the part" };

const EARLIER_VERSION = "This result was saved by an earlier version, ";
const REST_NOT_KEPT = `${EARLIER_VERSION}which did not keep the highest stress of the rest of the part.`;
export const YIELDS = "The material yields before this load, so the part moves more than calculated.";
const MOVES_RELATIVELY = "Nothing holds the part in some direction, so how far it moves is not known.";

export const CAME_WITH_FILE = "This result came with a project file. Run it again to confirm it.";
export const nothingLoaded = (loadCount: number) => `Nothing in the part is stressed or moves. ${loadCount > 1 ? "The loads cancel each other, or are on faces that are held." : "A load on a face that is held goes straight into the support."}`;
const NEEDS_YIELDING = "Permanent strain is only known when the material can yield.";

export const outdatedSentence = (outdatedBy: string) => `${outdatedBy} The part still shows the last run.`;

/** Where the stress that is held against the goal lies, as it follows "stress", or an empty text for everywhere. */
export function judgedPlaceText(openPoints: ReadonlyArray<Pick<OpenPoint, "id" | "judgedFrom">>, names: Record<OpenPointId, string> = PLACE_NAMES): string {
  const usual = openPoints.filter(({ judgedFrom }) => !judgedFrom).map(({ id }) => names[id]);
  return [
    ...openPoints.flatMap(({ id, judgedFrom }) => (judgedFrom ? [`from ${judgedFrom.text} beyond ${names[id]}`] : [])),
    ...(usual.length ? [`away from ${usual.join(" and ")}`] : [])
  ].join(" and ");
}

/** Without a distance it is left out as far as usual. */
interface LeftOutPlace {
  id: OpenPointId;
  judgedFrom?: { mm: number };
}

/** The regions of a mesh as the answer judges them. Undefined where its solve did not keep what the chosen distances need. */
const judgedRegionsOf = <Regions extends SolvedRegions>(regions: Regions, openPoints: readonly LeftOutPlace[]) =>
  regionsBeyond(regions, Object.fromEntries(openPoints.map(({ id, judgedFrom }) => [id, judgedFrom?.mm])));

/** The highest stress of a mesh that is held against the goal, and the region it is in. */
export function judgedPeakOf(regions: SolvedRegions, openPoints: readonly LeftOutPlace[]): { region: StressRegion; peak: Peak } | undefined {
  const judged = judgedRegionsOf(regions, openPoints);
  return judged && worstIn(judged, STRESS_REGIONS.filter((region) => openPoints.every(({ id }) => id !== region)));
}

/** The places whose stress an answer leaves out, or an empty text. */
export const leftOutText = (openPoints: ReadonlyArray<{ id: OpenPointId }>) => openPoints.map(({ id }) => PLACE_NAMES[id]).join(" and ");

/**
 * The one answer to what a static study asks. Everything that states a verdict
 * reads it. Null for the other analyses, which have no goal.
 */
export function answerFor({ project, study, displayModel, result }: AnswerInput): Answer | null {
  if (study.type !== "static_stress") return null;
  const { unitSystem } = project;
  const goal = goalOf(study);
  const answer = (kind: AnswerKind, word: string, sentence: string, rest: Partial<Answer>): Answer => ({
    kind, word, sentence, reasons: [], goal, isStartingGoal: isStartingGoal(study), goals: [], openPoints: [], cases: [], next: [], ...rest
  });
  if (!result) return answer("not_run", "Not run yet", "", { next: [{ id: "run" }] });
  if (result.outdatedBy) {
    // The load case tabs keep the factors of the last run, held against nothing any more.
    const lastCases = answerFor({ project, study, displayModel, result: { ...result, outdatedBy: null } })?.cases ?? [];
    return answer("outdated", "Outdated", outdatedSentence(result.outdatedBy), { cases: lastCases.map((item) => ({ ...item, state: "open" as const, goals: {} })), next: [{ id: "run_again" }] });
  }
  if (!isStructuralResultSummary(result.summary)) return null;

  const basis = resolveSafetyFactorBasis({ study, customMaterials: project.customMaterials, displayModel, unitSystem });
  /** Undefined where no strength is known. */
  const factorOf = ({ stress, safetyFactor }: Peak) => (stress > 0 ? safetyFactor && safetyFactor * basis.factor : Number.POSITIVE_INFINITY);
  const stressText = ({ solved, peak }: Found, share = 1) => formatStress(peak.stress * share, solved.summary.maxStressUnits, unitSystem);
  const lengthText = (millimetres: number) => formatLength(millimetres, "mm", unitSystem);

  const tier = classifyResultProvenance(result.summary.provenance);
  if (tier !== "production_fea" && tier !== "imported_file") {
    const chip = resultTierChip(result.summary.provenance);
    const factor = factorText(factorOf(peakOf(result.summary)));
    return answer("about", chip.label, `Safety factor about ${factor}. Moves about ${lengthText(movementMm(result.summary))}.`, { reasons: [chip.description], next: [{ id: "run" }] });
  }

  const solved = solvedCases({ project, study, displayModel }, result, (summary) => assessResultQuality({ summary, study, displayModel, unitSystem }).lines);
  const asked = goal.safetyFactor;
  const limitMm = goal.maxDisplacementMm;
  const judgesStress = asked !== undefined || limitMm === undefined;
  const missesFactor = (peak: Peak) => asked !== undefined && !isAtLeast(factorOf(peak) ?? 0, asked);
  const chosen = (judgesStress && study.judgedFromMm) || {};
  const canChoose = solved.every(({ regions }) => regionsBeyond(regions, chosen));
  const judgedFromMm = canChoose ? chosen : {};
  const open = (judgesStress ? openPointsOf(solved, missesFactor, judgedFromMm) : []).map((point) => {
    const mm = judgedFromMm[point.id];
    return { ...point, ...(mm !== undefined ? { judgedFrom: { mm, text: lengthText(mm) } } : {}) };
  });
  const cases = casesBeyond(solved, (regions) => judgedRegionsOf(regions, open));
  const judgedRegions = STRESS_REGIONS.filter((region) => open.every(({ id }) => id !== region));
  const endless = (["corner", "held_edge"] as const).filter((id) => judgedFromMm[id] === 0 && worstOf(cases, [id]) && !settlesIn(id, cases));
  const settled = (judgesStress ? (["corner", "held_edge"] as const) : []).filter((id) => worstOf(cases, [id]) && settlesIn(id, cases));
  const hasRoom = (value: number | undefined) => asked !== undefined && value !== undefined && value >= AMPLE_ROOM * asked;
  const judgedWorst = judgesStress ? worstOf(cases, judgedRegions) : undefined;
  // Of a case that has only a stress that is left out, no more is known than that the rest of the part has less.
  const hidden = judgesStress ? worstOf(cases.filter((solved) => !worstOf([solved], judgedRegions)), STRESS_REGIONS) : undefined;
  const isJudged = !hidden || (judgedWorst !== undefined && (missesFactor(judgedWorst.peak) || moreLoaded(judgedWorst.peak, hidden.peak) === judgedWorst.peak));
  const strength = isJudged ? judgedWorst : hasRoom(factorOf(hidden!.peak)) ? hidden : undefined;
  const factor = strength && factorOf(strength.peak);
  // What only a line farther out leaves out must not make room for the rest.
  const usualWorst = worstOf(solved, judgedRegions);
  const restHasRoom = hasRoom(factor) && (!usualWorst || hasRoom(factorOf(usualWorst.peak)));
  const mostMoved = (among: SolvedCase[]) => among.reduce((most, next) => (next.movementMm > most.movementMm ? next : most));
  const loose = cases.filter(({ summary }) => isMovementRelative(summary));
  const tooFar = cases.filter((solved) => limitMm !== undefined && !isAtMost(solved.movementMm, limitMm) && !loose.includes(solved));
  const movement = mostMoved(tooFar.length ? tooFar : cases);

  const { acceptedPoint } = study;
  const isSameSetup = acceptedPoint !== undefined && acceptedPoint.setupFingerprint === setupFingerprint(project, study, displayModel);
  const openPoints = open.map(({ id, text, judgedFrom }): OpenPoint => {
    const found = worstOf(cases, [id])!;
    const isOfPlace = found.peak.stress === worstOf(solved, [id])!.peak.stress;
    const usualMm = found.peak.curve?.usualMm ?? found.peak.bandMm ?? 0;
    const [chosenMm, acceptedMm] = [judgedFrom?.mm ?? usualMm, acceptedPoint?.judgedFromMm ?? usualMm];
    // A distance that reads the same is the same: the one of the solve has more digits than the one somebody types.
    const isAccepted = isSameSetup && (chosenMm <= acceptedMm || lengthText(chosenMm) === lengthText(acceptedMm));
    const own = factorOf(found.peak);
    const reason = acceptedPoint?.point === id ? acceptedPoint.reason : undefined;
    // Room in the rest says little where the point itself already misses the goal.
    const blocks = asked !== undefined && !(reason && isAccepted) && !hasRoom(own) && !(restHasRoom && isAtLeast(own ?? 0, asked));
    return {
      id,
      note: reason && isAccepted
        ? `You accepted ${PLACE_NAMES[id]}: ${reason}`
        : blocks || asked === undefined
          ? `${text} On this mesh ${isOfPlace ? "it is" : "the highest stress left out is"} ${stressText(found)}${forCase(found.solved.name)}, a safety factor of ${factorText(own)}.`
          : `Stress at ${PLACE_NAMES[id]} has no settled value, but ${hasRoom(own) ? "with" : "the rest of the part has"} at least ${AMPLE_ROOM} times the asked safety factor${hasRoom(own) ? "" : ", so"} it does not stand in the way.`,
      stress: stressText(found),
      safetyFactor: factorText(own),
      ...(found.peak.bandMm !== undefined ? { leftOutWithin: { mm: chosenMm, text: lengthText(chosenMm) } } : {}),
      ...(judgedFrom ? { judgedFrom } : {}),
      place: placeOf(found.solved, found),
      blocks,
      ...(reason ? { [isAccepted ? "acceptedReason" : "lapsedReason"]: reason } : {}),
      ...(reason && isSameSetup && !isAccepted ? { lapsedFrom: lengthText(acceptedMm) } : {})
    };
  });

  const leftOut = leftOutText(open);
  const away = leftOut && strength !== hidden ? ` ${judgedPlaceText(open)}` : "";
  const goals: Measured[] = [
    ...(strength && asked !== undefined && factor !== undefined ? [goalResult("safety_factor", factor, asked, factorText, placeOf(strength.solved, strength))] : []),
    ...(limitMm !== undefined ? [goalResult("movement", movement.movementMm, limitMm, lengthText, placeOf(movement))] : [])
  ];
  const sentenceOf = ({ quantity, found, asked: limit, place }: Measured, where: string) => (quantity === "safety_factor"
    ? `Safety factor ${found}${where}${forCase(place.caseName)}, asked ${limit}.`
    : `Moves ${found}${forCase(place.caseName)}, allowed ${limit}.`);
  const accepted = openPoints.filter((point) => point.acceptedReason);
  const governing = strength?.solved.summary.solveRecord?.governingBody;
  // Beyond yield only a run that lets the material yield knows how far the part moves. At a corner or a held edge the stress says nothing about it.
  const elastic = worstOf(solved.filter(({ known }) => known !== "peak"), ["rest"]);
  const yieldFactor = elastic?.peak.safetyFactor ?? Number.POSITIVE_INFINITY;
  const isBeyondYield = yieldFactor < 1;
  // Of what is judged, where that is known. The places left out have no settled stress to hold against anything.
  // Judged from farther out than usual, the stress between can still be past yield.
  const judgedYields = strength && strength.solved.known !== "peak" && (!isBeyondYield || (strength.peak.safetyFactor ?? 1) < 1);
  const nearYield = judgedYields ? strength : elastic;
  const nearYieldFactor = nearYield?.peak.safetyFactor;
  const hasPlaces = solved.some(({ regions }) => regions.corner || regions.held_edge);
  const nearYieldPlace = judgedYields ? (leftOut && strength !== hidden ? ` ${judgedPlaceText(open)}` : "") : hasPlaces ? " away from sharp corners and held edges" : "";
  // Closer than the elements there are large, the stress of the place itself is all the mesh can give.
  const unresolved = open.find(({ id, judgedFrom }) => {
    const place = strength?.solved.regions[id];
    return judgedFrom && strength?.region === "rest" && strength.peak.stress === place?.stress && judgedFrom.mm < place.curve!.meshMm;
  });
  const notes = [
    ...(unresolved ? [`The elements at ${PLACE_NAMES[unresolved.id]} are too large to show the stress from ${unresolved.judgedFrom!.text} on, so this is the one at ${PLACE_NAMES[unresolved.id]} itself.`] : []),
    ...(canChoose ? [] : [`${EARLIER_VERSION}so its stress is judged from the usual distance. Run it again to judge it from the one you chose.`]),
    ...endless.map((id) => `Stress at ${PLACE_NAMES[id]} is judged here as it is on this mesh. It rises with every finer mesh.`),
    ...(asked === undefined ? [] : openPoints.filter((point) => !point.blocks).map(({ note }) => note)),
    ...(isBeyondYield ? [YIELDS] : []),
    ...(loose.length ? [MOVES_RELATIVELY] : []),
    ...(governing ? [`The lowest safety factor of the whole part is in ${governing.body} (${governing.material}).`] : []),
    ...(basis.fallbackReason ? [basis.fallbackReason] : [])
  ];
  const highest = (where: string) => (strength && asked !== undefined && factor !== undefined && Number.isFinite(factor)
    ? [`Highest stress ${stressText(strength)}${where}, ${stressText(strength, factor / asked)} allowed.`]
    : []);

  const meets = ({ quantity, limit }: Measured, { regions, movementMm: moves }: Reading, growth = 1) => {
    if (quantity === "movement") return isAtMost(moves * growth, limit);
    const peak = judgedRegions.map((region) => regions[region]).reduce(moreLoaded, undefined);
    return !peak || isAtLeast(factorOf(peak) ?? 0, limit * growth);
  };
  const finestOf = new Map(cases.map((solved) => [solved, finestReading(solved.check, judgedRegions)]));
  // A finer mesh knows better than this run, so a goal only one of them meets is neither met nor missed.
  const misses = (item: Measured, solved: SolvedCase) => !(item.quantity === "movement" && loose.includes(solved)) && !meets(item, solved) && !(finestOf.get(solved) && meets(item, finestOf.get(solved)!));
  const gaveWayIn = ({ summary }: SolvedCase) => summary.nonlinear !== undefined && summary.nonlinear.loadFraction < 1;
  const meshGapsIn = (solved: SolvedCase) => meshGapsOf(solved, judgesStress ? judgedRegions : [], away, endless);
  const meshGap = firstGap(cases, meshGapsIn);
  const wantedMeshes = cases.flatMap(meshGapsIn).flatMap(({ action }) => (action?.id === "check_finer_meshes" || action?.id === "use_finer_mesh" ? [action] : []));
  const comparisons = wantedMeshes.filter(({ id }) => id === "check_finer_meshes");
  /** One finer mesh is for all load cases, so the finest that one of them asks for. */
  const finerMesh = wantedMeshes.find((step) => step.id === "use_finer_mesh" && step.beyondCheck) ?? wantedMeshes.find(({ id }) => id === "use_finer_mesh");
  const meshSteps = (finer: MeshStep | undefined): Pick<Answer, "meshSteps"> => ({ meshSteps: [...comparisons, ...(finer ? [finer] : [])] });
  const isCompared = cases.some(({ check }) => check.record);
  const comparedSizeMm = Math.min(...cases.map((solved) => comparedSizeOf(solved, study)));
  const roomOf = ({ quantity, value, limit }: Measured) => (quantity === "safety_factor" ? value / limit : limit / value);
  const multiplier = Math.min(...goals.map(roomOf));
  // Stress and movement grow in proportion to the loads up to yield, and a place left out would decide before the goal does.
  const canScale = !(limitMm !== undefined && loose.length) && Number.isFinite(multiplier) && multiplier <= yieldFactor && openPoints.every(({ acceptedReason }) => acceptedReason);
  /** The state of a goal, or of it in one case. */
  type StateOf = (goal: Measured, solved?: SolvedCase) => GoalState;
  const movementOf = (solved: SolvedCase): Deciding => ({ quantity: "movement", value: lengthText(solved.movementMm), place: placeOf(solved) });
  const stressAt = (found: Found): Deciding => {
    const own = factorOf(found.peak);
    // As the goal has it: rounding must not make a shortfall read as met.
    const text = (found.peak === strength?.peak && goals.find(({ quantity }) => quantity === "safety_factor")?.found) || factorText(own);
    return { quantity: "safety_factor", value: `${stressText(found)}${own === undefined ? "" : `, safety factor ${text}`}`, place: placeOf(found.solved, found) };
  };
  const judgedStress = strength && stressAt(strength);
  const decidingOf = (stateOf: StateOf): Deciding => {
    const rank = (item: Measured) => STATES_BY_WEIGHT.indexOf(stateOf(item));
    const [first] = [...goals].sort((left, right) => rank(left) - rank(right) || roomOf(left) - roomOf(right));
    if (first?.quantity === "movement" || !(strength ?? hidden)) return movementOf(movement);
    return judgedStress ?? { quantity: "safety_factor", place: placeOf(hidden!.solved, hidden) };
  };
  /** Of a place that is left out the sentence names the case that is worst without it, whose figures are shown. */
  const decidingCaseId = ({ place: { region, variantId } }: Deciding) => (region && strength && !judgedRegions.includes(region) ? strength.solved.variantId : variantId);
  const judged = (kind: AnswerKind, word: string, sentence: string, rest: Partial<Answer>, stateOf: StateOf = () => "open", decides = rest.decides ?? decidingOf(stateOf)) => answer(kind, word, sentence, {
    goals: goals.map((item) => ({ ...item, state: stateOf(item) })),
    openPoints,
    cases: cases.map((solved): JudgedCase => {
      const found = worstOf([solved], judgedRegions);
      const stateHere = (item: Measured): GoalState => {
        // A shortfall whose place is not known may be one at a corner.
        if (gaveWayIn(solved) || (misses(item, solved) && (item.quantity === "movement" || solved.known !== "peak"))) return "missed";
        return stateOf(item, solved) === "met" ? "met" : "open";
      };
      const states = goals.map(stateHere);
      return {
        ...(solved.variantId ? { variantId: solved.variantId } : {}),
        ...(found ? { stress: stressText(found), safetyFactor: factorOf(found.peak) } : {}),
        place: placeOf(solved, found),
        movementMm: solved.movementMm,
        state: gaveWayIn(solved) || states.includes("missed") ? "missed" : states.length && states.every((state) => state === "met") ? "met" : "open",
        goals: Object.fromEntries(goals.map(({ quantity }, index) => [quantity, states[index]])),
        decides: solved.variantId !== undefined && solved.variantId === decidingCaseId(decides)
      };
    }),
    ...(endless.length ? { judgedAtPlace: endless } : {}),
    ...(settled.length ? { settledPlaces: settled } : {}),
    ...(Number.isFinite(comparedSizeMm) ? { comparedSizeMm } : {}),
    decides,
    ...(judgedStress ? { judgedStress } : {}),
    ...(kind !== "undecided" && canScale ? { loadMultiplier: multiplier } : {}),
    meshes: {
      id: "convergence",
      label: "Mesh check",
      ...(isCompared && !meshGap
        ? { value: "Agree", status: "pass", detail: `The two finest meshes agree within ${formatPercent(CONVERGED_WITHIN.displacement)} on movement and ${formatPercent(CONVERGED_WITHIN.peak_stress)} on stress.` }
        : { value: isCompared ? "Still open" : "Not compared", status: "check", detail: meshGap?.text ?? NOT_CHECKED })
    },
    ...(nearYield && nearYieldFactor !== undefined && Number.isFinite(nearYieldFactor) ? {
      yields: {
        id: "yield",
        label: "Stress against yield",
        value: formatPercent(1 / nearYieldFactor),
        status: nearYieldFactor < 1 ? "check" : "pass",
        detail: `Closest to yield is ${stressText(nearYield)}${nearYieldPlace}${forCase(nearYield.solved.name)}. The material there yields at ${stressText(nearYield, nearYieldFactor)}.${isBeyondYield ? ` ${YIELDS}` : ""}`
      }
    } : {}),
    ...rest
  });

  const gaveWay = cases.find(gaveWayIn);
  const lacksYielding = goal.maxPlasticStrain !== undefined;
  if (asked === undefined && limitMm === undefined && !lacksYielding) {
    const trouble = gaveWay ? assessStructuralResult(gaveWay.summary, basis.strength).message : obstacleOf(cases, ["equilibrium", "residual", "load", "displacement_size"])?.detail;
    const stress = strength ? `Highest stress ${stressText(strength)}${away}${forCase(strength.solved.name)}, safety factor ${factorText(factor)}. ` : "";
    return judged("figures", "Values", `${stress}Moves ${lengthText(movement.movementMm)}${forCase(movement.name)}.`, {
      reasons: [...(trouble ? [trouble] : []), ...(strength ? [] : [REST_NOT_KEPT]), ...(loose.length ? [MOVES_RELATIVELY] : []), "Nothing is asked of the part, so nothing is judged.", ...notes.filter((note) => note !== MOVES_RELATIVELY)],
      ...meshSteps(finerMesh),
      next: [...(strength ? [] : [{ id: "run_again" as const }]), { id: "report" }]
    });
  }

  if (gaveWay) {
    const { title, message } = assessStructuralResult(gaveWay.summary, basis.strength);
    const last = stressAt(worstOf([gaveWay], judgedRegions) ?? worstOf([gaveWay], STRESS_REGIONS)!);
    return judged("no", "No", `${title}${forCase(gaveWay.name)}.`, {
      reasons: [message, ...notes],
      decides: { ...last, value: `${last.value} at ${formatPercent(gaveWay.summary.nonlinear!.loadFraction)} of the load` },
      isOfPartLoad: true,
      next: [{ id: "go_to", step: "loads" }, { id: "report" }]
    }, () => "missed");
  }
  const undecided = (words: string, reasons: string[], next: AnswerAction[], stateOf?: StateOf, decides?: Deciding, rest?: Partial<Answer>) =>
    judged("undecided", "Undecided", words, { reasons: [...reasons, ...notes.filter((note) => note !== words)], next, ...(decides ? { decides } : {}), ...rest }, stateOf);
  const blockedBy = ({ sentence: words, detail, step, solved }: Obstacle) => undecided(words, [detail], [{ id: "go_to", step }], undefined, { quantity: "movement", place: placeOf(solved) });
  // Without balance or a solution the figures mean nothing, not even a shortfall.
  const unsolved = obstacleOf(cases, ["equilibrium", "residual", "load"]);
  if (unsolved) return blockedBy(unsolved);

  const missed = goals.filter((item) => cases.some((solved) => misses(item, solved)));
  const disputes = goals.flatMap((item) => cases.flatMap((solved) => {
    const finest = finestOf.get(solved);
    if (!finest) return [];
    const { quantity } = item;
    const stress = worstOf([solved], judgedRegions);
    const about = quantity === "movement" || !stress ? movementOf(solved) : stressAt(stress);
    const [name, growth] = quantity === "movement" ? ["Movement", finest.movementGrowth] : [`Stress${away}`, finest.stressGrowth];
    const where = solved.name ? `${solved.name}: ` : "";
    const isMet = meets(item, solved);
    if (meets(item, finest) !== isMet) return [{ quantity, about, isRising: false, text: `${where}${name} ${isMet ? "meets the goal on this mesh and misses it" : "misses the goal on this mesh and meets it"} on the finest mesh of the check.` }];
    return isMet && !meets(item, finest, growth) ? [{ quantity, about, isRising: true, text: `${where}${name} still rises with finer meshes, by ${formatPercent(growth - 1)} in the last step, and one more step like it misses the goal.` }] : [];
  }));
  // No mesh settles the stress at a place that is judged itself, only another part does.
  const isEndless = strength !== undefined && endless.some((id) => id === strength.region);
  const settling = disputes.filter(({ quantity }) => quantity === "movement" || !isEndless);
  const blocking = openPoints.filter(({ blocks }) => blocks);
  const isCoarseAt = (id: OpenPointId, { regions }: Reading) => regions[id]?.meshTooCoarse === true && !hasRoom(factorOf(regions[id]));
  // Where the finest mesh of the check shows the wall, that one has been held against the goal as well.
  const coarse = asked === undefined ? [] : cases.filter((solved) => open.some(({ id }) => isCoarseAt(id, solved) && isCoarseAt(id, finestOf.get(solved) ?? solved)));
  const isCoarse = coarse.length > 0;
  const restUnknown = asked !== undefined && !strength;
  const hasRoomThroughout = goals.every(({ quantity, value, limit }) => (quantity === "movement" ? limit >= AMPLE_ROOM * value : hasRoom(value)));
  // Linear elements read low by more than a coarse mesh of quadratic ones does, so meeting the goal on them shows little.
  const linear = hasRoomThroughout ? undefined : cases.filter((solved) => meshGapsOf(solved, judgedRegions, away, endless).length).flatMap(({ quality }) => quality.filter(({ id, status }) => id === "mesh" && status === "check"))[0];
  /** What the doubts leave of each goal. */
  const stateOf: StateOf = (item, solved) => {
    if (solved ? misses(item, solved) : missed.includes(item)) return "missed";
    const isOpen = item.quantity === "movement" ? isBeyondYield || (solved ? loose.includes(solved) : loose.length > 0) : blocking.length > 0 || isCoarse;
    return isOpen || linear || disputes.some(({ quantity }) => quantity === item.quantity) ? "open" : "met";
  };

  // A shortfall whose place is not known may be one at a corner.
  const placeUnknown = strength?.solved.known === "peak";
  if (missed.some(({ quantity }) => quantity === "movement" || !placeUnknown)) {
    // Nothing left out is worse where the highest stress of the whole part misses the goal.
    const where = strength?.peak === worstOf(cases, STRESS_REGIONS)?.peak ? "" : away;
    const missesStrength = missed.some(({ quantity }) => quantity === "safety_factor");
    return judged("no", "No", missed.map((item) => sentenceOf(item, where)).join(" "), {
      reasons: [...(missesStrength ? [...highest(where), ...(where ? [`That does not even count ${leftOut}.`] : [])] : []), ...notes],
      ...meshSteps(missesStrength && unresolved ? { id: "use_finer_mesh" } : undefined),
      next: [...(missesStrength && unresolved ? [{ id: "use_finer_mesh" as const }] : []), ...(missesStrength && isEndless && strength.region === "corner" ? [{ id: "use_part_with_fillets" as const }] : []), { id: "report" }]
    }, stateOf);
  }

  if (lacksYielding) return undecided(NEEDS_YIELDING, ['Turn on "Material can yield" and run again.'], [{ id: "go_to", step: "run" }, { id: "report" }]);

  const lead = accepted.length ? "With 1 point you accepted. " : "";
  const sentence = `${lead}${goals.map((item) => sentenceOf(item, away)).join(" ")}`;
  const movesTooFar = obstacleOf(cases, ["displacement_size"]);
  if (movesTooFar) return blockedBy(movesTooFar);
  if (limitMm !== undefined && loose.length) {
    return undecided(MOVES_RELATIVELY, ["The load does not push it that way, so the stresses are valid. Hold the part there and run again."], [{ id: "go_to", step: "supports" }, { id: "report" }], stateOf, movementOf(mostMoved(loose)));
  }
  if (limitMm !== undefined && elastic && isBeyondYield) {
    return undecided(YIELDS, [`Stress reaches ${stressText(elastic)}, and the material yields at ${stressText(elastic, yieldFactor)}. Turn on "Material can yield" and run again to see how far the part moves.`], [{ id: "go_to", step: "run" }, { id: "report" }], stateOf, movementOf(elastic.solved));
  }
  if (missed.length) {
    return undecided(sentence, [`${EARLIER_VERSION}which did not say whether its highest stress is at a sharp corner, where it has no settled value.`], [{ id: "run_again" }]);
  }
  if (strength && factor === undefined) return undecided("The material has no strength to measure the stress against.", [], [{ id: "go_to", step: "material" }], undefined, judgedStress);

  if (blocking.length || isCoarse || restUnknown || disputes.length || linear) {
    const unchecked = cases.find(({ check }) => check.gap);
    const canAccept = blocking.length === 1 && !accepted.length;
    const isEarlier = cases.some(({ known }) => known !== "regions");
    const needsFinerMesh = isCoarse || restUnknown || settling.length > 0 || (linear !== undefined && !unchecked);
    const beyondCheck = isCoarse ? coarse.some((solved) => finestOf.get(solved)) : !restUnknown && (settling.some(({ isRising }) => isRising) || (finerMesh?.id === "use_finer_mesh" && finerMesh.beyondCheck === true));
    const finer: MeshStep | undefined = needsFinerMesh ? { id: "use_finer_mesh", ...(beyondCheck ? { beyondCheck } : {}) } : undefined;
    const unsettled = blocking[0] ? worstOf(cases, [blocking[0].id]) : restUnknown ? hidden : undefined;
    // The first reason stands beside the first button, so it is the one for it.
    return undecided(restUnknown ? `The highest stress is at ${PLACE_NAMES[hidden!.region]}${forCase(hidden!.solved.name)}, where it has no settled value.` : sentence, [
      ...disputes.map(({ text }) => text),
      ...(restUnknown && isEarlier ? [REST_NOT_KEPT] : []),
      ...(isCoarse || (restUnknown && !isEarlier) ? [`The elements at ${PLACE_NAMES[open[0]!.id]} are larger than the wall is thick, so the stress beside it can be higher than it reads.`] : []),
      ...open.filter(({ id }) => blocking.some((point) => point.id === id)).map(({ text }) => text),
      ...(linear ? [linear.detail] : []),
      ...(factor !== undefined && Number.isFinite(factor) && blocking.length && !blocking.some(({ id }) => missesFactor(worstOf(cases, [id])!.peak))
        ? [`${capitalize(leftOutText(blocking))} would miss the goal only above ${formatResultNumber(factor / asked!)} times the highest stress of the rest.`]
        : []),
      ...highest(away)
    ], [
      ...(restUnknown && isEarlier ? [{ id: "run_again" as const }] : finer ? [finer] : []),
      ...(blocking.some(({ id }) => id === "corner") || (isEndless && strength.region === "corner") ? [{ id: "use_part_with_fillets" as const }] : []),
      ...(linear ? [{ id: "go_to" as const, step: "mesh" as const }] : []),
      ...(canAccept ? [{ id: "accept" as const, point: blocking[0]!.id }] : []),
      ...(unchecked?.caseId !== undefined && !isEarlier ? [{ id: "check_finer_meshes" as const, caseId: unchecked.caseId }] : []),
      { id: "report" }
    ], stateOf, disputes[0]?.about ?? (unsettled && stressAt(unsettled)), meshSteps(finer ?? finerMesh));
  }

  const unused = loadsInNoColumn(study);
  const gap = firstGap(cases, (solved) => gapsOf(solved, { isFromFile: tier === "imported_file", unused: unused.length ? `${inNoLoadCase(study, unused)}, so this run did not solve ${unused.length > 1 ? "them" : "it"}.` : "", judgedRegions: judgesStress ? judgedRegions : [], away, endless }));
  if (!gap) return judged("yes", "Yes", sentence, { reasons: [...highest(away), ...notes], next: [{ id: "report" }] }, stateOf);
  const risesAtHeldEdge = strength?.region === "held_edge" && !strength.solved.check.record;
  return judged("probably", "Probably", sentence, {
    reasons: [gap.text, ...(risesAtHeldEdge ? ["The highest stress is at the edge of a held face, where it rises with finer meshes."] : []), ...highest(away), ...notes],
    ...meshSteps(finerMesh),
    next: [...(gap.action ? [gap.action] : []), { id: "report" }]
  }, stateOf);
}

function solvedCases(
  { project, study, displayModel }: Omit<ConvergenceSetup, "caseId"> & { project: AnswerInput["project"] },
  { summary, variants }: Pick<ResultData, "summary" | "variants">,
  qualityOf: (summary: StructuralResultSummary) => QualityLine[]
): SolvedCase[] {
  // The envelope only repeats the extremes of the cases.
  const solved = variants.filter((variant) => variant.kind !== "envelope");
  const entries: Array<{ summary: typeof summary; variant?: RunVariantRef }> = solved.length ? solved.map((variant) => ({ summary: variant.summary, variant })) : [{ summary }];
  const columns = loadColumns(study);
  return entries.flatMap(({ summary: ofCase, variant }): SolvedCase[] => {
    if (!isStructuralResultSummary(ofCase)) return [];
    const caseId = solvedLoadCaseId(study, variant);
    const { regions, peakSite } = ofCase.solveRecord?.stress ?? {};
    return [{
      ...(entries.length > 1 && variant ? { name: variant.name, variantId: variant.id } : {}),
      ...(caseId !== undefined ? { caseId } : {}),
      loadIds: [...columns.find(({ id }) => id === caseId)?.factors.keys() ?? []],
      summary: ofCase,
      movementMm: movementMm(ofCase),
      regions: regionsOf(ofCase),
      known: regions ? "regions" : peakSite ? "site" : "peak",
      quality: qualityOf(ofCase),
      check: caseId === undefined ? { gap: { rank: MESH_RANK, text: NOT_CHECKED } } : meshCheckOf({ project, study, displayModel, caseId }, ofCase)
    }];
  });
}

/** The highest stress in each region. An earlier version kept only one, and where that is. */
export function regionsOf(summary: StructuralResultSummary): SolvedRegions {
  const { regions, peakSite } = summary.solveRecord?.stress ?? {};
  return regions ?? { [peakSite === "inside_corner" ? "corner" : peakSite === "support_edge" ? "held_edge" : "rest"]: peakOf(summary) };
}

/** The highest stress of a result whose regions are not known. */
function peakOf({ maxStress, safetyFactor, solveRecord }: StructuralResultSummary): Peak {
  return { stress: Math.abs(maxStress), ...(safetyFactor > 0 ? { safetyFactor } : {}), pointMm: solveRecord?.stress?.peakPointMm };
}

const MESH_RANK = 3;
const NOT_CHECKED = "It has not been checked yet how much the result changes with finer meshes.";

export function meshCheckOf(setup: ConvergenceSetup & { project: AnswerInput["project"] }, summary: StructuralResultSummary): MeshCheck {
  const action: AnswerAction = { id: "check_finer_meshes", caseId: setup.caseId };
  const found = convergenceRecordForCase(setup);
  if (!found) return { gap: { rank: MESH_RANK, text: NOT_CHECKED, action } };
  if (!found.current) return { gap: { rank: MESH_RANK, text: "The mesh check was made for another setup.", action } };
  if (found.record.importedFromFile) return { record: found.record, gap: { rank: MESH_RANK, text: CHECK_FROM_FILE_NOTE, action } };
  const record = comparedMeshes(found.record, summary);
  const advice = inconclusiveAdvice(record);
  const finestElements = record.rungs.findLast(({ status }) => status === "complete")?.actualElementCount;
  if (advice) return { finestElements, gap: { rank: MESH_RANK, text: advice.message, action: advice.remedy === "finer_mesh" ? { id: "use_finer_mesh", beyondCheck: true } : action } };
  return { record, finestElements };
}

/** The places whose stress is left out: a sharp corner until it settles, and the edge of a held face where it is what stands against the goal. */
function openPointsOf(solved: readonly SolvedCase[], misses: (peak: Peak) => boolean, judgedFromMm: JudgedFromMm): Array<{ id: OpenPointId; text: string }> {
  const corner = judgedFromMm.corner === 0 || settlesIn("corner", solved) ? undefined : worstOf(solved, ["corner"]);
  const others: StressRegion[] = corner ? ["rest"] : ["corner", "rest"];
  const cases = corner ? casesBeyond(solved, (regions) => regionsBeyond(regions, { corner: judgedFromMm.corner })) : solved;
  const heldEdge = judgedFromMm.held_edge === 0 ? undefined : worstOf(cases, ["held_edge"]);
  const rise = Math.max(0, ...cases.map(({ check }) => (check.record ? riseAtHeldEdge(check.record, others) : 0)));
  const points: Array<{ id: OpenPointId; text: string }> = [];
  if (corner) {
    points.push({ id: "corner", text: `Stress at a sharp inside corner grows without limit with finer meshes${misses(corner.peak) ? ", and on this mesh it already misses the goal" : ""}.` });
  }
  if (heldEdge && rise > 0) {
    points.push({ id: "held_edge", text: `Stress at the edge of the held face still rises with finer meshes, by ${formatPercent(rise)} in the last step.` });
  } else if (heldEdge && misses(heldEdge.peak) && moreLoaded(worstOf(cases, others)?.peak, heldEdge.peak) === heldEdge.peak) {
    points.push({ id: "held_edge", text: "Stress at the edge of a rigidly held face rises with finer meshes, and here it misses the goal." });
  }
  return points;
}

/** Whether the stress at a place stops changing on meshes fine enough to show it, in every load case. */
function settlesIn(region: OpenPointId, cases: readonly SolvedCase[]): boolean {
  return cases.every(({ check: { record, gap } }) =>
    record !== undefined && !gap && !record.rungs.at(-1)!.regions?.[region]?.meshTooCoarse && analyzeRegionStress(record, [region])?.verdict === "converged");
}

/** The cases and the meshes of their checks with other regions. One that has none of them then is as one of an earlier version. */
function casesBeyond(cases: readonly SolvedCase[], beyond: <Regions extends SolvedRegions>(regions: Regions) => Regions | undefined): SolvedCase[] {
  const onMesh = (rung: MeshConvergenceRung) => ({ ...rung, regions: rung.regions && beyond(rung.regions) });
  return cases.map(({ check: { record, ...check }, ...solved }) => ({
    ...solved,
    regions: beyond(solved.regions) ?? {},
    check: { ...check, ...(record ? { record: { ...record, rungs: record.rungs.map(onMesh) } } : {}) }
  }));
}

/** What the finest mesh of a check gives, and the factor by which its last step raised a value that has not settled. */
function finestReading({ record, gap }: MeshCheck, judgedRegions: readonly StressRegion[]): Reading & { stressGrowth: number; movementGrowth: number } | undefined {
  const finest = gap ? undefined : record?.rungs.at(-1);
  if (!record || !finest?.regions || finest.maxDisplacement === undefined) return undefined;
  const growth = (analysis: ConvergenceAnalysis | null) => (analysis && analysis.verdict !== "inconclusive" && !lastMeshesAgree(analysis) && analysis.values[2]! > analysis.values[1]! ? 1 + analysis.lastChange! : 1);
  return {
    regions: finest.regions,
    movementMm: movementMm({ maxDisplacement: finest.maxDisplacement, maxDisplacementUnits: finest.displacementUnits ?? "mm" }),
    stressGrowth: growth(analyzeRegionStress(record, judgedRegions)),
    movementGrowth: growth(analyzeConvergence(record).displacement)
  };
}

/** By how much the last mesh raised the stress at the held edge, or zero where the meshes agree or `others` carry more. */
function riseAtHeldEdge(record: MeshConvergenceRecord, others: readonly StressRegion[]): number {
  const held = analyzeRegionStress(record, ["held_edge"]);
  if (!held || held.verdict === "inconclusive" || lastMeshesAgree(held) || held.values[2]! < held.values[1]!) return 0;
  const finest = record.rungs[2]!.regions!;
  const isHighest = others.every((region) => moreLoaded(finest[region], finest.held_edge) === finest.held_edge);
  return isHighest ? held.lastChange! : 0;
}

function worstOf(cases: readonly SolvedCase[], regions: readonly StressRegion[]): Found | undefined {
  let worst: Found | undefined;
  for (const solved of cases) {
    const found = worstIn(solved.regions, regions);
    if (found && moreLoaded(worst?.peak, found.peak) === found.peak) worst = { solved, ...found };
  }
  return worst;
}

function worstIn(solved: SolvedRegions, regions: readonly StressRegion[]): { region: StressRegion; peak: Peak } | undefined {
  let worst: { region: StressRegion; peak: Peak } | undefined;
  for (const region of regions) {
    const peak = solved[region];
    if (peak && moreLoaded(worst?.peak, peak) === peak) worst = { region, peak };
  }
  return worst;
}

interface Obstacle {
  sentence: string;
  detail: string;
  step: StepId;
  solved: SolvedCase;
}

const OBSTACLES = {
  load: { sentence: "No load reaches the part", step: "loads" },
  equilibrium: { sentence: "The forces are not in balance", step: "supports" },
  residual: { sentence: "The equations are not solved", step: "mesh" },
  displacement_size: { sentence: "The part moves too far for this analysis", step: "loads" }
} as const satisfies Partial<Record<QualityLine["id"] | "load", Omit<Obstacle, "detail" | "solved">>>;

/** A factor this large, and a movement this small, are only what rounding leaves of loads that cancel. */
export const NO_STRESS_FROM = 1e12;
export const isAtRest = (summary: StructuralResultSummary) => (summary.maxStress === 0 || summary.safetyFactor > NO_STRESS_FROM) && movementMm(summary) < 1e-12;

/** The first of these measurements that is too far off to answer anything. */
function obstacleOf(cases: readonly SolvedCase[], ids: ReadonlyArray<keyof typeof OBSTACLES>): Obstacle | undefined {
  for (const id of ids) {
    for (const solved of cases) {
      const { quality, name, loadIds } = solved;
      // Loads that reach the part in another case cancel out in this one.
      const isUnloaded = isAtRest(solved.summary)
        && !cases.some((other) => !isAtRest(other.summary) && other.loadIds.some((id) => loadIds.includes(id)));
      const detail = id === "load"
        ? isUnloaded && nothingLoaded(loadIds.length)
        : quality.find((line) => line.id === id && line.status === "concern")?.detail;
      if (detail) return { sentence: `${OBSTACLES[id].sentence}${forCase(name)}.`, detail, step: OBSTACLES[id].step, solved };
    }
  }
  return undefined;
}

/** What is not shown yet of one case whose figures meet the goal. */
function gapsOf(solved: SolvedCase, { isFromFile, unused, judgedRegions, away, endless }: { isFromFile: boolean; unused: string; judgedRegions: readonly StressRegion[]; away: string; endless: readonly OpenPointId[] }): Gap[] {
  const { summary, known, quality } = solved;
  const toCheck = (id: QualityLine["id"], rank: number, step?: StepId | ((line: QualityLine) => StepId)): Gap[] => quality
    .filter((line) => line.id === id && line.status === "check")
    .map((line) => ({ rank, text: line.detail, ...(step ? { action: { id: "go_to", step: typeof step === "function" ? step(line) : step } } : {}) }));
  const has = (id: QualityLine["id"]) => quality.some((line) => line.id === id);
  const isSolved = has("residual") && (summary.nonlinear !== undefined || has("equilibrium"));
  return [
    ...(isFromFile ? [{ rank: 0, text: CAME_WITH_FILE, action: { id: "run_again" as const } }] : []),
    ...(!isSolved || known !== "regions"
      ? [{ rank: 1, text: `${EARLIER_VERSION}without everything the answer needs. Run it again.`, action: { id: "run_again" as const } }]
      : []),
    ...(unused ? [{ rank: 2, text: unused, action: { id: "go_to" as const, step: "loads" as const } }] : []),
    ...toCheck("equilibrium", 2, "supports"),
    ...toCheck("residual", 2, "mesh"),
    ...toCheck("contact_settled", 2, contactStep),
    ...meshGapsOf(solved, judgedRegions, away, endless),
    ...toCheck("displacement_size", MESH_RANK + 1)
  ];
}

function meshGapsOf(solved: SolvedCase, judgedRegions: readonly StressRegion[], away: string, endless: readonly OpenPointId[]): Gap[] {
  const { check: { gap, record }, summary } = solved;
  if (isAtRest(summary)) return [];
  if (gap || !record) return gap ? [gap] : [];
  const found = worstOf([solved], judgedRegions);
  const isEndless = endless.some((id) => id === found?.region);
  return meshGaps(summary, record, judgedRegions, away, found?.peak, isEndless ? found!.region === "corner" ? { action: { id: "use_part_with_fillets" } } : {} : undefined);
}

/** The typed element size that would give as many elements as the finest mesh of the comparison has: elements grow with the third power of a smaller size. */
function comparedSizeOf({ check: { finestElements: finest }, summary }: SolvedCase, { meshSettings: { targetSizeMm } }: Study): number {
  const own = summary.solveRecord?.mesh?.elements;
  return targetSizeMm !== undefined && own && finest ? targetSizeMm * Math.cbrt(own / finest) : Number.POSITIVE_INFINITY;
}

/** Whether the last two meshes of the check agree, and this run with them. `helps` is what does where no mesh settles the stress. */
function meshGaps({ maxDisplacement, maxDisplacementUnits, maxStressUnits }: StructuralResultSummary, record: MeshConvergenceRecord, judgedRegions: readonly StressRegion[], away: string, peak: Peak | undefined, helps: Pick<Gap, "action"> | undefined): Gap[] {
  const gap = (text: string, next: Pick<Gap, "action">): Gap[] => [{ rank: MESH_RANK, text, ...next }];
  const compare = (name: string, analysis: ConvergenceAnalysis, value: number, next?: Pick<Gap, "action">): Gap[] => {
    if (analysis.verdict === "inconclusive") return gap(`${name} cannot be compared between the meshes of the check.`, next ?? { action: { id: "use_finer_mesh" } });
    if (!lastMeshesAgree(analysis)) return gap(`${name} still changes with the mesh, by ${formatPercent(analysis.lastChange!)} in the last step.`, next ?? { action: { id: "use_finer_mesh", beyondCheck: true } });
    const distance = distanceFromFinest(analysis, value);
    return distance > CONVERGED_WITHIN[analysis.quantity] ? gap(`${name} of this run is ${formatPercent(distance)} from what the finest mesh of the check gives.`, next ?? { action: { id: "use_finer_mesh" } }) : [];
  };
  const stress = peak && analyzeRegionStress(record, judgedRegions);
  if (stress === null || record.rungs.some((rung) => rung.maxDisplacement === undefined)) {
    return gap("The mesh check was made by an earlier version, which did not keep everything the answer needs.", { action: { id: "check_finer_meshes", caseId: record.caseId } });
  }
  return [
    ...compare("Movement", analyzeConvergence(record).displacement, lengthForUnits(maxDisplacement, maxDisplacementUnits, "SI").value),
    ...(stress ? compare(`Stress${away}`, stress, stressForUnits(peak.stress, maxStressUnits, "SI").value, helps) : [])
  ];
}

/** The gap to name, with its cases where it is not one of all of them. */
function firstGap(cases: readonly SolvedCase[], of: (solved: SolvedCase) => Gap[]): Gap | undefined {
  const all = cases.flatMap((solved) => of(solved).map((gap) => ({ ...gap, name: solved.name })));
  const first = all.sort((left, right) => left.rank - right.rank)[0];
  if (!first) return undefined;
  const sharing = all.filter(({ text }) => text === first.text);
  return sharing.length < cases.length ? { ...first, text: `${sharing.map(({ name }) => name).join(", ")}: ${first.text}` } : first;
}

export function goalResult(quantity: GoalResult["quantity"], value: number, limit: number, textOf: (value: number) => string, place: AnswerPlace): Measured {
  const isFactor = quantity === "safety_factor";
  const met = isFactor ? isAtLeast(value, limit) : isAtMost(value, limit);
  const [found, asked] = [textOf(value), textOf(limit)];
  // Rounding must not make a shortfall read as met.
  return { quantity, value, limit, found: !met && found === asked ? `just ${isFactor ? "under" : "over"} ${asked}` : found, asked, place };
}

function placeOf({ variantId, name }: SolvedCase, found?: Found): AnswerPlace {
  return {
    ...(variantId ? { variantId, caseName: name } : {}),
    ...(found ? { region: found.region, ...(found.peak.pointMm ? { pointMm: found.peak.pointMm } : {}) } : {})
  };
}

export function movementMm({ maxDisplacement, maxDisplacementUnits }: Pick<StructuralResultSummary, "maxDisplacement" | "maxDisplacementUnits">): number {
  const { value, units } = lengthForUnits(maxDisplacement, maxDisplacementUnits, "SI");
  return units === "m" ? value * 1000 : value;
}

export function factorText(factor: number | undefined): string {
  return factor === Number.POSITIVE_INFINITY ? "without limit" : formatResultNumber(factor);
}

export function forCase(name: string | undefined): string {
  return name ? ` for ${name}` : "";
}
