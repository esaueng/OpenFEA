import type { ReactNode } from "react";
import * as THREE from "three";
import { afterEach, expect, test, vi } from "vitest";
import { mountScene, type TestScene } from "../components/viewer/sceneTestHarness";
import { RULER_LABEL, SnapVisualization } from "./Visualization";
import type { SnapResult } from "./types";

// Keeps the text and drops the glyphs, whose layout needs a document.
vi.mock("../components/SceneLabelText", () => ({
  SceneLabelText: ({ children, fontSize }: { children: ReactNode; fontSize: number }) => <group userData={{ label: children, fontSize }} />
}));

let scene: TestScene | undefined;
afterEach(async () => {
  await scene?.unmount();
  scene = undefined;
});

const hovered: SnapResult = {
  hovered: { type: "face", id: "top", position: [0, 0, 0], normal: [0, 0, 1], faceId: "top" },
  snapPoint: [0, 0, 0],
  rawSnapPoint: [0, 0, 0],
  direction: [0, 0, -1],
  suggestionType: "force",
  candidateKind: "face-unit",
  score: 0,
  measurements: [{ kind: "edge-distance", start: [0, 0, 0], end: [0.2, 0, 0], label: "10 mm from the end of the part", value: 10, units: "mm" }]
};

test.each([[1, 1], [6, 1], [40, 1], [6, 0.02]])("the distance to an edge is as large on screen from %d away, on a part scaled by %d", async (distance, scale) => {
  scene = await mountScene(<group scale={scale}><SnapVisualization result={hovered} mode="loads" /></group>);
  const { camera, size, scene: root } = scene.state;
  camera.position.set(0, 0, distance);
  camera.lookAt(0, 0, 0);
  await scene.frame();
  root.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  const labels: THREE.Object3D[] = [];
  root.traverse((object) => { if (object.userData.label) labels.push(object); });
  expect(labels.map((label) => label.userData.label as string)).toEqual(["10 mm from the end of the part"]);
  const label = labels[0]!;
  const [bottom, top] = [0, label.userData.fontSize as number].map((y) => label.localToWorld(new THREE.Vector3(0, y, 0)).project(camera).y * size.height / 2);
  expect(top! - bottom!).toBeCloseTo(RULER_LABEL.fontSize, 0);
});
