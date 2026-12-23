import { afterEach, expect, test } from "vitest";
import { labelsOf } from "../components/viewer/annotations/sceneLabels";
import { mountScene, type TestScene } from "../components/viewer/sceneTestHarness";
import { SnapVisualization } from "./Visualization";
import type { SnapResult } from "./types";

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

test("the distance to an edge is a label like the others, so that none covers another", async () => {
  scene = await mountScene(<SnapVisualization result={hovered} mode="loads" />);
  expect([...labelsOf(scene.state.scene).values()]).toMatchObject([{ label: { text: "10 mm from the end of the part" }, ends: [{ position: { x: 0.1, y: 0 } }] }]);
});
