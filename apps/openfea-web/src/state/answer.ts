import { classifyResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import type { AcceptedPoint, DisplayModel, MeshConvergenceRecord, Project, RunVariantRef, StressRegion, StructuralResultSummary, Study, StudyGoal } from "@openfea/schema";
import { CHECK_FROM_FILE_NOTE, convergenceRecordForCase, solvedLoadCaseId, type ConvergenceSetup } from "../meshConvergence";
import { CONVERGED_WITHIN, analyzeConvergence, analyzeRegionStress, distanceFromFinest, formatPercent, inconclusiveAdvice, lastMeshesAgree, type ConvergenceAnalysis } from "../meshConvergenceAnalysis";
import { moreLoaded } from "../peakStressSite";
import { assessStructuralResult } from "../resultAssessment";
import { resultTierChip } from "../resultProvenance";
import { assessResultQuality, type QualityLine } from "../resultQuality";
import { resolveSafetyFactorBasis } from "../safetyFactorBasis";
import { formatLength, formatResultNumber, formatStress, lengthForUnits, stressForUnits } from "../unitDisplay";
import type { ResultData } from "./resultSession";
import { setupFingerprint } from "./runInputs";
import type { StepId } from "./steps";

export type OpenPointId = AcceptedPoint["point"];

/** What a study asks for until its user says otherwise. */
export const STARTING_GOAL: StudyGoal = Object.freeze({ safetyFactor: 2 });

/** With this many times the asked factor, a stress that keeps rising with the mesh cannot take the margin away. */
const AMPLE_ROOM = 10;

/** `figures` is a result nobody asks anything of, and `about` one that is no solve of this part. */
export type AnswerKind = "not_run" | "outdated" | "about" | "figures" | "yes" | "probably" | "undecided" | "no";

export type AnswerAction =
  | { id: "run" | "run_again" | "use_finer_mesh" | "use_part_with_fillets" | "report" }
  | { id: "check_finer_meshes"; caseId?: string }
  | { id: "accept"; point: OpenPointId }
  | { id: "go_to"; step: StepId };

/** Where a value was found. The case is absent when there is only one, the region and point for movement. */
export interface AnswerPlace {
  variantId?: string;
  caseName?: string;
  region?: StressRegion;
  /** In the solver frame. */
  pointMm?: [number, number, number];
}

/** One thing the goal asks, against the worst value over all load cases. */
export interface GoalResult {
  quantity: "safety_factor" | "movement";
  /** On the study's safety factor basis, or in millimetres. */
  value: number;
  limit: number;
  /** The same as text, in the project's units. */
  found: string;
  asked: string;
  met: boolean;
  place: AnswerPlace;
}

/** A place where the stress belongs to the mesh, so that it cannot be held against the goal. */
export interface OpenPoint {
  id: OpenPointId;
  text: string;
  /** Highest stress there on this mesh, and the safety factor it gives. */
  stress: string;
  safetyFactor: string;
  place: AnswerPlace;
  /** Whether it stands between the part and a yes. */
  blocks: boolean;
  /** The user's reason to go on without it. */
  acceptedReason?: string;
  /** The reason the user gave for a setup that has changed since. */
  lapsedReason?: string;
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
  meshTooCoarse?: boolean;
}

interface SolvedCase {
  /** Absent when there is only one. */
  name?: string;
  variantId?: string;
  /** Absent for a combination, which a mesh check does not cover. */
  caseId?: string;
  summary: StructuralResultSummary;
  regions: Partial<Record<StressRegion, Peak>>;
  /** `regions` for a run that told them apart; earlier versions kept only the highest stress, and some of them its `site`. */
  known: "regions" | "site" | "peak";
  quality: QualityLine[];
  check: MeshCheck;
}

/** A finer-mesh check of a load case, and why it cannot be relied on as it is. */
interface MeshCheck {
  record?: MeshConvergenceRecord;
  gap?: Gap;
}

/** Something that is not shown yet. The lowest rank is named first. */
interface Gap {
  rank: number;
  text: string;
  action?: AnswerAction;
}

interface Found {
  solved: SolvedCase;
  region: StressRegion;
  peak: Peak;
}

const REGIONS = ["corner", "held_edge", "rest"] as const;
const POINT_NAMES: Record<OpenPointId, string> = { corner: "the sharp corner", held_edge: "the edge of the held face" };

/**
 * The one answer to what a static study asks. Everything that states a verdict
 * reads it. Null for the other analyses, which have no goal.
 */
export function answerFor({ project, study, displayModel, result }: AnswerInput): Answer | null {
  if (study.type !== "static_stress") return null;
  const { unitSystem } = project;
  const goal = study.goal ?? STARTING_GOAL;
  const answer = (kind: AnswerKind, word: string, sentence: string, rest: Partial<Answer>): Answer => ({
    kind, word, sentence, reasons: [], goal, isStartingGoal: !study.goal, goals: [], openPoints: [], next: [], ...rest
  });
  if (!result) return answer("not_run", "Not run yet", "", { next: [{ id: "run" }] });
  if (result.outdatedBy) return answer("outdated", "Outdated", `${result.outdatedBy} The part still shows the last run.`, { next: [{ id: "run_again" }] });
  if (!isStructuralResultSummary(result.summary)) return null;

  const basis = resolveSafetyFactorBasis({ study, customMaterials: project.customMaterials, displayModel, unitSystem });
  /** Undefined where no strength is known. */
  const factorOf = ({ stress, safetyFactor }: Peak) => (stress > 0 ? safetyFactor && safetyFactor * basis.factor : Number.POSITIVE_INFINITY);
  const stressText = ({ solved, peak }: Found, share = 1) => formatStress(peak.stress * share, solved.summary.maxStressUnits, unitSystem);
  const movementText = (millimetres: number) => formatLength(millimetres, "mm", unitSystem);

  const tier = classifyResultProvenance(result.summary.provenance);
  if (tier !== "production_fea" && tier !== "imported_file") {
    const chip = resultTierChip(result.summary.provenance);
    const factor = factorText(factorOf(peakOf(result.summary)));
    return answer("about", chip.label, `Safety factor about ${factor}. Moves about ${movementText(movementMm(result.summary))}.`, { reasons: [chip.description], next: [{ id: "run" }] });
  }

  const cases = solvedCases({ project, study, displayModel }, result, (summary, variant) => assessResultQuality({ summary, project, study, displayModel, variant, unitSystem }).lines);
  const asked = goal.safetyFactor;
  const limitMm = goal.maxDisplacementMm;
  const judgesStress = asked !== undefined || limitMm === undefined;
  const open = judgesStress ? openPointsOf(cases, (peak) => asked !== undefined && (factorOf(peak) ?? 0) < asked) : [];
  const judgedRegions = REGIONS.filter((region) => open.every(({ id }) => id !== region));
  const hasRoom = (value: number | undefined) => asked !== undefined && value !== undefined && value >= AMPLE_ROOM * asked;
  // A part that is all corner still has its answer where even the corner has room.
  const everywhere = worstOf(cases, REGIONS);
  const strength = !judgesStress ? undefined : worstOf(cases, judgedRegions) ?? (everywhere && hasRoom(factorOf(everywhere.peak)) ? everywhere : undefined);
  const factor = strength && factorOf(strength.peak);
  const movement = cases.reduce((most, next) => (movementMm(next.summary) > movementMm(most.summary) ? next : most));

  const { acceptedPoint } = study;
  const isAccepted = acceptedPoint !== undefined && acceptedPoint.setupFingerprint === setupFingerprint(project, study, displayModel);
  const openPoints = open.map(({ id, text }): OpenPoint => {
    const found = worstOf(cases, [id])!;
    const reason = acceptedPoint?.point === id ? acceptedPoint.reason : undefined;
    return {
      id,
      text,
      stress: stressText(found),
      safetyFactor: factorText(factorOf(found.peak)),
      place: placeOf(found.solved, found),
      blocks: asked !== undefined && !(reason && isAccepted) && !hasRoom(factor) && !hasRoom(factorOf(found.peak)),
      ...(reason ? { [isAccepted ? "acceptedReason" : "lapsedReason"]: reason } : {})
    };
  });

  const leftOut = open.map(({ id }) => POINT_NAMES[id]).join(" and ");
  const away = leftOut && ` away from ${leftOut}`;
  const goals: GoalResult[] = [
    ...(strength && asked !== undefined && factor !== undefined ? [goalResult("safety_factor", factor, asked, factorText, placeOf(strength.solved, strength))] : []),
    ...(limitMm !== undefined ? [goalResult("movement", movementMm(movement.summary), limitMm, movementText, placeOf(movement))] : [])
  ];
  const sentenceOf = ({ quantity, found, asked: limit, place }: GoalResult) => (quantity === "safety_factor"
    ? `Safety factor ${found}${away}${inCase(place.caseName)}, asked ${limit}.`
    : `Moves ${found}${inCase(place.caseName)}, allowed ${limit}.`);
  const accepted = openPoints.filter((point) => point.acceptedReason);
  const notes = [
    ...accepted.map(({ id, acceptedReason }) => `You accepted ${POINT_NAMES[id]}: ${acceptedReason}`),
    ...openPoints.filter((point) => !point.blocks && !point.acceptedReason && asked !== undefined).map(({ id }) => `Stress at ${POINT_NAMES[id]} has no settled value, but with at least ${AMPLE_ROOM} times the asked safety factor it does not stand in the way.`),
    ...(basis.fallbackReason ? [basis.fallbackReason] : [])
  ];
  const highest = strength && asked !== undefined && factor !== undefined && Number.isFinite(factor)
    ? [`Highest stress ${stressText(strength)}${away}, ${stressText(strength, factor / asked)} allowed.`]
    : [];

  if (asked === undefined && limitMm === undefined) {
    const stress = strength ? `Highest stress ${stressText(strength)}${away}${inCase(strength.solved.name)}, safety factor ${factorText(factor)}. ` : "";
    return answer("figures", "Values", `${stress}Moves ${movementText(movementMm(movement.summary))}${inCase(movement.name)}.`, {
      reasons: ["Nothing is asked of the part, so nothing is judged.", ...notes], openPoints, next: [{ id: "report" }]
    });
  }

  const gaveWay = cases.find(({ summary }) => summary.nonlinear && summary.nonlinear.loadFraction < 1);
  if (gaveWay) {
    const { title, message } = assessStructuralResult(gaveWay.summary, basis.strength);
    return answer("no", "No", `${title}${inCase(gaveWay.name)}.`, {
      reasons: [message, ...notes], goals: goals.map((item) => ({ ...item, met: false })), openPoints, next: [{ id: "go_to", step: "loads" }, { id: "report" }]
    });
  }
  const undecided = (words: string, reasons: string[], next: AnswerAction[]) => answer("undecided", "Undecided", words, { reasons: [...reasons, ...notes], goals, openPoints, next });
  const blockedBy = ({ sentence: words, detail, step }: Obstacle) => undecided(words, [detail], [{ id: "go_to", step }]);
  // Without balance or a solution the figures mean nothing, not even a shortfall.
  const unsolved = obstacleOf(cases, ["equilibrium", "residual"]);
  if (unsolved) return blockedBy(unsolved);
  const missed = goals.filter(({ met }) => !met);
  // A shortfall whose place is not known may be one at a corner.
  const placeUnknown = strength?.solved.known === "peak";
  if (missed.some(({ quantity }) => quantity === "movement" || !placeUnknown)) {
    const missesStrength = missed.some(({ quantity }) => quantity === "safety_factor");
    return answer("no", "No", missed.map(sentenceOf).join(" "), {
      reasons: [...(missesStrength ? [...highest, ...(open.length ? [`That does not even count ${leftOut}.`] : [])] : []), ...notes],
      goals, openPoints, next: [{ id: "report" }]
    });
  }

  const sentence = goals.map(sentenceOf).join(" ");
  const movesTooFar = obstacleOf(cases, ["displacement_size"]);
  if (movesTooFar) return blockedBy(movesTooFar);
  if (missed.length) {
    return undecided(sentence, ["This result was saved by an earlier version, which did not say whether its highest stress is at a sharp corner, where it has no settled value."], [{ id: "run_again" }]);
  }
  if (strength && factor === undefined) return undecided("The material has no strength to measure the stress against.", [], [{ id: "go_to", step: "material" }]);

  const blocking = openPoints.filter(({ blocks }) => blocks);
  const isCoarse = !hasRoom(factor) && cases.some(({ regions }) => open.some(({ id }) => regions[id]?.meshTooCoarse));
  const restUnknown = asked !== undefined && !strength;
  if (blocking.length || isCoarse || restUnknown) {
    const unchecked = cases.find(({ check }) => check.gap);
    const canAccept = blocking.length === 1 && !accepted.length;
    const isEarlier = cases.some(({ known }) => known !== "regions");
    return undecided(restUnknown ? `The highest stress is at ${POINT_NAMES[open[0]!.id]}, where it has no settled value.` : sentence, [
      ...blocking.map(({ text, stress, safetyFactor }) => `${text} On this mesh it is ${stress}, a safety factor of ${safetyFactor}.`),
      ...(restUnknown && isEarlier ? ["This result was saved by an earlier version, which did not keep the highest stress of the rest of the part."] : []),
      ...(isCoarse || (restUnknown && !isEarlier) ? ["The elements there are larger than the wall is thick, so the stress beside it can be higher than it reads."] : []),
      ...(factor !== undefined && Number.isFinite(factor) && blocking.length ? [`It misses the goal only above ${formatResultNumber(factor / asked!)} times the highest stress of the rest.`] : [])
    ], [
      ...(restUnknown && isEarlier ? [{ id: "run_again" as const }] : isCoarse || restUnknown ? [{ id: "use_finer_mesh" as const }] : []),
      ...(blocking.some(({ id }) => id === "corner") ? [{ id: "use_part_with_fillets" as const }] : []),
      ...(canAccept ? [{ id: "accept" as const, point: blocking[0]!.id }] : []),
      ...(unchecked && !isEarlier ? [{ id: "check_finer_meshes" as const, caseId: unchecked.caseId }] : []),
      { id: "report" }
    ]);
  }

  const gap = firstGap(cases, (solved) => gapsOf(solved, { isFromFile: tier === "imported_file", judgedRegions: judgesStress ? judgedRegions : [] }));
  const lead = accepted.length ? "With 1 point you accepted. " : "";
  if (!gap) return answer("yes", "Yes", `${lead}${sentence}`, { reasons: [...highest, ...notes], goals, openPoints, next: [{ id: "report" }] });
  const risesAtHeldEdge = strength?.region === "held_edge" && !strength.solved.check.record;
  return answer("probably", "Probably", `${lead}${sentence}`, {
    reasons: [gap.text, ...(risesAtHeldEdge ? ["The highest stress is at the edge of a held face, where it rises with finer meshes."] : []), ...highest, ...notes],
    goals, openPoints, next: [...(gap.action ? [gap.action] : []), { id: "report" }]
  });
}

function solvedCases(
  { project, study, displayModel }: Omit<ConvergenceSetup, "caseId"> & { project: AnswerInput["project"] },
  { summary, variants }: Pick<ResultData, "summary" | "variants">,
  qualityOf: (summary: StructuralResultSummary, variant?: RunVariantRef) => QualityLine[]
): SolvedCase[] {
  // The envelope only repeats the extremes of the cases.
  const solved = variants.filter((variant) => variant.kind !== "envelope");
  const entries: Array<{ summary: typeof summary; variant?: RunVariantRef }> = solved.length ? solved.map((variant) => ({ summary: variant.summary, variant })) : [{ summary }];
  return entries.flatMap(({ summary: ofCase, variant }): SolvedCase[] => {
    if (!isStructuralResultSummary(ofCase)) return [];
    const caseId = solvedLoadCaseId(study, variant);
    const { regions, peakSite } = ofCase.solveRecord?.stress ?? {};
    return [{
      ...(entries.length > 1 && variant ? { name: variant.name, variantId: variant.id } : {}),
      ...(caseId !== undefined ? { caseId } : {}),
      summary: ofCase,
      regions: regions ?? { [peakSite === "inside_corner" ? "corner" : peakSite === "support_edge" ? "held_edge" : "rest"]: peakOf(ofCase) },
      known: regions ? "regions" : peakSite ? "site" : "peak",
      quality: qualityOf(ofCase, variant),
      check: caseId === undefined ? {} : meshCheckOf({ project, study, displayModel, caseId })
    }];
  });
}

/** The highest stress of a result whose regions are not known. */
function peakOf({ maxStress, safetyFactor, solveRecord }: StructuralResultSummary): Peak {
  return { stress: Math.abs(maxStress), ...(safetyFactor > 0 ? { safetyFactor } : {}), pointMm: solveRecord?.stress?.peakPointMm };
}

const MESH_RANK = 3;

function meshCheckOf(setup: ConvergenceSetup & { project: AnswerInput["project"] }): MeshCheck {
  const action: AnswerAction = { id: "check_finer_meshes", caseId: setup.caseId };
  const found = convergenceRecordForCase(setup);
  if (!found) return { gap: { rank: MESH_RANK, text: "Only one mesh has been solved, and one mesh cannot show its own error.", action } };
  if (!found.current) return { gap: { rank: MESH_RANK, text: "The check with finer meshes was made for another setup.", action } };
  if (found.record.importedFromFile) return { record: found.record, gap: { rank: MESH_RANK, text: CHECK_FROM_FILE_NOTE, action } };
  const advice = inconclusiveAdvice(found.record);
  if (advice) return { gap: { rank: MESH_RANK, text: advice.message, action: advice.remedy === "finer_mesh" ? { id: "use_finer_mesh" } : action } };
  return { record: found.record };
}

/** The places whose stress is left out: a sharp corner until it settles, and the edge of a held face where it is what stands against the goal. */
function openPointsOf(cases: readonly SolvedCase[], misses: (peak: Peak) => boolean): Array<{ id: OpenPointId; text: string }> {
  const loadCases = cases.filter(({ caseId }) => caseId !== undefined);
  const cornerSettles = loadCases.length > 0 && loadCases.every(({ check }) => check.record && !check.gap && analyzeRegionStress(check.record, ["corner"])?.verdict === "converged");
  const heldEdge = worstOf(cases, ["held_edge"]);
  const rise = Math.max(0, ...cases.map(({ check }) => (check.record ? riseAtHeldEdge(check.record, cornerSettles ? ["corner", "rest"] : ["rest"]) : 0)));
  const points: Array<{ id: OpenPointId; text: string }> = [];
  if (worstOf(cases, ["corner"]) && !cornerSettles) {
    points.push({ id: "corner", text: "Stress at a perfectly sharp inside corner grows without limit as the mesh is refined, so it has no value to judge." });
  }
  if (heldEdge && rise > 0) {
    points.push({ id: "held_edge", text: `Stress at the edge of the held face still rises with finer meshes, by ${formatPercent(rise)} in the last step.` });
  } else if (heldEdge && misses(heldEdge.peak)) {
    points.push({ id: "held_edge", text: "Stress at the edge of a rigidly held face rises with finer meshes, and here it misses the goal." });
  }
  return points;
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
    for (const region of regions) {
      const peak = solved.regions[region];
      if (peak && moreLoaded(worst?.peak, peak) === peak) worst = { solved, region, peak };
    }
  }
  return worst;
}

interface Obstacle {
  sentence: string;
  detail: string;
  step: StepId;
}

const OBSTACLES = {
  equilibrium: { sentence: "The forces are not in balance", step: "supports" },
  residual: { sentence: "The equations are not solved", step: "mesh" },
  displacement_size: { sentence: "The part moves too far for this analysis", step: "loads" }
} as const satisfies Partial<Record<QualityLine["id"], Omit<Obstacle, "detail">>>;

/** The first of these measurements that is too far off to answer anything. */
function obstacleOf(cases: readonly SolvedCase[], ids: ReadonlyArray<keyof typeof OBSTACLES>): Obstacle | undefined {
  for (const id of ids) {
    for (const { quality, name } of cases) {
      const line = quality.find((candidate) => candidate.id === id && candidate.status === "concern");
      if (line) return { sentence: `${OBSTACLES[id].sentence}${inCase(name)}.`, detail: line.detail, step: OBSTACLES[id].step };
    }
  }
  return undefined;
}

/** What is not shown yet of one case whose figures meet the goal. */
function gapsOf(solved: SolvedCase, { isFromFile, judgedRegions }: { isFromFile: boolean; judgedRegions: readonly StressRegion[] }): Gap[] {
  const { summary, known, quality, check, caseId } = solved;
  const toCheck = (id: QualityLine["id"], rank: number, step?: StepId): Gap[] => quality
    .filter((line) => line.id === id && line.status === "check")
    .map(({ detail }) => ({ rank, text: detail, ...(step ? { action: { id: "go_to", step } } : {}) }));
  const isBalanced = summary.nonlinear !== undefined || quality.some(({ id }) => id === "equilibrium");
  return [
    ...(isFromFile ? [{ rank: 0, text: "This result came with a project file. Run it again to confirm it.", action: { id: "run_again" as const } }] : []),
    ...(!isBalanced || (judgedRegions.length && known !== "regions")
      ? [{ rank: 1, text: "This result was saved by an earlier version, without everything the answer needs. Run it again.", action: { id: "run_again" as const } }]
      : []),
    ...toCheck("equilibrium", 2, "supports"),
    ...toCheck("residual", 2, "mesh"),
    ...toCheck("contact_settled", 2, "connections"),
    ...(check.gap ? [check.gap] : check.record ? meshGaps(summary, check.record, judgedRegions, worstOf([solved], judgedRegions)?.peak) : []),
    ...toCheck("displacement_size", MESH_RANK + 1),
    ...(caseId === undefined ? [{ rank: MESH_RANK + 2, text: "A check with finer meshes covers load cases, not a combination of them." }] : [])
  ];
}

/** Whether the last two meshes of the check agree, and this run with them. */
function meshGaps({ maxDisplacement, maxDisplacementUnits, maxStressUnits }: StructuralResultSummary, record: MeshConvergenceRecord, judgedRegions: readonly StressRegion[], peak: Peak | undefined): Gap[] {
  const gap = (text: string, action: AnswerAction): Gap[] => [{ rank: MESH_RANK, text, action }];
  const compare = (name: string, analysis: ConvergenceAnalysis, value: number): Gap[] => {
    if (analysis.verdict === "inconclusive") return gap(`${name} cannot be compared between the meshes of the check.`, { id: "use_finer_mesh" });
    if (!lastMeshesAgree(analysis)) return gap(`${name} still changes with the mesh, by ${formatPercent(analysis.lastChange!)} in the last step of the check.`, { id: "use_finer_mesh" });
    const distance = distanceFromFinest(analysis, value);
    return distance > CONVERGED_WITHIN[analysis.quantity] ? gap(`${name} of this run is ${formatPercent(distance)} from what the finest mesh of the check gives.`, { id: "use_finer_mesh" }) : [];
  };
  const stress = analyzeRegionStress(record, judgedRegions);
  return [
    ...compare("Movement", analyzeConvergence(record).displacement, lengthForUnits(maxDisplacement, maxDisplacementUnits, "SI").value),
    ...(!peak ? [] : stress
      ? compare("Stress", stress, stressForUnits(peak.stress, maxStressUnits, "SI").value)
      : gap("The check with finer meshes was made by an earlier version, which looked at the highest stress of the whole part only.", { id: "check_finer_meshes", caseId: record.caseId }))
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

function goalResult(quantity: GoalResult["quantity"], value: number, limit: number, textOf: (value: number) => string, place: AnswerPlace): GoalResult {
  const isFactor = quantity === "safety_factor";
  const met = isFactor ? value >= limit : value <= limit;
  const [found, asked] = [textOf(value), textOf(limit)];
  // Rounding must not make a shortfall read as met.
  return { quantity, value, limit, found: !met && found === asked ? `just ${isFactor ? "under" : "over"} ${asked}` : found, asked, met, place };
}

function placeOf({ variantId, name }: SolvedCase, found?: Found): AnswerPlace {
  return {
    ...(variantId ? { variantId, caseName: name } : {}),
    ...(found ? { region: found.region, ...(found.peak.pointMm ? { pointMm: found.peak.pointMm } : {}) } : {})
  };
}

function movementMm({ maxDisplacement, maxDisplacementUnits }: StructuralResultSummary): number {
  const { value, units } = lengthForUnits(maxDisplacement, maxDisplacementUnits, "SI");
  return units === "m" ? value * 1000 : value;
}

function factorText(factor: number | undefined): string {
  return factor === Number.POSITIVE_INFINITY ? "without limit" : formatResultNumber(factor);
}

function inCase(name: string | undefined): string {
  return name ? ` in ${name}` : "";
}
