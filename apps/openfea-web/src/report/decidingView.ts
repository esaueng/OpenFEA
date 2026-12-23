import { isStructuralResultSummary } from "@openfea/schema";
import type { ResultPeakLocation } from "@openfea/schema";
import { nearestSurfacePoint } from "../meshConvergence";
import type { SolverSurfaceMesh } from "../projectFile";
import type { Answer } from "../state/answer";
import { dataOfVariant, type ResultData } from "../state/resultSession";
import type { ResultMark } from "../workspaceViewTypes";

/** The run with the load case that decides the answer, or as it is where that one is shown already or none decides. */
export function decidingData(data: ResultData, answer: Answer | null): ResultData {
  const id = answer?.decides?.place.variantId;
  const variant = id === data.activeVariantId ? undefined : data.variants.find((candidate) => candidate.id === id);
  return variant ? dataOfVariant(data, variant) : data;
}

/** The place the answer hangs on. None where the run cannot tell its value. */
export function decidingMark({ summary, surfaceMesh }: ResultData, answer: Answer | null): ResultMark | null {
  if (!answer?.decides?.value || !surfaceMesh || !isStructuralResultSummary(summary)) return null;
  const { quantity, value, place: { pointMm } } = answer.decides;
  const resultMode = quantity === "movement" ? "displacement" : "stress";
  const isPeak = !pointMm || String(pointMm) === String(summary.solveRecord?.stress?.peakPointMm);
  const location = isPeak ? summary.peakLocations?.[resultMode] : nodeAt(pointMm, surfaceMesh);
  return location ? { resultMode, label: `${answer.goals.length ? "Decides: " : ""}${value}`, location } : null;
}

function nodeAt(pointMm: [number, number, number], surfaceMesh: SolverSurfaceMesh): ResultPeakLocation | undefined {
  const nearest = nearestSurfacePoint(pointMm, surfaceMesh, surfaceMesh.coordinateSpace === "solver" ? 1000 : 1);
  if (!nearest) return undefined;
  const { surfaceMeshId, triangle, barycentric } = nearest;
  return { surfaceMeshId, surfaceNodeIndex: triangle[barycentric.indexOf(Math.max(...barycentric))]! };
}
