import type { ResultField } from "@openfea/schema";
import * as THREE from "three";
import { afterEach, describe, expect, test } from "vitest";
import type { SolverSurfaceMesh } from "../../../projectFile";
import { surfaceDeformation } from "../../../resultDeformation";
import { type PackedPreparedPlaybackCache, packResultFieldsForPlayback, playbackFieldsForResultMode, preparePlaybackFrames, unpackResultFieldsForPlayback } from "../../../resultPlaybackCache";
import type { ResultPlaybackFrameController } from "../../../workspaceViewTypes";
import { mountScene, type TestScene } from "../sceneTestHarness";
import { ResultSurfaceMesh } from "./ResultSurfaceMesh";
import { SolverSurfaceResult } from "./SolverSurfaceResult";

let scene: TestScene | undefined;
afterEach(async () => {
  await scene?.unmount();
  scene = undefined;
});

const surfaceMesh: SolverSurfaceMesh = {
  id: "surface",
  nodes: [[0, 0, 0], [0.1, 0, 0], [0.1, 0.1, 0], [0, 0.1, 0]],
  triangles: [[0, 1, 2], [0, 2, 3]],
  nodeMap: [0, 1, 2, 3],
  coordinateSpace: "solver"
};

const frames = [0.5, 1].map((share, frameIndex): [ResultField, ResultField] => {
  const common = { runId: "run", location: "node" as const, surfaceMeshRef: surfaceMesh.id, frameIndex, timeSeconds: frameIndex * 0.01 };
  return [
    { ...common, id: `stress-${frameIndex}`, type: "stress", values: [0, 8, 16, 32].map((value) => value * share), min: 0, max: 32, units: "MPa" },
    { ...common, id: `displacement-${frameIndex}`, type: "displacement", values: [0, share, share, 0], vectors: [[0, 0, 0], [0, 0, share], [0, 0, share], [0, 0, 0]], min: 0, max: 1, units: "mm" }
  ];
});

function playbackClock(cache: PackedPreparedPlaybackCache) {
  let snapshot = { cache, framePosition: 0, version: 0 };
  const listeners = new Set<Parameters<ResultPlaybackFrameController["subscribe"]>[0]>();
  const controller: ResultPlaybackFrameController = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
  return {
    controller,
    goTo(framePosition: number) {
      snapshot = { cache, framePosition, version: snapshot.version + 1 };
      for (const listener of listeners) listener(snapshot);
    }
  };
}

function Result(props: Partial<Parameters<typeof SolverSurfaceResult>[0]> & { frame?: number; showDeformed?: boolean }) {
  const { frame = 0, showDeformed = false, ...rest } = props;
  const [scalarField, displacementField] = frames[frame]!;
  return (
    <SolverSurfaceResult
      surfaceMesh={surfaceMesh}
      scalarField={scalarField}
      displacementField={displacementField}
      resultMode="stress"
      deformation={surfaceDeformation({ surfaceMesh, displacementField, displacementPeakMagnitude: 1, emphasis: 1, showDeformed })}
      showElementEdges={false}
      sectionCapSupplied={false}
      resultPlaybackPlaying={false}
      {...rest}
    />
  );
}

function resultMesh(): ResultSurfaceMesh {
  let found: ResultSurfaceMesh | undefined;
  scene!.state.scene.traverse((object) => {
    if (object instanceof ResultSurfaceMesh) found = object;
  });
  return found!;
}
const drawnScalars = () => Array.from((resultMesh().geometry as THREE.BufferGeometry).getAttribute("resultScalar").array);
const lineLayers = () => {
  const lines: THREE.LineSegments[] = [];
  scene!.state.scene.traverse((object) => {
    if ((object as THREE.LineSegments).isLineSegments) lines.push(object as THREE.LineSegments);
  });
  return lines;
};

describe("solver surface result", () => {
  test("plays frames from the packed cache without a React update, and keeps the same mesh when paused", async () => {
    const cache = preparePlaybackFrames({
      fields: unpackResultFieldsForPlayback(packResultFieldsForPlayback(playbackFieldsForResultMode(frames.flat(), "stress"))!),
      frameIndexes: [0, 1],
      playbackFps: 1
    }).packed!;
    const { controller, goTo } = playbackClock(cache);
    scene = await mountScene(<Result showDeformed resultPlaybackPlaying playbackController={controller} playbackCache={cache} />);
    const mesh = resultMesh();
    expect(drawnScalars()).toEqual([0, 4, 8, 16]);

    goTo(1);
    expect(drawnScalars()).toEqual([0, 8, 16, 32]);

    await scene.render(<Result showDeformed frame={1} />);
    expect(resultMesh()).toBe(mesh);
    expect(drawnScalars()).toEqual([0, 8, 16, 32]);
  });

  test("feature edges move with the surface during playback", async () => {
    scene = await mountScene(<Result showDeformed />);
    const edges = lineLayers().filter((line) => line.geometry.getAttribute("resultDisplacement") && line.material instanceof THREE.LineBasicMaterial);
    const surface = resultMesh().geometry;

    expect(edges.length).toBeGreaterThan(0);
    for (const line of edges) expect(line.geometry.getAttribute("resultDisplacement")).toBe(surface.getAttribute("resultDisplacement"));
  });

  test("shows element edges only when asked", async () => {
    scene = await mountScene(<Result />);
    const before = lineLayers().length;
    await scene.render(<Result showElementEdges />);

    expect(lineLayers()).toHaveLength(before + 1);
  });

  test("releases its buffers when it goes away", async () => {
    scene = await mountScene(<Result />);
    let disposed = 0;
    resultMesh().geometry.addEventListener("dispose", () => { disposed += 1; });
    await scene.render(null);

    expect(disposed).toBeGreaterThan(0);
  });
});
