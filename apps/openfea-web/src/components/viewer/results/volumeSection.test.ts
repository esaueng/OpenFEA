import { describe, expect, test } from "vitest";
import * as THREE from "three";
import { elevateTet4MeshToTet10 } from "@openfea/core";
import { SAFETY_FACTOR_FIXED_RANGE } from "../../../resultColorScale";
import { contourableVolumeField, sectionPlaneInMeshSpace } from "./VolumeSectionCap";
import { sliceVolumeField, type ResultVolumeField, type SectionPlaneEquation, type VolumeSection } from "./volumeSection";

const linear = (x: number, y: number, z: number) => 3 + 2 * x - 5 * y + 7 * z;

/** A unit cube as n³ cells of six conforming tetrahedra each. */
function cubeMesh(n: number) {
  const id = (i: number, j: number, k: number) => (i * (n + 1) + j) * (n + 1) + k;
  const coordinates: number[] = [];
  for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n; j += 1) for (let k = 0; k <= n; k += 1) coordinates.push(i / n, j / n, k / n);
  const elements: number[][] = [];
  for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) for (let k = 0; k < n; k += 1) {
    const c = [id(i, j, k), id(i + 1, j, k), id(i + 1, j + 1, k), id(i, j + 1, k), id(i, j, k + 1), id(i + 1, j, k + 1), id(i + 1, j + 1, k + 1), id(i, j + 1, k + 1)];
    for (const [a, b, d] of [[1, 2, 6], [2, 3, 6], [3, 7, 6], [7, 4, 6], [4, 5, 6], [5, 1, 6]] as const) elements.push([c[0]!, c[a]!, c[b]!, c[d]!]);
  }
  return { coordinates, elements };
}

function volumeField(order: 4 | 10, n: number, scalar: (x: number, y: number, z: number) => number = linear): ResultVolumeField {
  const base = cubeMesh(n);
  const { coordinates, elements } = order === 10 ? elevateTet4MeshToTet10(base) : base;
  return {
    nodePositions: Float64Array.from(coordinates),
    connectivity: Uint32Array.from(elements.flat()),
    nodesPerElement: order,
    scalar: Float64Array.from({ length: coordinates.length / 3 }, (_value, node) => scalar(coordinates[node * 3]!, coordinates[node * 3 + 1]!, coordinates[node * 3 + 2]!))
  };
}

function sectionArea({ positions }: VolumeSection): number {
  let area = 0;
  for (let index = 0; index < positions.length; index += 9) {
    const [a, b, c] = [0, 3, 6].map((offset) => new THREE.Vector3().fromArray(positions, index + offset)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
    area += new THREE.Triangle(a, b, c).getArea();
  }
  return area;
}

const s = Math.SQRT1_2;
const third = 1 / Math.sqrt(3);
const PLANES: Array<[string, SectionPlaneEquation, number]> = [
  ["between nodes", { normal: [1, 0, 0], constant: -0.37 }, 1],
  ["through a layer of nodes", { normal: [0, 0, -1], constant: 0.5 }, 1],
  ["diagonal through edges", { normal: [s, s, 0], constant: -s }, Math.SQRT2],
  // x + y + z = 1.5 cuts the unit cube in a regular hexagon of side sqrt(1/2).
  ["oblique", { normal: [third, third, third], constant: -1.5 * third }, (3 * Math.sqrt(3)) / 4]
];

describe("slicing a volume field", () => {
  describe.each([4, 10] as const)("%s-node tetrahedra", (order) => {
    test.each(PLANES)("%s: covers the cut face once and interpolates a linear field exactly", (_name, plane, area) => {
      const section = sliceVolumeField(volumeField(order, 2), plane);

      expect(sectionArea(section)).toBeCloseTo(area, 5);
      expect(section.scalars).toHaveLength(section.positions.length / 3);
      section.scalars.forEach((value, vertex) => {
        const [x, y, z] = section.positions.subarray(vertex * 3, vertex * 3 + 3) as unknown as [number, number, number];
        expect(plane.normal[0] * x + plane.normal[1] * y + plane.normal[2] * z + plane.constant).toBeCloseTo(0, 6);
        expect(value).toBeCloseTo(linear(x, y, z), 4);
      });
    });
  });

  test.each(PLANES)("%s: every triangle faces the removed half, so none is lit as if seen from behind", (_name, plane) => {
    for (const order of [4, 10] as const) {
      const { positions } = sliceVolumeField(volumeField(order, 2), plane);
      for (let index = 0; index < positions.length; index += 9) {
        const [a, b, c] = [0, 3, 6].map((offset) => new THREE.Vector3().fromArray(positions, index + offset)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
        const triangle = new THREE.Triangle(a, b, c);
        if (triangle.getArea() > 1e-9) expect(triangle.getNormal(new THREE.Vector3()).dot(new THREE.Vector3(...plane.normal))).toBeCloseTo(-1, 6);
      }
    }
  });

  test("follows the curvature a quadratic element carries", () => {
    const parabola = (x: number) => x * x;
    // One cell, cut half way: every ten-node element crosses the plane through mid-edge nodes
    // or its own centre, where the interpolation is exact.
    const corners = sliceVolumeField(volumeField(4, 1, parabola), { normal: [1, 0, 0], constant: -0.5 });
    const quadratic = sliceVolumeField(volumeField(10, 1, parabola), { normal: [1, 0, 0], constant: -0.5 });

    expect(Math.max(...corners.scalars)).toBeCloseTo(0.5, 6);
    quadratic.scalars.forEach((value) => expect(value).toBeCloseTo(0.25, 6));
  });

  test("cuts the deformed shape", () => {
    const field = volumeField(4, 2);
    // Stretched to twice its length along x, a cut at x = 1.5 passes the material at x = 0.75.
    const displacement = Float64Array.from(field.nodePositions as Float64Array, (value, index) => (index % 3 === 0 ? value * 1000 : 0));
    const section = sliceVolumeField({ ...field, displacement }, { normal: [1, 0, 0], constant: -1.5 }, 0.001);

    expect(sectionArea(section)).toBeCloseTo(1, 5);
    section.scalars.forEach((value, vertex) => {
      expect(value).toBeCloseTo(linear(0.75, section.positions[vertex * 3 + 1]!, section.positions[vertex * 3 + 2]!), 4);
    });
  });

  test("gives nothing when the plane misses the part or only touches its face", () => {
    const field = volumeField(4, 1);
    expect(sliceVolumeField(field, { normal: [1, 0, 0], constant: -2 }).positions).toHaveLength(0);
    expect(sliceVolumeField(field, { normal: [1, 0, 0], constant: 0 }).positions).toHaveLength(0);
  });

  test("rejects arrays that do not describe one mesh", () => {
    const field = volumeField(4, 1);
    const plane: SectionPlaneEquation = { normal: [1, 0, 0], constant: -0.5 };
    expect(() => sliceVolumeField({ ...field, scalar: new Float64Array(3) }, plane)).toThrow(/same nodes/);
    expect(() => sliceVolumeField({ ...field, displacement: new Float64Array(3) }, plane)).toThrow(/same nodes/);
    expect(() => sliceVolumeField({ ...field, connectivity: new Uint32Array(5) }, plane)).toThrow(/whole number/);
    expect(() => sliceVolumeField({ ...field, connectivity: new Uint32Array([0, 1, 2, 99]) }, plane)).toThrow(/missing node/);
  });
});

describe("section cap inputs", () => {
  test("expresses the world plane in mesh coordinates", () => {
    const meshToWorld = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3), new THREE.Quaternion(), new THREE.Vector3(10, 10, 10));
    const local = sectionPlaneInMeshSpace(new THREE.Plane(new THREE.Vector3(1, 0, 0), -6), meshToWorld);

    // World x = 6 is mesh x = 0.5.
    expect(local.normal[0] * 0.5 + local.constant).toBeCloseTo(0);
    expect(local.normal[0] * 0.6 + local.constant).toBeGreaterThan(0);
  });

  test("interpolates a safety factor the way the surface does", () => {
    const field = { ...volumeField(4, 1), scalar: Float64Array.from({ length: 8 }, (_value, node) => (node === 0 ? Number.POSITIVE_INFINITY : 2)) };
    const converted = contourableVolumeField(field, "safety_factor");

    expect(SAFETY_FACTOR_FIXED_RANGE.min).toBe(0);
    expect(converted.scalar[0]).toBe(0);
    expect(converted.scalar[1]).toBe(0.5);
    expect(contourableVolumeField(field, "stress")).toBe(field);
  });
});
