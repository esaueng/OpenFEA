import type { NormalizedOpenFEAModel } from "@openfea/core";
import type { NodeLayout } from "@openfea/kernel";
import { TET10_EDGE_VERTICES, TET10_NODE_COUNT } from "./element-tet10";

/** What multigrid needs to know of the mesh behind a matrix whose rows are the `free` unknowns. */
export function nodeLayout(model: Pick<NormalizedOpenFEAModel, "nodes" | "elementBlocks">, free: Int32Array, fields: 1 | 3): NodeLayout {
  const { coordinates } = model.nodes;
  const quadratic = model.elementBlocks.filter(({ type }) => type === "Tet10");
  if (quadratic.length === 0) return { fields, unknowns: free, coordinates };
  const ends = new Int32Array((coordinates.length / 3) * 2).fill(-1);
  for (const { connectivity } of quadratic) {
    for (let element = 0; element < connectivity.length; element += TET10_NODE_COUNT) {
      TET10_EDGE_VERTICES.forEach(([from, to], edge) => {
        const middle = connectivity[element + 4 + edge];
        ends[2 * middle] = connectivity[element + from];
        ends[2 * middle + 1] = connectivity[element + to];
      });
    }
  }
  // A node that is a corner of any element keeps its own value on the corner level.
  for (const { type, connectivity } of model.elementBlocks) {
    const stride = type === "Tet10" ? TET10_NODE_COUNT : 4;
    for (let element = 0; element < connectivity.length; element += stride) {
      for (let corner = 0; corner < 4; corner += 1) ends.fill(-1, 2 * connectivity[element + corner], 2 * connectivity[element + corner] + 2);
    }
  }
  return { fields, unknowns: free, coordinates, ends };
}
