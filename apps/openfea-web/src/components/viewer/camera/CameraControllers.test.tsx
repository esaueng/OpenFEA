import { Bounds } from "@react-three/drei";
import { act, useRef } from "react";
import * as THREE from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { mountScene, type TestScene } from "../sceneTestHarness";
import { BoundsCameraReset, DemandOrbitControls, KeepInMiddle } from "./CameraControllers";
import { type Covered, NOTHING_COVERED, turnByDrag, type ViewerOrbitControls } from "./cameraPoses";

let scene: TestScene | undefined;
afterEach(async () => {
  await scene?.unmount();
  scene = undefined;
});

function Viewport({ contentFitKey = "part-a", signal = 0, viewAxis = null as "x" | "y" | "z" | null, viewAxisSignal = 0, size = 1, playing = false, isCapturing = false }) {
  const controls = useRef<ViewerOrbitControls | null>(null);
  return (
    <Bounds margin={1.2}>
      <mesh><boxGeometry args={[size, size, size]} /></mesh>
      {playing ? <group name="playback" /> : null}
      <BoundsCameraReset contentFitKey={contentFitKey} signal={signal} viewAxis={viewAxis} viewAxisSignal={viewAxisSignal} controlsRef={controls} isCapturing={isCapturing} />
    </Bounds>
  );
}

/** With cards over the edges of the view, and nothing that moves by itself. */
function Bench({ covered, signal = 0 }: { covered: Covered; signal?: number }) {
  const controls = useRef<ViewerOrbitControls | null>(null);
  const middle = useRef({ x: 0, y: 0 });
  return (
    <Bounds margin={1.2}>
      <mesh><boxGeometry args={[1, 1, 1]} /></mesh>
      <DemandOrbitControls controlsRef={controls} reducedMotion />
      <BoundsCameraReset contentFitKey="part-a" signal={signal} viewAxis={null} viewAxisSignal={0} controlsRef={controls} covered={covered} middle={middle} />
      <KeepInMiddle covered={covered} middle={middle} controlsRef={controls} isCapturing={false} reducedMotion />
    </Bounds>
  );
}

const cameraPosition = () => scene!.state.camera.position.clone();

test("a drag on the view cube turns the view at once by the angle of one on the part, up to the pole, and does not run on", async () => {
  const controls: { current: ViewerOrbitControls | null } = { current: null };
  scene = await mountScene(<DemandOrbitControls controlsRef={controls} />);
  const { camera } = scene.state;
  const { target } = controls.current!;
  camera.up.set(0, 0, 1);
  camera.position.copy(target).add(new THREE.Vector3(10, 0, 0));
  controls.current!.update();
  const seenFrom = () => camera.position.clone().sub(target).toArray().map((value) => Math.round(value * 100) / 100 + 0);

  // A quarter of the height is a quarter of a turn.
  turnByDrag(controls.current!, -200, 0, 800);
  expect(seenFrom()).toEqual([0, 10, 0]);
  expect(controls.current!.enableDamping).toBe(true);
  for (let frame = 0; frame < 5; frame += 1) await scene.frame();
  expect(seenFrom()).toEqual([0, 10, 0]);

  turnByDrag(controls.current!, 0, 100, 800);
  expect(seenFrom()).toEqual([0, 7.07, 7.07]);
  turnByDrag(controls.current!, 0, 900, 800);
  expect(seenFrom()).toEqual([0, 0, 10]);
});

describe("camera framing", () => {
  test("leaves the view alone until the part changes or the user asks", async () => {
    scene = await mountScene(<Viewport />);
    // The user orbits.
    scene.state.camera.position.set(1, -9, 2);
    const chosen = cameraPosition();

    // A step change, playback starting, or a deformed result all re-render with the same part.
    await scene.render(<Viewport playing size={1.4} />);
    await scene.frame();
    expect(cameraPosition()).toEqual(chosen);

    await scene.render(<Viewport signal={1} />);
    expect(cameraPosition().distanceTo(chosen)).toBeGreaterThan(1);
  });

  test("leaves the view alone while a report takes its pictures, and after them", async () => {
    scene = await mountScene(<Viewport />);
    scene.state.camera.position.set(1, -9, 2);
    const chosen = cameraPosition();
    // The part of an opened project loads for the picture of its supports.
    await scene.render(<Viewport isCapturing />);
    await scene.render(<Viewport isCapturing contentFitKey="part-a, measured" />);
    await scene.render(<Viewport contentFitKey="part-a, measured" />);
    await scene.frame();
    expect(cameraPosition()).toEqual(chosen);
  });

  test("fits a new part to the size that the view comes to rest at, and leaves it alone after that", async () => {
    const waiting = new Map<number, () => void>();
    let last = 0;
    const wait = (work: () => void) => { waiting.set(++last, work); return last; };
    const cancel = (id: number) => void waiting.delete(id);
    const next = () => act(async () => {
      const [id, work] = [...waiting][0]!;
      waiting.delete(id);
      work();
    });
    const resize = (width: number, height: number) => act(async () => scene!.state.setSize(width, height));
    const spies = [
      vi.spyOn(window, "setTimeout").mockImplementation(wait as typeof window.setTimeout),
      vi.spyOn(window, "requestAnimationFrame").mockImplementation(wait as typeof window.requestAnimationFrame),
      vi.spyOn(window, "clearTimeout").mockImplementation(cancel as typeof window.clearTimeout),
      vi.spyOn(window, "cancelAnimationFrame").mockImplementation(cancel)
    ];
    try {
      scene = await mountScene(<Viewport />, { width: 390, height: 344 });
      while (waiting.size) await next();
      const settled = cameraPosition();
      await scene.unmount();

      scene = await mountScene(<Viewport />, { width: 1440, height: 900 });
      // The second fit is one frame away as the window becomes a phone's, first with the height of the whole window.
      await next();
      await next();
      await resize(390, 844);
      await next();
      await resize(390, 344);
      while (waiting.size) await next();
      expect(cameraPosition().distanceTo(settled)).toBeLessThan(1e-6);

      await resize(1440, 900);
      expect(waiting.size).toBe(0);
      expect(cameraPosition().distanceTo(settled)).toBeLessThan(1e-6);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("frames a new part", async () => {
    scene = await mountScene(<Viewport />);
    const near = cameraPosition().length();
    await scene.render(<Viewport contentFitKey="part-b" size={10} />);

    expect(cameraPosition().length()).toBeGreaterThan(near * 3);
  });

  describe("cards over the edges", () => {
    const setup = { top: 70, right: 64, bottom: 112, left: 284 };
    const closed = { ...setup, left: 0 };
    /** Where the middle of the part is in the view, in pixels from the middle of it. */
    const seenAt = () => {
      const { camera, size } = scene!.state;
      camera.updateMatrixWorld(true);
      const { x, y } = new THREE.Vector3().project(camera);
      return [x * size.width / 2, -y * size.height / 2];
    };
    const expectAt = (across: number, down: number) => {
      const [x, y] = seenAt();
      expect(x).toBeCloseTo(across, 0);
      expect(y).toBeCloseTo(down, 0);
    };

    test("the part goes to the middle of what is free as they come and go, and is not turned or zoomed", async () => {
      scene = await mountScene(<Bench covered={setup} />, { width: 1440, height: 900 });
      expectAt(110, -21);
      const turned = scene.state.camera.quaternion.clone();
      await scene.render(<Bench covered={closed} />);
      expectAt(-32, -21);
      expect(scene.state.camera.quaternion.angleTo(turned)).toBeLessThan(1e-6);
      await scene.render(<Bench covered={setup} />);
      expectAt(110, -21);
      await scene.render(<Bench covered={closed} signal={1} />);
      expectAt(-32, -21);
    });

    test("in a window that becomes a phone it is in the middle again", async () => {
      scene = await mountScene(<Bench covered={setup} />, { width: 1440, height: 900 });
      await scene.render(<Bench covered={NOTHING_COVERED} />);
      await act(async () => scene!.state.setSize(390, 344));
      expectAt(0, 0);
    });
  });

  test("looks along a requested axis", async () => {
    scene = await mountScene(<Viewport />);
    await scene.render(<Viewport viewAxis="x" viewAxisSignal={1} />);

    const direction = scene.state.camera.getWorldDirection(new THREE.Vector3());
    expect(Math.abs(direction.x)).toBeCloseTo(1, 3);
  });
});
