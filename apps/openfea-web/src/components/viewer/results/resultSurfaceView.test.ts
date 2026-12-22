import type { ResultField } from "@openfea/schema";
import * as THREE from "three";
import { describe, expect, test } from "vitest";
import type { SolverSurfaceMesh } from "../../../projectFile";
import { resolveResultColorScale } from "../../../resultColorScale";
import { surfaceDeformation } from "../../../resultDeformation";
import { packedPreparedPlaybackFrameOrdinal, packResultFieldsForPlayback, playbackFieldsForResultMode, preparePlaybackFrames, unpackResultFieldsForPlayback } from "../../../resultPlaybackCache";
import { applyResultColorScale } from "./resultMaterials";
import { ResultSurfaceView } from "./resultSurfaceView";
import { surfaceProbeAnchorFromEvent } from "./surfaceProbes";

type Vector = [number, number, number];

/** A 100 mm square plate in solver metres that lifts at x = 100 mm. */
const surfaceMesh: SolverSurfaceMesh = {
  id: "surface",
  nodes: [[0, 0, 0], [0.1, 0, 0], [0.1, 0.1, 0], [0, 0.1, 0]],
  triangles: [[0, 1, 2], [0, 2, 3]],
  nodeMap: [0, 1, 2, 3],
  coordinateSpace: "solver"
};
const PEAK_MM = 0.5;
const PEAK_STRESS = 30;

function frameFields(frameIndex: number, share: number): ResultField[] {
  const common = { runId: "run", location: "node" as const, surfaceMeshRef: surfaceMesh.id, frameIndex, timeSeconds: frameIndex * 0.01 };
  const lift = share * PEAK_MM;
  return [
    { ...common, id: `stress-${frameIndex}`, type: "stress", values: [0, 10, 20, 30].map((value) => value * share), min: 0, max: PEAK_STRESS, units: "MPa" },
    { ...common, id: `displacement-${frameIndex}`, type: "displacement", values: [0, lift, lift, 0], vectors: [[0, 0, 0], [0, 0, lift], [0, 0, lift], [0, 0, 0]], min: 0, max: PEAK_MM, units: "mm" }
  ];
}

function drawnPositions(view: ResultSurfaceView): number[] {
  return Array.from(view.mesh.drawnGeometry().getAttribute("position").array);
}

describe("result surface view", () => {
  test("draws the same shape whether a frame is paused on or played through", () => {
    const fields = [...frameFields(0, 0.2), ...frameFields(1, 1)];
    const cache = preparePlaybackFrames({
      fields: unpackResultFieldsForPlayback(packResultFieldsForPlayback(playbackFieldsForResultMode(fields, "stress"))!),
      frameIndexes: [0, 1],
      playbackFps: 1
    }).packed;
    expect(cache).toBeDefined();

    for (const [frameIndex, share] of [[0, 0.2], [1, 1]] as const) {
      const [stress, displacement] = frameFields(frameIndex, share);
      const { vectorScale } = surfaceDeformation({ surfaceMesh, displacementField: displacement, displacementPeakMagnitude: PEAK_MM, emphasis: 1, showDeformed: true });
      const paused = new ResultSurfaceView(surfaceMesh);
      paused.setDeformationScale(vectorScale);
      paused.showFields(stress!, displacement);
      const playing = new ResultSurfaceView(surfaceMesh);
      playing.setDeformationScale(vectorScale);
      expect(playing.showPackedFrame(cache!, packedPreparedPlaybackFrameOrdinal(cache!, frameIndex), "stress", "von_mises")).toBe(true);

      expect(drawnPositions(playing)).toEqual(drawnPositions(paused));
      expect(playing.geometry.surface.getAttribute("resultScalar").array).toEqual(paused.geometry.surface.getAttribute("resultScalar").array);
      expect(playing.geometry.surface.getAttribute("resultNormalLinear").array).toEqual(paused.geometry.surface.getAttribute("resultNormalLinear").array);
      expect(drawnPositions(playing)[5]).toBeCloseTo(vectorScale * PEAK_MM * share, 7);
      paused.dispose();
      playing.dispose();
    }
  });

  test("changes range, bands and deformation scale without touching a buffer", () => {
    const view = new ResultSurfaceView(surfaceMesh);
    view.setDeformationScale(0.01);
    view.showFields(...(frameFields(0, 1) as [ResultField, ResultField]));
    const versions = () => Object.values(view.geometry.surface.attributes).map((attribute) => (attribute as THREE.BufferAttribute).version);
    const before = versions();

    applyResultColorScale(view.uniforms, resolveResultColorScale({ type: "stress", automaticRange: { min: 0, max: 30 }, setting: { rangeMode: "manual", bands: "bands8", manualMin: 5, manualMax: 25 } }));
    view.setDeformationScale(0.02);

    expect(versions()).toEqual(before);
    expect(view.uniforms.resultMin.value).toBe(5);
    expect(1 / view.uniforms.resultInverseSpan.value).toBeCloseTo(20);
    expect(view.uniforms.resultMarksRange.value).toBe(1);
  });

  test("picks and frames the deformed shape, not the rest shape", () => {
    const view = new ResultSurfaceView(surfaceMesh);
    const [stress, displacement] = frameFields(0, 1);
    // Exaggerated 100 times: the free edge rises 50 mm.
    view.setDeformationScale(0.1);
    view.showFields(stress!, displacement);
    view.mesh.updateMatrixWorld();

    expect(new THREE.Box3().setFromObject(view.mesh).max.z).toBeCloseTo(0.05);
    const ray = new THREE.Raycaster(new THREE.Vector3(0.075, 0.03, 1), new THREE.Vector3(0, 0, -1));
    const hit = ray.intersectObject(view.mesh)[0]!;
    expect(hit.object).toBe(view.mesh);
    expect(hit.point.z).toBeCloseTo(0.0375);

    const anchor = surfaceProbeAnchorFromEvent({ ...hit, faceIndex: hit.faceIndex } as unknown as Parameters<typeof surfaceProbeAnchorFromEvent>[0], surfaceMesh, view.mesh.drawnGeometry());
    expect(anchor?.triangle).toEqual([0, 1, 2]);
    expect(anchor?.barycentric[0]).toBeCloseTo(0.25);
    expect(anchor?.barycentric[2]).toBeCloseTo(0.3);
  });

  test("bounds follow the next frame", () => {
    const view = new ResultSurfaceView(surfaceMesh);
    view.setDeformationScale(0.1);
    view.showFields(...(frameFields(0, 1) as [ResultField, ResultField]));
    const tall = new THREE.Box3().setFromObject(view.mesh).max.z;
    view.showFields(...(frameFields(0, 0.5) as [ResultField, ResultField]));

    expect(new THREE.Box3().setFromObject(view.mesh).max.z).toBeCloseTo(tall / 2);
  });

  test("refuses fields that belong to another surface", () => {
    const view = new ResultSurfaceView(surfaceMesh);
    const [stress, displacement] = frameFields(0, 1);
    expect(() => view.showFields({ ...stress!, surfaceMeshRef: "other" }, undefined)).toThrow(/not aligned/);
    expect(() => view.showFields(stress!, { ...displacement!, vectors: displacement!.vectors!.slice(1) as Vector[] })).toThrow(/vectors are not aligned/);
  });
});
