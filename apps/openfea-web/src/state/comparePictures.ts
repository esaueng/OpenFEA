import { isStructuralResultSummary } from "@openfea/schema";
import type { ResultField } from "@openfea/schema";
import { nodeAt } from "../report/decidingView";
import { resolveResultColorScale, type ResolvedResultColorScale } from "../resultColorScale";
import { figureChange, figureForUnits } from "../runHistory";
import { rebaseSafetyFactorFields } from "../safetyFactorBasis";
import { resultFieldForUnits, type UnitSystem } from "../unitDisplay";
import type { ResultMark, ResultMode } from "../workspaceViewTypes";
import type { LeftOutWithin } from "./answer";
import { figureOfMode, onOneFooting, valueText, type ComparedSide } from "./compare";
import type { ResultData } from "./resultSession";

export interface ComparedPictures {
  /** For both, in the project's units. */
  scale: ResolvedResultColorScale;
  /** The larger of the two movements, so that one exaggeration fits both. */
  displacementPeak: number;
  left: ComparedPicture | null;
  right: ComparedPicture | null;
}

/** Everything the viewer draws of one side, in the project's units. */
export interface ComparedPicture {
  data: ResultData;
  fields: ResultField[];
  /** The highest judged value, the lowest for a safety factor. A mode shape has a frequency or a factor, and no place of it. */
  mark?: ResultMark;
  notJudgedWithin?: LeftOutWithin;
  /** The moment it shows of a run over time, which is the one of the highest stress. */
  timeSeconds?: number;
}

/** The pictures of two sides, as `readRun` gives them, on one scale. A side whose picture is no longer kept is null. */
export function comparePictures(mode: ResultMode, left: ComparedSide & { data: ResultData | null }, right: ComparedSide & { data: ResultData | null }, unitSystem: UnitSystem): ComparedPictures {
  const sides = onOneFooting(left, right).map((side) => drawnSide(mode, side, unitSystem));
  const drawn = sides.flatMap((side) => (side ? [side] : []));
  // The highest stress of an element is above its average at the nodes, so where a place is left out the scale goes up to that one:
  // everything beyond it is not judged.
  const leavesOut = mode === "stress" && drawn.some(({ picture }) => picture.notJudgedWithin);
  const highest = Math.max(...drawn.map(({ picture, field, judged }) => (leavesOut && judged !== undefined ? (picture.notJudgedWithin ? judged : Math.max(judged, field?.max ?? 0)) : field?.max ?? 0)));
  const isCut = leavesOut && drawn.some(({ field }) => field && field.max > highest);
  const lowest = Math.min(...drawn.map(({ field }) => field?.min ?? 0));
  return {
    scale: resolveResultColorScale({
      type: mode,
      ...(mode === "stress" ? { component: "von_mises" } : {}),
      automaticRange: drawn.length && highest > lowest ? { min: lowest, max: highest } : { min: 0, max: 1 },
      // What is left out can go beyond the scale, and is marked there.
      ...(isCut ? { limit: highest } : {})
    }),
    displacementPeak: Math.max(0, ...drawn.flatMap(({ picture }) => picture.fields.filter(({ type }) => type === "displacement" || type === "mode_shape").map(({ max }) => max))),
    left: sides[0]?.picture ?? null,
    right: sides[1]?.picture ?? null
  };
}

function drawnSide(mode: ResultMode, { run, caseId, data }: ComparedSide & { data: ResultData | null }, unitSystem: UnitSystem): { picture: ComparedPicture; field?: ResultField; judged?: number } | null {
  if (!data?.surfaceMesh) return null;
  const solved = run.cases.find(({ id }) => id === caseId) ?? run.cases[0]!;
  const basis = run.judging?.basis;
  const fields = (basis ? rebaseSafetyFactorFields(data.fields, basis.factor, basis.strengthPascals) : data.fields).map((field) => resultFieldForUnits(field, unitSystem));
  const field = fields.find(({ type }) => type === mode);
  const judgesStress = mode === "stress" || mode === "safety_factor";
  const leftOut = judgesStress ? (run.answer?.openPoints ?? []).flatMap(({ id, leftOutWithin }) => (leftOutWithin ? [[id, leftOutWithin.mm]] : [])) : [];
  const figure = figureOfMode(solved, mode);
  const judged = figure && figureForUnits(figure, unitSystem);
  const { pointMm, summary } = solved;
  const { surfaceMesh } = data;
  const peaks = summary && isStructuralResultSummary(summary) ? summary.peakLocations : undefined;
  const location = judgesStress && run.answer
    ? pointMm && nodeAt(pointMm, surfaceMesh)
    : (mode === "stress" || mode === "displacement" ? peaks?.[mode] : undefined) ?? (field && { surfaceMeshId: surfaceMesh.id, surfaceNodeIndex: extremeNode(field) });
  // The part can have moved further at another moment than the one that is drawn.
  const isDrawn = field?.timeSeconds === undefined || mode !== "displacement" || (judged && figureChange(judged.value, field.max, undefined) === "same");
  return {
    picture: {
      data,
      fields,
      ...(field?.timeSeconds === undefined ? {} : { timeSeconds: field.timeSeconds }),
      ...(judged && location && isDrawn && mode !== "mode_shape" ? { mark: { resultMode: mode, label: `${mode === "safety_factor" ? "Lowest" : "Highest"} ${valueText(judged)}`, location } } : {}),
      ...(leftOut.length ? { notJudgedWithin: Object.fromEntries(leftOut) } : {})
    },
    ...(field ? { field } : {}),
    ...(judged ? { judged: judged.value } : {})
  };
}

function extremeNode({ type, values }: ResultField): number {
  const sign = type === "safety_factor" ? -1 : 1;
  return values.reduce((best, value, index) => (sign * value > sign * values[best]! ? index : best), 0);
}
