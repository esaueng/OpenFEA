// @vitest-environment happy-dom
import type { DisplayFace } from "@openfea/schema";
import { act } from "react";
import * as THREE from "three";
import { afterEach, expect, test, vi } from "vitest";
import type { ViewerLoadMarker } from "../../workspaceViewTypes";
import { LoadGlyph } from "./annotations/loadGlyphs";
import type { ViewerOrbitControls } from "./camera/cameraPoses";
import { ShiftPanControls } from "./camera/CameraControllers";
import { PullControls, type PullHandleData } from "./PullControls";
import { mountScene, type TestScene } from "./sceneTestHarness";

const face: DisplayFace = { id: "top", label: "Top", color: "#fff", center: [0, 0, 0], normal: [0, 1, 0], stressValue: 0 };
const down: ViewerLoadMarker = { id: "L1", faceId: "top", type: "force", value: 1000, units: "N", direction: [0, -1, 0], directionLabel: "Opposite normal", labelIndex: 0, stackIndex: 0, edited: true };

let scene: TestScene | null = null;
afterEach(async () => {
  await scene?.unmount();
  scene = null;
});

async function show({ marker = down, hasHandle = true, inFront = false, scale = 1 } = {}) {
  const pull = { onStart: vi.fn(), onPull: vi.fn(), onEnd: vi.fn() };
  const controls = { current: { enabled: true, target: new THREE.Vector3(), update: () => {} } as unknown as ViewerOrbitControls };
  const [onInteractionChange, reachesCamera, picks] = [vi.fn(), vi.fn(), vi.fn()];
  scene = await mountScene(
    <>
      <LoadGlyph marker={marker} face={face} hasHandle={hasHandle} scale={scale} />
      {inFront ? <mesh position={[1.5, 1.5, 1.5]} userData={{ openfeaSectionClippable: true }}><boxGeometry args={[2, 2, 2]} /><meshBasicMaterial /></mesh> : null}
      <PullControls controlsRef={controls} pull={pull} onInteractionChange={onInteractionChange} />
      <ShiftPanControls controlsRef={controls} />
    </>
  );
  await scene.frame();
  const { camera, gl: { domElement: canvas }, scene: root, size } = scene.state;
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  root.updateMatrixWorld(true);
  canvas.addEventListener("pointerdown", reachesCamera);
  canvas.addEventListener("click", picks);
  const at = (point: THREE.Vector3) => {
    const seen = point.clone().project(camera);
    return { x: (seen.x + 1) / 2 * size.width, y: (1 - seen.y) / 2 * size.height };
  };
  let ends: PullHandleData["openfeaPull"] | undefined;
  root.traverse(({ userData }) => { ends ??= (userData as Partial<PullHandleData>).openfeaPull; });
  const send = (type: string, { x, y }: { x: number; y: number }, patch = {}) => act(async () => {
    canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { clientX: x, clientY: y, button: 0, buttons: 0, pointerId: 1, pointerType: "mouse", shiftKey: false, ...patch }));
  });
  const free = ends && at(ends.free);
  const fixed = ends && at(ends.fixed);
  /** How far from the middle of the handle, going one way on screen, a ball of its size is still hit. */
  const rim = (across: number, down: number) => {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(ends!.radius, 128, 64));
    ball.position.copy(ends!.free);
    ball.updateMatrixWorld();
    const ray = new THREE.Raycaster();
    let far = 0;
    do {
      far += 1;
      ray.setFromCamera(new THREE.Vector2((free!.x + far * across) / size.width * 2 - 1, 1 - (free!.y + far * down) / size.height * 2), camera);
    } while (ray.intersectObject(ball).length);
    return far - 1;
  };
  return { pull, controls, onInteractionChange, reachesCamera, picks, canvas, send, free, fixed, rim };
}

test("a drag of the handle stretches the arrow, and the camera and the picking stay out of it", async () => {
  const { pull, controls, onInteractionChange, reachesCamera, picks, canvas, send, free, fixed } = await show();
  await send("pointermove", free!);
  expect(canvas.style.cursor).toBe("grab");
  await send("pointerdown", free!);
  expect(pull.onStart).toHaveBeenCalledTimes(1);
  expect(controls.current.enabled).toBe(false);
  // As far again as the arrow is long on screen.
  const twice = { x: 2 * free!.x - fixed!.x, y: 2 * free!.y - fixed!.y };
  await send("pointermove", twice);
  const [stretch, fine] = pull.onPull.mock.lastCall!;
  expect([stretch, fine]).toEqual([expect.closeTo(2, 2), false]);
  await send("pointermove", twice, { shiftKey: true });
  expect(pull.onPull.mock.lastCall![1]).toBe(true);
  expect(pull.onEnd).not.toHaveBeenCalled();
  await send("pointerup", twice);
  expect(pull.onEnd.mock.calls).toEqual([[true]]);
  await send("click", twice);
  expect([reachesCamera, picks].map(({ mock }) => mock.calls.length)).toEqual([0, 0]);
  expect(controls.current.enabled).toBe(true);
  expect(onInteractionChange.mock.calls).toEqual([[true], [false]]);
  // The next click is one again.
  await send("click", twice);
  expect(picks).toHaveBeenCalledTimes(1);
});

test("Escape and a pointer that is lost take the pull back", async () => {
  const { pull, send, free } = await show();
  await send("pointerdown", free!);
  const closesForm = vi.fn();
  document.body.addEventListener("keydown", closesForm, { once: true });
  await act(async () => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  expect(pull.onEnd.mock.calls).toEqual([[false]]);
  expect(closesForm).not.toHaveBeenCalled();
  await send("pointerup", free!);
  await send("pointerdown", free!);
  await send("pointercancel", free!);
  expect(pull.onEnd.mock.calls).toEqual([[false], [false]]);
});

test("Shift on the handle means fine steps, and beside it moves the view", async () => {
  const { pull, reachesCamera, send, free, onInteractionChange } = await show();
  await send("pointerdown", free!, { shiftKey: true });
  await send("pointermove", { x: free!.x, y: free!.y - 10 }, { shiftKey: true });
  expect(pull.onPull.mock.lastCall![1]).toBe(true);
  await send("pointerup", free!);
  onInteractionChange.mockClear();
  await send("pointerdown", { x: free!.x + 80, y: free!.y });
  expect(reachesCamera).toHaveBeenCalledTimes(1);
  expect(pull.onStart).toHaveBeenCalledTimes(1);
  expect(onInteractionChange).not.toHaveBeenCalled();
});

test("another button, a handle behind the part and an arrow without one are left to the camera", async () => {
  const { pull, reachesCamera, send, free } = await show();
  await send("pointerdown", free!, { button: 2 });
  expect([pull.onStart.mock.calls.length, reachesCamera.mock.calls.length]).toEqual([0, 1]);
  await scene!.unmount();
  const behind = await show({ inFront: true });
  await behind.send("pointerdown", behind.free!);
  expect([behind.pull.onStart.mock.calls.length, behind.reachesCamera.mock.calls.length]).toEqual([0, 1]);
  await scene!.unmount();
  expect((await show({ hasHandle: false })).free).toBeUndefined();
});

test.each([[1, 0], [-1, 0], [0, 1], [0, -1]])("a handle that is seen large is taken at its rim, and a small one from a little beside it (%i, %i)", async (across, down) => {
  const beside = ({ x, y }: { x: number; y: number }, far: number) => ({ x: x + across * far, y: y + down * far });
  const large = await show({ scale: 6 });
  const rim = large.rim(across, down);
  expect(rim).toBeGreaterThan(20);
  await large.send("pointerdown", beside(large.free!, rim + 2));
  expect([large.pull.onStart.mock.calls.length, large.reachesCamera.mock.calls.length]).toEqual([0, 1]);
  await large.send("pointerdown", beside(large.free!, rim));
  expect([large.pull.onStart.mock.calls.length, large.reachesCamera.mock.calls.length]).toEqual([1, 1]);
  await scene!.unmount();
  const small = await show({ scale: 0.3 });
  expect(small.rim(across, down)).toBeLessThan(8);
  await small.send("pointerdown", beside(small.free!, 12));
  expect(small.pull.onStart).toHaveBeenCalledTimes(1);
});

test.each([["square to its face", [0, -1, 0]], ["away from its face at an angle", [1, 1, 0]]])("the mark of the size the part holds to stays where it is while an arrow %s grows past it", async (_way, direction) => {
  const markOf = () => {
    let found: THREE.Object3D | undefined;
    scene!.state.scene.traverse((object) => { if (object.userData.openfeaHoldsTo) found = object; });
    return found?.children[0];
  };
  const seen: Array<{ at: number[]; color: number }> = [];
  for (const stretch of [1, 1.5, 3]) {
    await show({ marker: { ...down, direction: direction as [number, number, number], stretch, holdsToStretch: 2 } });
    const mark = markOf() as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
    seen.push({ at: mark.getWorldPosition(new THREE.Vector3()).toArray(), color: mark.material.color.getHex() });
    await scene?.unmount();
  }
  for (const { at } of seen) at.forEach((value, axis) => expect(value).toBeCloseTo(seen[0]!.at[axis]!, 6));
  expect(seen[1]!.color).toBe(seen[0]!.color);
  expect(seen[2]!.color).not.toBe(seen[0]!.color);
  // No arrow is drawn as long as that.
  await show({ marker: { ...down, holdsToStretch: 40 } });
  expect(markOf()).toBeUndefined();
});
