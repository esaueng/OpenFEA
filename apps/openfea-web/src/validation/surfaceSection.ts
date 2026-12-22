type Point = readonly [number, number, number];

export interface SectionSurface {
  nodes: readonly Point[];
  triangles: readonly (readonly [number, number, number])[];
}

/**
 * Average of a nodal value along the line where the plane x = station cuts one
 * face of a surface mesh. Averaging along the section is what a beam or
 * plane-stress reference describes, and unlike a peak it does not depend on which
 * node happens to sit where. `length` is the length of line found, so a caller
 * can tell a full section from a few stray triangles.
 */
export function sectionAverage(
  surface: SectionSurface,
  value: (node: number) => number,
  station: number,
  onFace: (point: Point) => boolean
): { average: number; length: number } {
  let integral = 0;
  let length = 0;
  for (const triangle of surface.triangles) {
    if (!triangle.every((node) => onFace(surface.nodes[node]!))) continue;
    const cuts = cutsAt(surface, value, station, triangle);
    if (cuts.length !== 2) continue;
    const [from, to] = cuts as [Cut, Cut];
    const segment = Math.hypot(to.y - from.y, to.z - from.z);
    // Two triangles share an edge lying in the plane; each contributes half of it.
    const share = from.alongEdge && to.alongEdge ? 0.5 : 1;
    integral += share * segment * (from.value + to.value) / 2;
    length += share * segment;
  }
  return { average: integral / length, length };
}

type Cut = { y: number; z: number; value: number; alongEdge: boolean };

function cutsAt(surface: SectionSurface, value: (node: number) => number, station: number, triangle: readonly [number, number, number]): Cut[] {
  const onPlane = triangle.filter((node) => surface.nodes[node]![0] === station);
  if (onPlane.length === 2) return onPlane.map((node) => ({ y: surface.nodes[node]![1], z: surface.nodes[node]![2], value: value(node), alongEdge: true }));
  const cuts: Cut[] = onPlane.map((node) => ({ y: surface.nodes[node]![1], z: surface.nodes[node]![2], value: value(node), alongEdge: false }));
  for (let edge = 0; edge < 3; edge += 1) {
    const a = triangle[edge]!;
    const b = triangle[(edge + 1) % 3]!;
    const from = surface.nodes[a]!;
    const to = surface.nodes[b]!;
    if ((from[0] - station) * (to[0] - station) >= 0) continue;
    const t = (station - from[0]) / (to[0] - from[0]);
    const at = (start: number, end: number) => start + t * (end - start);
    cuts.push({ y: at(from[1], to[1]), z: at(from[2], to[2]), value: at(value(a), value(b)), alongEdge: false });
  }
  return cuts;
}
