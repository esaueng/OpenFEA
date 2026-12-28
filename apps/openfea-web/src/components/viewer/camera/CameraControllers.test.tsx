import { Bounds } from "@react-three/drei";
import { act, useRef } from "react";
import * as THREE from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { mountScene, type TestScene } from "../sceneTestHarness";
import { BoundsCameraReset } from "./CameraControllers";
import type { ViewerOrbitControls } from "./cameraPoses";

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

const cameraPosition = () => scene!.state.camera.position.clone();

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

  test("looks along a requested axis", async () => {
    scene = await mountScene(<Viewport />);
    await scene.render(<Viewport viewAxis="x" viewAxisSignal={1} />);

    const direction = scene.state.camera.getWorldDirection(new THREE.Vector3());
    expect(Math.abs(direction.x)).toBeCloseTo(1, 3);
  });
});
