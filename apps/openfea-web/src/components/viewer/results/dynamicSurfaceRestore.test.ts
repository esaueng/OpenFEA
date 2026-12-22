import { expect, test } from "vitest";
import type { ResultField } from "@openfea/schema";
import { parseResultBundle } from "../../../appPersistence";
import { resolveResultColorScale } from "../../../resultColorScale";
import { createPackedResultPlaybackCache } from "../../../resultFields";
import { solverSurfaceResultFields } from "../../../solverSurfaceFields";
import { applyResultColorScale } from "./resultMaterials";
import { ResultSurfaceView } from "./resultSurfaceView";

test("project roundtrip renders the final dynamic stress frame on its retained solver surface", () => {
  const surfaceMesh = {
    id: "solver-surface", nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
    triangles: [[0, 1, 2]], nodeMap: [0, 4, 7], volumeNodeCount: 8
  };
  const fields: ResultField[] = [0, 20].flatMap((frameIndex) => [{
    id: `stress-${frameIndex}`, runId: "run-dynamic", type: "stress" as const,
    component: "von_mises" as const, location: "node" as const, surfaceMeshRef: surfaceMesh.id,
    values: frameIndex ? [1, 20, 40] : [0, 0, 0], min: 0, max: frameIndex ? 40 : 0,
    units: "MPa", frameIndex, timeSeconds: frameIndex / 200
  }]);
  const restored = parseResultBundle(JSON.parse(JSON.stringify({
    summary: { maxStress: 40, maxStressUnits: "MPa", maxDisplacement: 0.5, maxDisplacementUnits: "mm", safetyFactor: 5, reactionForce: 500, reactionForceUnits: "N" },
    fields, surfaceMesh
  })));
  expect(restored?.surfaceMesh).toBeDefined();
  const cache = createPackedResultPlaybackCache(restored!.fields)!;
  const selected = solverSurfaceResultFields(restored!.surfaceMesh, cache.fieldsForFrame(20), "stress")!;
  const view = new ResultSurfaceView(restored!.surfaceMesh!);
  try {
    view.showFields(selected.scalarField, selected.displacementField);
    applyResultColorScale(view.uniforms, resolveResultColorScale({ type: "stress", automaticRange: { min: 0, max: 40 } }));
    const texels = view.uniforms.resultLookup.value.image.data as Uint8Array;
    const colorAt = (vertex: number) => {
      const position = (view.geometry.surface.getAttribute("resultScalar").getX(vertex) - view.uniforms.resultMin.value) * view.uniforms.resultInverseSpan.value;
      const texel = Math.min(texels.length / 4 - 1, Math.floor(position * (texels.length / 4))) * 4;
      return { red: texels[texel]!, blue: texels[texel + 2]! };
    };
    expect(view.geometry.topology.vertexNode).toHaveLength(3);
    expect(colorAt(0).blue).toBeGreaterThan(colorAt(0).red);
    expect(colorAt(2).red).toBeGreaterThan(colorAt(2).blue);
    expect(selected.scalarField.values).toEqual([1, 20, 40]);
    expect(restored!.surfaceMesh!.nodeMap).toEqual([0, 4, 7]);
  } finally { view.dispose(); }
});
