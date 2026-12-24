import { isModeShapeResultSummary, isStructuralResultSummary } from "@openfea/schema";
import type { ResultPeakLocation, ResultSummary, RunVariantResult, StructuralResultSummary } from "@openfea/schema";
import { nearestSurfacePoint } from "../meshConvergence";
import type { SolverSurfaceMesh } from "../projectFile";
import type { Deciding } from "../state/answer";
import { decidingPart, isAnalysisAnswer, type StudyAnswer } from "../state/answerRule";
import { GOALS } from "../state/goals";
import { dataOfVariant, type ResultData } from "../state/resultSession";
import type { ResultMark } from "../workspaceViewTypes";

/** The run with the load case that decides the answer, or as it is where that one is shown already, cannot be read or none decides. */
export async function decidingData(data: ResultData, answer: StudyAnswer | null, readVariant: (id: string) => Promise<RunVariantResult>): Promise<ResultData> {
  const id = (answer && isAnalysisAnswer(answer) ? decidingPart(answer) : answer?.decides)?.place.variantId;
  if (!id || id === data.activeVariantId) return data;
  const variant = data.variants.find((candidate) => candidate.id === id) ?? await readVariant(id).catch(() => undefined);
  return variant ? dataOfVariant(data, variant) : data;
}

/** What the answer rests on; undefined where that is no value of one place. */
export function decidingOf(answer: StudyAnswer | null): Deciding | undefined {
  if (!answer || !isAnalysisAnswer(answer)) return answer?.decides;
  const part = decidingPart(answer);
  if (part?.key !== "safetyFactor" && part?.key !== "maxDisplacementMm") return undefined;
  const isMovement = part.key === "maxDisplacementMm";
  return { quantity: isMovement ? "movement" : "safety_factor", place: part.place, ...(part.value === undefined ? {} : { value: isMovement ? part.found : `${GOALS.safetyFactor.label} ${part.found}` }) };
}

/** The mode index of the shape the answer rests on. */
export function decidingMode(summary: ResultSummary, answer: StudyAnswer | null): number | undefined {
  const shape = answer && isAnalysisAnswer(answer) ? decidingPart(answer)?.shape : undefined;
  return shape && isModeShapeResultSummary(summary) ? summary.modes[shape - 1]?.modeIndex : undefined;
}

/** The place the answer hangs on, and the one of the judged stress where that is another. None where the run cannot tell its value. */
export function decidingMarks({ summary, surfaceMesh }: ResultData, answer: StudyAnswer | null): ResultMark[] {
  const decides = decidingOf(answer);
  if (!answer || !decides || !surfaceMesh || !isStructuralResultSummary(summary)) return [];
  const { kind } = answer;
  const judgedStress = isAnalysisAnswer(answer) ? undefined : answer.judgedStress;
  const isJudgedPlace = decides.quantity === "safety_factor" && decides.place.region === judgedStress?.place.region;
  const isSameCase = decides.place.variantId === judgedStress?.place.variantId;
  return [
    { ...decides, word: kind === "figures" ? "" : kind === "undecided" ? "Open: " : "Decides: " },
    ...(judgedStress && isSameCase && !isJudgedPlace ? [{ ...judgedStress, word: kind === "figures" ? "" : "Judged: " }] : [])
  ].flatMap(({ quantity, value, place, word }): ResultMark[] => {
    const resultMode = quantity === "movement" ? "displacement" : "stress";
    const location = (isPeak(quantity, place, summary) ? summary.peakLocations?.[resultMode] : undefined) ?? (place.pointMm && nodeAt(place.pointMm, surfaceMesh));
    return value && location ? [{ resultMode, label: `${word}${value}`, location }] : [];
  });
}

/** Whether the value is the highest of the load case, which has its own place: that of the element, not of its region. */
function isPeak(quantity: Deciding["quantity"], { region, pointMm }: Deciding["place"], { maxStress, solveRecord }: StructuralResultSummary): boolean {
  if (quantity === "movement") return true;
  const own = region && solveRecord?.stress?.regions?.[region];
  if (!own) return true;
  // Judged from another distance, the highest stress of the rest is somewhere else.
  return own.stress >= Math.abs(maxStress) * (1 - 1e-9) && own.pointMm.every((value, axis) => value === pointMm?.[axis]);
}

/** The node of the solved surface that is closest to a point of the solver's frame. */
export function nodeAt(pointMm: [number, number, number], surfaceMesh: SolverSurfaceMesh): ResultPeakLocation | undefined {
  const nearest = nearestSurfacePoint(pointMm, surfaceMesh, surfaceMesh.coordinateSpace === "solver" ? 1000 : 1);
  if (!nearest) return undefined;
  const { surfaceMeshId, triangle, barycentric } = nearest;
  return { surfaceMeshId, surfaceNodeIndex: triangle[barycentric.indexOf(Math.max(...barycentric))]! };
}
