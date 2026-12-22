import * as THREE from "three";
import { describe, expect, test, vi } from "vitest";
import { reciprocalSafetyFactor } from "../../../resultSelection";
import { ResultSurfaceGeometry } from "./resultSurfaceGeometry";

type Vector = [number, number, number];

/** A curved patch with a non-uniform displacement large enough to turn its normals. */
function curvedPatch(size = 7) {
  const nodes: Vector[] = [];
  const vectors: Vector[] = [];
  for (let i = 0; i < size; i += 1) {
    for (let j = 0; j < size; j += 1) {
      const x = i / (size - 1), y = j / (size - 1);
      nodes.push([x, y, 0.2 * Math.sin(2 * x)]);
      vectors.push([0.3 * y * y, -0.2 * x, 0.8 * x * x * y]);
    }
  }
  const triangles: Vector[] = [];
  for (let i = 0; i < size - 1; i += 1) {
    for (let j = 0; j < size - 1; j += 1) {
      const a = i * size + j;
      triangles.push([a, a + size, a + size + 1], [a, a + size + 1, a + 1]);
    }
  }
  return { nodes, vectors, triangles };
}

/** The deformed normal as the vertex shader forms it from the attributes. */
function shaderNormal(geometry: ResultSurfaceGeometry, vertex: number, scale: number): THREE.Vector3 {
  const read = (name: string) => new THREE.Vector3().fromBufferAttribute(geometry.surface.getAttribute(name), vertex);
  return read("normal").addScaledVector(read("resultNormalLinear"), scale).addScaledVector(read("resultNormalQuadratic"), scale * scale).normalize();
}

describe("deformed surface normals", () => {
  test.each([0, 0.4, 1, 2.5])("match normals recomputed from the deformed shape at scale %s", (scale) => {
    const { nodes, vectors, triangles } = curvedPatch();
    const geometry = new ResultSurfaceGeometry({ nodes, triangles });
    geometry.setDisplacement(vectors);

    const recomputed = new THREE.BufferGeometry();
    const positions = new Float32Array(geometry.topology.vertexNode.length * 3);
    geometry.deformedPositions(scale, positions);
    recomputed.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    recomputed.setIndex(new THREE.BufferAttribute(geometry.topology.indices, 1));
    recomputed.computeVertexNormals();
    for (let vertex = 0; vertex < geometry.topology.vertexNode.length; vertex += 1) {
      const expected = new THREE.Vector3().fromBufferAttribute(recomputed.getAttribute("normal"), vertex);
      expect(shaderNormal(geometry, vertex, scale).distanceTo(expected)).toBeLessThan(1e-5);
    }
    if (scale === 2.5) {
      // The displacement really turns the surface, so stale normals would have failed above.
      expect(shaderNormal(geometry, 48, scale).angleTo(shaderNormal(geometry, 48, 0))).toBeGreaterThan(0.5);
    }
  });

  test("return to the undeformed ones when the displacement is cleared", () => {
    const { nodes, vectors, triangles } = curvedPatch(3);
    const geometry = new ResultSurfaceGeometry({ nodes, triangles });
    geometry.setDisplacement(vectors);
    geometry.setDisplacement(null);

    expect(geometry.surface.getAttribute("resultNormalLinear").array.every((value) => value === 0)).toBe(true);
    expect(geometry.surface.getAttribute("resultDisplacement").array.every((value) => value === 0)).toBe(true);
  });
});

describe("result surface buffers", () => {
  test("edges read the same position and displacement buffers as the surface, so they move with it", () => {
    const { nodes, vectors, triangles } = curvedPatch(3);
    const geometry = new ResultSurfaceGeometry({ nodes, triangles });
    geometry.setDisplacement(vectors);

    for (const edges of [geometry.featureEdges, geometry.elementEdges]) {
      expect(edges.getAttribute("position")).toBe(geometry.surface.getAttribute("position"));
      expect(edges.getAttribute("resultDisplacement")).toBe(geometry.surface.getAttribute("resultDisplacement"));
    }
  });

  test("releases every geometry it created", () => {
    const { nodes, triangles } = curvedPatch(3);
    const geometry = new ResultSurfaceGeometry({ nodes, triangles });
    const released = vi.fn();
    for (const part of [geometry.surface, geometry.featureEdges, geometry.elementEdges]) part.addEventListener("dispose", released);
    geometry.dispose();

    expect(released).toHaveBeenCalledTimes(3);
  });

  test("replaces non-finite values so one bad node cannot scramble the mesh", () => {
    const geometry = new ResultSurfaceGeometry({ nodes: [[0, 0, 0], [1, Number.NaN, 0], [0, 1, 0]], triangles: [[0, 1, 2]] });
    geometry.setScalar([Number.NaN, 2, Number.POSITIVE_INFINITY]);
    geometry.setDisplacement([[Number.NaN, 0, 1], [0, 0, 0], [0, 0, 0]]);

    for (const name of ["position", "normal", "resultScalar", "resultDisplacement", "resultNormalLinear", "resultNormalQuadratic"]) {
      expect(geometry.surface.getAttribute(name).array.every(Number.isFinite), name).toBe(true);
    }
    expect(geometry.surface.boundingSphere!.radius).toBeGreaterThan(0);
  });

  test("stores a safety factor as its reciprocal, finite where nothing is stressed", () => {
    expect(reciprocalSafetyFactor(4)).toBe(0.25);
    expect(reciprocalSafetyFactor(Number.POSITIVE_INFINITY)).toBe(0);
    // Unknown and zero factors read as the unsafe end, never the safe one.
    expect(reciprocalSafetyFactor(Number.NaN)).toBeGreaterThan(1e5);
    expect(reciprocalSafetyFactor(0)).toBeGreaterThan(1e5);
  });

  test("rejects a mesh whose triangles point outside it", () => {
    expect(() => new ResultSurfaceGeometry({ nodes: [], triangles: [] })).toThrow(/no nodes/);
    expect(() => new ResultSurfaceGeometry({ nodes: [[0, 0, 0]], triangles: [] })).toThrow(/no triangles/);
    expect(() => new ResultSurfaceGeometry({ nodes: [[0, 0, 0]], triangles: [[0, 0, 1]] })).toThrow(/missing surface node/);
  });
});
