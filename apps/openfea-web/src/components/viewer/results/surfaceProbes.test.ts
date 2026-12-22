import type { ResultField } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { solverSurfaceProbePoint } from "./surfaceProbes";

describe("solver surface probe anchors", () => {
  test("follows the same deformed nodal geometry while retaining barycentric location", () => {
    const surfaceMesh = {
      id: "surface",
      nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] as [number, number, number][],
      triangles: [[0, 1, 2]] as [number, number, number][],
      nodeMap: [0, 1, 2]
    };
    const displacementField: ResultField = {
      id: "displacement",
      runId: "run",
      type: "displacement",
      location: "node",
      values: [1, 1, 1],
      vectors: [[0, 0, 1], [0, 0, 1], [0, 0, 1]],
      min: 1,
      max: 1,
      units: "mm",
      surfaceMeshRef: surfaceMesh.id
    };
    const anchor = {
      kind: "surface" as const,
      surfaceMeshId: surfaceMesh.id,
      triangle: [0, 1, 2] as [number, number, number],
      barycentric: [0.2, 0.3, 0.5] as [number, number, number]
    };
    const undeformed = solverSurfaceProbePoint({ surfaceMesh, anchor, displacementField, vectorScale: 0 });
    const deformed = solverSurfaceProbePoint({ surfaceMesh, anchor, displacementField, vectorScale: 0.04 });
    expect(undeformed).toEqual([0.3, 0.5, 0]);
    expect(deformed?.[0]).toBeCloseTo(0.3, 12);
    expect(deformed?.[1]).toBeCloseTo(0.5, 12);
    expect(deformed?.[2]).toBeCloseTo(0.04, 12);
  });
});
