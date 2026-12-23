import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import type { FreeMovement } from "../../../freeMovements";
import { mountScene, type TestScene } from "../sceneTestHarness";
import { FreeMotion } from "./freeMotion";
import { arrowsOnScreen, labelsOf } from "./sceneLabels";

let scene: TestScene | undefined;
afterEach(async () => {
  await scene?.unmount();
  scene = undefined;
});

/** The tips of the drawn arrows, two for each. */
async function tipsOf(...movements: FreeMovement[]) {
  scene = await mountScene(<FreeMotion id="0" body={{ text: "Can move", center: [1, 2, 3], radius: 1, movements }} />);
  const tips: THREE.Vector3[] = [];
  scene.state.scene.traverse((object) => {
    if ((object as THREE.Mesh).geometry instanceof THREE.ConeGeometry && (object as THREE.Mesh).renderOrder === 23) {
      const { height } = ((object as THREE.Mesh).geometry as THREE.ConeGeometry).parameters;
      tips.push(object.localToWorld(new THREE.Vector3(0, height / 2, 0)));
    }
  });
  return { tips, labels: labelsOf(scene.state.scene) };
}

const slide = (...direction: THREE.Vector3Tuple): FreeMovement => ({ kind: "slide", direction, along: null });
const turn = (...direction: THREE.Vector3Tuple): FreeMovement => ({ kind: "turn", direction, point: [0, 0, 0], along: null });

test("a slide is a double arrow through the body, which stands out of it at both ends", async () => {
  const { tips, labels } = await tipsOf(slide(2, 0, 0));
  expect(tips.map(({ y, z }) => [y, z].map((value) => Math.round(value * 1e6) / 1e6))).toEqual([[2, 3], [2, 3]]);
  // Half of the diagonal of its box is two of its radii.
  expect(tips.map(({ x }) => Math.abs(x - 1) > 2 && Math.sign(x - 1))).toEqual([-1, 1]);
  expect(labels.get("free:0")).toMatchObject({ label: { name: "Can move", tone: "warning" }, ends: { length: 2 } });
});

test("a turn is an arc about its axis, beside the middle of the body", async () => {
  const { tips } = await tipsOf(turn(0, 0, 1));
  for (const { x, y, z } of tips) {
    expect(z).toBeCloseTo(3, 6);
    expect(Math.hypot(x, y)).toBeCloseTo(0.7, 6);
  }
});

test("a body that is free in every way shows its slides only", async () => {
  const all = [slide(1, 0, 0), slide(0, 1, 0), slide(0, 0, 1), turn(1, 0, 0), turn(0, 1, 0), turn(0, 0, 1)];
  expect((await tipsOf(...all)).tips).toHaveLength(6);
});

test("what stands in the view can keep clear of the whole arrow, also of an arc", async () => {
  await tipsOf(turn(0, 0, 1));
  const { camera, scene: root } = scene!.state;
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  const points = arrowsOnScreen(root, camera, { width: 100, height: 100 });
  // Above and below the axis, and on both sides of it.
  for (const side of ["x", "y"] as const) expect(points.map((point) => Math.sign(point[side] - 50))).toEqual(expect.arrayContaining([-1, 1]));
});
