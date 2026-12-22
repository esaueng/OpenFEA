type Vec3 = [number, number, number];

/** Corner points of a surface facet. */
export type Triangle = { a: Vec3; b: Vec3; c: Vec3 };

export type Bounds = { min: Vec3; max: Vec3 };
export type FacetIndex = Bounds & ({ indices: number[] } | { children: [FacetIndex, FacetIndex] });

/** Balanced bounds tree: every facet is enclosed even when its centroid is far away. */
export function facetIndex(triangles: Triangle[]): FacetIndex | undefined {
  const bounds = triangles.map(({ a, b, c }): Bounds => ({
    min: [Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]), Math.min(a[2], b[2], c[2])],
    max: [Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1]), Math.max(a[2], b[2], c[2])]
  }));
  function build(indices: number[]): FacetIndex {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const index of indices) for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], bounds[index].min[axis]);
      max[axis] = Math.max(max[axis], bounds[index].max[axis]);
    }
    if (indices.length <= 8) return { min, max, indices };
    let splitAxis = 0;
    for (let axis = 1; axis < 3; axis += 1) if (max[axis] - min[axis] > max[splitAxis] - min[splitAxis]) splitAxis = axis;
    const center = (index: number): number => bounds[index].min[splitAxis] / 2 + bounds[index].max[splitAxis] / 2;
    indices.sort((left, right) => center(left) - center(right) || left - right);
    const middle = Math.floor(indices.length / 2);
    return { min, max, children: [build(indices.slice(0, middle)), build(indices.slice(middle))] };
  }
  return triangles.length ? build(triangles.map((_, index) => index)) : undefined;
}

/** Every triangle whose bounds come within `reach` of the box. */
export function trianglesNear(spatial: FacetIndex | undefined, box: Bounds, reach: number): number[] {
  const near: number[] = [];
  const visit = (node: FacetIndex): void => {
    for (let axis = 0; axis < 3; axis += 1) {
      if (node.min[axis] > box.max[axis] + reach || node.max[axis] < box.min[axis] - reach) return;
    }
    if ("indices" in node) near.push(...node.indices);
    else node.children.forEach(visit);
  };
  if (spatial) visit(spatial);
  return near;
}
