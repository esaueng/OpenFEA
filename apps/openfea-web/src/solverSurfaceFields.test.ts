import type { ResultField } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { createResultFrameCache } from "./resultFields";
import { assertSurfaceFieldAligned } from "./components/viewer/results/resultSurfaceGeometry";
import { recoverSurfaceNodeScalarField, solverSurfaceResultFields } from "./solverSurfaceFields";

describe("solver surface fields", () => {
  test("steps per-frame surface fields through the surface render path with a run-wide deformation peak", () => {
    const surfaceMesh = {
      id: "solver-surface",
      nodes: [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0]
      ] as [number, number, number][],
      triangles: [[0, 1, 2]] as [number, number, number][],
      nodeMap: [0, 1, 2]
    };
    const frameField = (partial: Partial<ResultField> & Pick<ResultField, "id" | "type" | "values" | "min" | "max" | "units">, frameIndex: number, timeSeconds: number): ResultField => ({
      runId: "run-surface",
      location: "node",
      surfaceMeshRef: "solver-surface",
      frameIndex,
      timeSeconds,
      ...partial
    } as ResultField);
    const fields: ResultField[] = [
      frameField({ id: "frame-0-stress-surface", type: "stress", values: [0, 1, 2], min: 0, max: 7, units: "MPa" }, 0, 0),
      frameField({ id: "frame-0-displacement-surface", type: "displacement", values: [0, 0, 0], vectors: [[0, 0, 0], [0, 0, 0], [0, 0, 0]], min: 0, max: 0, units: "mm" }, 0, 0),
      frameField({ id: "frame-1-stress-surface", type: "stress", values: [5, 6, 7], min: 0, max: 7, units: "MPa" }, 1, 0.005),
      frameField({ id: "frame-1-displacement-surface", type: "displacement", values: [0.2, 0, 0], vectors: [[0, 0, 0.2], [0, 0, 0], [0, 0, 0]], min: 0, max: 0.2, units: "mm" }, 1, 0.005)
    ];
    const cache = createResultFrameCache(fields);

    const frame0 = solverSurfaceResultFields(surfaceMesh, cache.fieldsForFrame(0), "stress");
    const frame1 = solverSurfaceResultFields(surfaceMesh, cache.fieldsForFrame(1), "stress");
    expect(frame0?.scalarField.values).toEqual([0, 1, 2]);
    expect(frame1?.scalarField.values).toEqual([5, 6, 7]);
    // The near-zero opening frame must deform with the run-wide displacement peak so it
    // does not self-normalize into a torn shape.
    expect(frame0?.displacementPeakMagnitude).toBeCloseTo(0.2, 9);
    expect(frame1?.displacementPeakMagnitude).toBeCloseTo(0.2, 9);

    // Packed playback interpolation between frames preserves type/location/surfaceMeshRef
    // and node alignment, so the interpolated frame still renders on the surface path.
    const interpolated = cache.fieldsForFramePosition(0.5);
    const midSurface = solverSurfaceResultFields(surfaceMesh, interpolated, "stress");
    expect(midSurface).not.toBeNull();
    expect(midSurface?.scalarField.location).toBe("node");
    expect(midSurface?.scalarField.surfaceMeshRef).toBe("solver-surface");
    expect(midSurface?.scalarField.values.length).toBe(surfaceMesh.nodes.length);
    expect(midSurface?.scalarField.values[0]).toBeCloseTo(2.5, 9);
  });

  test("uses solver safety-factor surface fields directly for static and dynamic results", () => {
    const surfaceMesh = {
      id: "solver-surface",
      nodes: [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0]
      ] as [number, number, number][],
      triangles: [[0, 1, 2]] as [number, number, number][],
      nodeMap: [0, 1, 2]
    };
    const staticFields: ResultField[] = [
      {
        id: "safety-factor-surface",
        runId: "run-surface",
        type: "safety_factor",
        location: "node",
        values: [4, 3, 2],
        min: 0,
        max: 4,
        units: "ratio",
        surfaceMeshRef: "solver-surface"
      },
      {
        id: "displacement-surface",
        runId: "run-surface",
        type: "displacement",
        location: "node",
        values: [0.1, 0, 0],
        vectors: [[0, 0, 0.1], [0, 0, 0], [0, 0, 0]],
        min: 0,
        max: 0.1,
        units: "mm",
        surfaceMeshRef: "solver-surface"
      }
    ];
    const staticResult = solverSurfaceResultFields(surfaceMesh, staticFields, "safety_factor");
    expect(staticResult?.scalarField.id).toBe("safety-factor-surface");
    expect(staticResult?.scalarField.values).toEqual([4, 3, 2]);
    expect(staticResult?.displacementField?.id).toBe("displacement-surface");

    const dynamicFields: ResultField[] = [0, 1].flatMap((frameIndex): ResultField[] => [
      {
        id: `frame-${frameIndex}-safety-factor-surface`,
        runId: "run-surface",
        type: "safety_factor",
        location: "node",
        values: frameIndex === 0 ? [9, 8, 7] : [3, 2, 1],
        min: 0,
        max: 9,
        units: "ratio",
        surfaceMeshRef: "solver-surface",
        frameIndex,
        timeSeconds: frameIndex * 0.005
      },
      {
        id: `frame-${frameIndex}-displacement-surface`,
        runId: "run-surface",
        type: "displacement",
        location: "node",
        values: [0, 0, 0],
        vectors: [[0, 0, 0.1 * frameIndex], [0, 0, 0], [0, 0, 0]],
        min: 0,
        max: 0.1 * frameIndex,
        units: "mm",
        surfaceMeshRef: "solver-surface",
        frameIndex,
        timeSeconds: frameIndex * 0.005
      }
    ]);
    const cache = createResultFrameCache(dynamicFields);
    const frame1 = solverSurfaceResultFields(surfaceMesh, cache.fieldsForFrame(1), "safety_factor");
    expect(frame1?.scalarField.id).toBe("frame-1-safety-factor-surface");
    expect(frame1?.scalarField.values).toEqual([3, 2, 1]);
  });
});

describe("element-stress recovery onto the solver surface (smooth contour fix)", () => {
  const surfaceMesh = {
    id: "solver-surface",
    nodes: [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1]
    ] as [number, number, number][],
    triangles: [[0, 1, 2], [0, 2, 3]] as [number, number, number][],
    nodeMap: [0, 1, 2, 3]
  };

  // An element-located stress field whose samples sit exactly on the surface nodes, as older
  // runs stored it. It has no surfaceMeshRef, so it is not itself a surface node field.
  function elementStressField(): ResultField {
    return {
      id: "stress-element",
      runId: "run-surface",
      type: "stress",
      location: "element",
      values: [5, 15, 25, 35],
      min: 5,
      max: 35,
      units: "MPa",
      samples: [
        { point: [0, 0, 0], normal: [0, 0, 1], value: 5 },
        { point: [1, 0, 0], normal: [0, 0, 1], value: 15 },
        { point: [0, 1, 0], normal: [0, 0, 1], value: 25 },
        { point: [0, 0, 1], normal: [0, 0, 1], value: 35 }
      ]
    };
  }

  test("recovers a node-aligned stress field exactly when samples coincide with surface nodes", () => {
    const recovered = recoverSurfaceNodeScalarField(surfaceMesh, [elementStressField()], "stress");
    expect(recovered).toBeTruthy();
    expect(recovered!.location).toBe("node");
    expect(recovered!.surfaceMeshRef).toBe("solver-surface");
    expect(recovered!.values).toHaveLength(surfaceMesh.nodes.length);
    // Exact at coincident points (distance 0 short-circuits the IDW blend).
    expect(recovered!.values).toEqual([5, 15, 25, 35]);
    expect(recovered!.samples).toBeUndefined();
    // It passes the alignment check of the surface it was recovered onto.
    expect(() => assertSurfaceFieldAligned(surfaceMesh, recovered!, "scalar")).not.toThrow();
  });

  test("interpolates smoothly (bounded, finite) when samples do not coincide with nodes", () => {
    const offsetSamples: ResultField = {
      ...elementStressField(),
      samples: [
        { point: [0.4, 0.1, 0.1], normal: [0, 0, 1], value: 10 },
        { point: [0.1, 0.4, 0.1], normal: [0, 0, 1], value: 20 },
        { point: [0.1, 0.1, 0.4], normal: [0, 0, 1], value: 30 }
      ]
    };
    const recovered = recoverSurfaceNodeScalarField(surfaceMesh, [offsetSamples], "stress");
    expect(recovered).toBeTruthy();
    expect(recovered!.values).toHaveLength(4);
    for (const value of recovered!.values) {
      expect(Number.isFinite(value)).toBe(true);
      // IDW stays within the sample range — no overshoot/ringing.
      expect(value).toBeGreaterThanOrEqual(10);
      expect(value).toBeLessThanOrEqual(30);
    }
  });

  test("carries an element safety factor onto the surface through the stress, not the ratio", () => {
    const line = { ...surfaceMesh, nodes: [[0, 0, 0], [1, 0, 0], [3, 0, 0]] as [number, number, number][], triangles: [[0, 1, 2]] as [number, number, number][] };
    const recovered = (values: [number, number]) => recoverSurfaceNodeScalarField(line, [{
      ...elementStressField(),
      type: "safety_factor",
      units: "",
      samples: [{ point: [0, 0, 0], normal: [0, 0, 1], value: values[0] }, { point: [2, 0, 0], normal: [0, 0, 1], value: values[1] }]
    }], "safety_factor")!.values;
    expect(recovered([0.5, 2])[0]).toBeCloseTo(0.5, 12);
    expect(recovered([0.5, 2])[1]).toBeCloseTo(0.8, 12);
    // An element without stress stores 0: it is safe, not at its limit.
    expect(recovered([0.5, 0])[1]).toBeCloseTo(1, 12);
    expect(recovered([0, 0])).toEqual([10_000, 10_000, 10_000]);
  });

  test("does not recover vector modes or when a real node field already exists", () => {
    expect(recoverSurfaceNodeScalarField(surfaceMesh, [elementStressField()], "displacement")).toBeNull();
    const nodeStress: ResultField = {
      id: "stress-node",
      runId: "run-surface",
      type: "stress",
      location: "node",
      values: [1, 2, 3, 4],
      min: 1,
      max: 4,
      units: "MPa",
      surfaceMeshRef: "solver-surface"
    };
    expect(recoverSurfaceNodeScalarField(surfaceMesh, [nodeStress, elementStressField()], "stress")).toBeNull();
  });

  test("returns null when there is no usable source field", () => {
    expect(recoverSurfaceNodeScalarField(surfaceMesh, [], "stress")).toBeNull();
    const noSamples: ResultField = { ...elementStressField(), samples: undefined };
    expect(recoverSurfaceNodeScalarField(surfaceMesh, [noSamples], "stress")).toBeNull();
  });
});
