import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { type BracketGeometryDescriptor, bracketSolidVolumeMm3 } from "@openfea/mesh-intake";
import { BRACKET_DISPLAY, BRACKET_DISPLAY_FACES, bracketDisplayPoint, bracketFaceIdAt } from "../../../bracketDisplayGeometry";
import { BRACKET_CORE_CLOUD_GEOMETRY } from "../../../bracketGeometryMigration";
import { createBracketGeometry } from "./sampleGeometry";

const { descriptor } = BRACKET_CORE_CLOUD_GEOMETRY;
const solidVolumeMm3 = bracketSolidVolumeMm3(descriptor as unknown as BracketGeometryDescriptor);

function triangles(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute("position");
  const corner = (index: number) => new THREE.Vector3().fromBufferAttribute(position, index);
  return Array.from({ length: position.count / 3 }, (_value, index) => [corner(index * 3), corner(index * 3 + 1), corner(index * 3 + 2)] as const);
}

function hits(origin: [number, number, number], direction: [number, number, number]) {
  const mesh = new THREE.Mesh(createBracketGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  return new THREE.Raycaster(new THREE.Vector3(...origin), new THREE.Vector3(...direction)).intersectObject(mesh);
}

describe("bracket display geometry", () => {
  test("encloses the volume the solver meshes", () => {
    const volume = triangles(createBracketGeometry()).reduce((sum, [a, b, c]) => sum + a.dot(b.clone().cross(c)) / 6, 0);
    const volumeMm3 = volume / BRACKET_DISPLAY.unitsPerMm ** 3;

    // Only the 64-sided holes differ from the exact solid: 0.16% of the bore volume.
    expect(volumeMm3).toBeCloseTo(solidVolumeMm3, -2);
    expect(Math.abs(volumeMm3 / solidVolumeMm3 - 1)).toBeLessThan(2e-4);
  });

  test("is one closed surface with outward normals", () => {
    const edges = new Map<string, number>();
    const key = (vertex: THREE.Vector3) => vertex.toArray().map((value) => value.toFixed(5)).join(",");
    for (const corners of triangles(createBracketGeometry())) {
      corners.forEach((from, index) => {
        const to = corners[(index + 1) % 3]!;
        edges.set(`${key(from)}|${key(to)}`, (edges.get(`${key(from)}|${key(to)}`) ?? 0) + 1);
      });
    }

    for (const [edge, count] of edges) {
      expect(count).toBe(1);
      expect(edges.get(edge.split("|").reverse().join("|"))).toBe(1);
    }
  });

  test("drills the holes along the axes the solver uses", () => {
    for (const { center, diameter } of descriptor.holes) {
      const [x, y, z] = bracketDisplayPoint(center as [number, number, number]);
      const vertical = center[2]! <= descriptor.base.height;
      const outside = (diameter / 2 + 1) * BRACKET_DISPLAY.unitsPerMm;

      expect(hits(vertical ? [x, 5, z] : [x, y, 5], vertical ? [0, -1, 0] : [0, 0, -1])).toHaveLength(0);
      expect(hits(vertical ? [x + outside, 5, z] : [x + outside, y, 5], vertical ? [0, -1, 0] : [0, 0, -1])).toHaveLength(2);
    }
  });

  test("puts every selectable face on the surface it names", () => {
    const geometry = createBracketGeometry();
    for (const face of BRACKET_DISPLAY_FACES) {
      const normal = new THREE.Vector3(...face.normal);
      const center = new THREE.Vector3(...face.center);
      expect(bracketFaceIdAt(center)).toBe(face.id);
      if (face.id === "face-upright-hole") continue;
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
      const hit = new THREE.Raycaster(center.clone().addScaledVector(normal, 0.1), normal.clone().negate()).intersectObject(mesh)[0];
      expect(hit?.distance, face.id).toBeCloseTo(0.1, 5);
      expect(hit?.face?.normal.dot(normal), face.id).toBeCloseTo(1, 5);
    }
  });
});
