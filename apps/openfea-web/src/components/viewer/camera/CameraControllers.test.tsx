import { Bounds } from "@react-three/drei";
import { useRef } from "react";
import * as THREE from "three";
import { afterEach, describe, expect, test } from "vitest";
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
