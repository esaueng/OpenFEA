import { describe, expect, test } from "vitest";
import { buildSurfaceTopology, quadraticFacetOfTriangles } from "./surfaceTopology";

type Point = [number, number, number];
type Triangle = [number, number, number];

/** Edges as sorted node pairs, so render-vertex duplication does not matter. */
function nodeEdges(pairs: Uint32Array, vertexNode: Uint32Array): string[] {
  const edges: string[] = [];
  for (let index = 0; index < pairs.length; index += 2) {
    edges.push([vertexNode[pairs[index]!]!, vertexNode[pairs[index + 1]!]!].sort((a, b) => a - b).join("-"));
  }
  return edges.sort();
}

const unitSquare: { nodes: Point[]; triangles: Triangle[] } = {
  nodes: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
  triangles: [[0, 1, 2], [0, 2, 3]]
};

/** One six-node facet as the solver emits it: corners 0-2, mid-sides 3 (01), 4 (12), 5 (20). */
const sixNodeFacet: { nodes: Point[]; triangles: Triangle[] } = {
  nodes: [[0, 0, 0], [2, 0, 0], [0, 2, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
  triangles: [[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]]
};

describe("element edges", () => {
  test("include the edge between two coplanar elements", () => {
    const topology = buildSurfaceTopology(unitSquare);

    // The old overlay dropped 0-2, which left a flat face without any mesh lines.
    expect(nodeEdges(topology.elementEdges, topology.vertexNode)).toEqual(["0-1", "0-2", "0-3", "1-2", "2-3"]);
    expect(nodeEdges(topology.featureEdges, topology.vertexNode)).toEqual(["0-1", "0-3", "1-2", "2-3"]);
  });

  test("draw a quadratic facet as its sides, each in two halves, without the inner triangle", () => {
    expect(quadraticFacetOfTriangles(sixNodeFacet.triangles)).toEqual(new Uint32Array([0, 0, 0, 0]));

    const topology = buildSurfaceTopology(sixNodeFacet);
    expect(nodeEdges(topology.elementEdges, topology.vertexNode)).toEqual(["0-3", "0-5", "1-3", "1-4", "2-4", "2-5"]);
  });

  test("keep every edge when groups of four triangles are not quadratic facets", () => {
    const strip = {
      nodes: Array.from({ length: 6 }, (_value, index): Point => [Math.floor(index / 2), index % 2, 0]),
      triangles: [[0, 2, 1], [1, 2, 3], [2, 4, 3], [3, 4, 5]] as Triangle[]
    };

    expect(quadraticFacetOfTriangles(strip.triangles)).toBeNull();
    const topology = buildSurfaceTopology(strip);
    expect(nodeEdges(topology.elementEdges, topology.vertexNode)).toContain("2-3");
  });
});

describe("creases", () => {
  const fold = (degrees: number) => {
    const angle = (degrees * Math.PI) / 180;
    return {
      nodes: [[0, 0, 0], [0, 1, 0], [-1, 0, 0], [Math.cos(angle), 0, Math.sin(angle)]] as Point[],
      triangles: [[0, 1, 2], [1, 0, 3]] as Triangle[]
    };
  };

  test("give each side of a sharp edge its own vertices and draw the edge", () => {
    const topology = buildSurfaceTopology(fold(90));

    expect(topology.vertexNode).toHaveLength(6);
    expect(nodeEdges(topology.featureEdges, topology.vertexNode)).toContain("0-1");
    expect(Array.from(topology.indices, (vertex) => topology.vertexNode[vertex])).toEqual([0, 1, 2, 1, 0, 3]);
  });

  test("read a 12-sided hole as a curve", () => {
    const topology = buildSurfaceTopology(fold(30));

    expect(topology.vertexNode).toHaveLength(4);
    expect(nodeEdges(topology.featureEdges, topology.vertexNode)).not.toContain("0-1");
  });
});
