import type { MeshConvergenceRecord, StressCurve, StructuralResultSummary } from "@openfea/schema";
import { runAsFinerMesh } from "../../meshConvergence";
import type { OpenPointId } from "../../state/answer";

/** The stress around one place, as one mesh has it. */
export interface StressLine {
  nodes: number;
  curve: StressCurve;
  /** The highest stress of the place itself. The curve starts at that of the whole part where it is higher. */
  own: number;
  units: string;
  /** The mesh of the result on the part. */
  isShown: boolean;
}

/** One line for each mesh of a check of the study as it is and for the run, the finest last. A mesh of an earlier version kept no line. */
export function stressLines(place: OpenPointId, record: MeshConvergenceRecord | undefined, run: StructuralResultSummary | undefined): StressLine[] {
  const shownNodes = run?.solveRecord?.mesh.nodes;
  const lines = (record?.rungs ?? []).flatMap(({ actualNodeCount: nodes, regions, stressUnits: units }): StressLine[] => {
    const { curve, stress: own } = regions?.[place] ?? {};
    return curve && own !== undefined && nodes && units ? [{ nodes, curve, own, units, isShown: nodes === shownNodes }] : [];
  });
  const { curve, stress: own } = run?.solveRecord?.stress?.regions?.[place] ?? {};
  if (run && curve && own !== undefined && shownNodes && !lines.some(({ isShown }) => isShown)) lines.push({ nodes: shownNodes, curve, own, units: run.maxStressUnits, isShown: true });
  return lines.sort((left, right) => left.nodes - right.nodes);
}

/** The meshes a trend is read from. A run finer than all of them goes on where the check ended. */
export function comparedMeshes(record: MeshConvergenceRecord, run: StructuralResultSummary | undefined): Pick<MeshConvergenceRecord, "rungs"> {
  const finer = run && runAsFinerMesh(record, run);
  return finer ? { rungs: [...record.rungs.slice(1), finer] } : record;
}

/** Round numbers from zero up to `end`, about `count` of them. */
export function ticksUpTo(end: number, count: number): number[] {
  const rough = end / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((digit) => digit * power).find((candidate) => candidate >= rough * (1 - 1e-9))!;
  return Array.from({ length: Math.floor(end / step + 1e-9) + 1 }, (_, index) => Number((index * step).toPrecision(6)));
}

/** Moves labels down until none stands closer than `gap` to the one above, and back up where the last would leave the plot. */
export function spreadLabels(wanted: readonly number[], gap: number, bottom: number): number[] {
  const order = wanted.map((y, index) => ({ y, index })).sort((left, right) => left.y - right.y);
  order.forEach((label, place) => { if (place) label.y = Math.max(label.y, order[place - 1]!.y + gap); });
  for (let place = order.length - 1, limit = bottom; place >= 0; place -= 1, limit = order[place + 1]!.y - gap) order[place]!.y = Math.min(order[place]!.y, limit);
  const placed = new Array<number>(wanted.length);
  for (const { y, index } of order) placed[index] = y;
  return placed;
}
