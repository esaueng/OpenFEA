import { Bounds } from "@react-three/drei";
import { act, useRef } from "react";
import * as THREE from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { mountScene, type TestScene } from "../sceneTestHarness";
import { BoundsCameraReset, DemandOrbitControls, GizmoCameraReset, KeepInMiddle, ProjectionCameraController } from "./CameraControllers";
import { type Covered, type GizmoViewRequest, NOTHING_COVERED, orbitTurn, takeCamera, turnByDrag, type ViewerOrbitControls } from "./cameraPoses";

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

const COVERED: Covered = { top: 70, right: 64, bottom: 112, left: 284 };
const TOP: GizmoViewRequest = { direction: [0, 0, 1], up: [-1, 0, 0] };
const LEFT: GizmoViewRequest = { direction: [1, 0, 0] };
const RIGHT: GizmoViewRequest = { direction: [-1, 0, 0] };

describe("a view that was asked for", () => {
  const controls: { current: ViewerOrbitControls | null } = { current: null };
  const middle = { current: { x: 0, y: 0 } };
  /** The frames that wait, which `play` runs one after the other. */
  const frames = new Map<number, FrameRequestCallback>();
  let now = 0;
  let last = 0;
  afterEach(() => {
    vi.restoreAllMocks();
    frames.clear();
  });

  interface Asked { box?: [number, number, number]; view?: GizmoViewRequest; signal?: number; fit?: number; part?: string; glides?: boolean; isFlat?: boolean; isCapturing?: boolean; covered?: Covered }
  function Glided({ box = [4, 2, 1], view, signal = 0, fit = 0, part = "part-a", glides = true, isFlat = false, isCapturing = false, covered = COVERED }: Asked) {
    return (
      <Bounds margin={1.2}>
        <ProjectionCameraController projectionMode={isFlat ? "orthographic" : "perspective"} controlsRef={controls} />
        <mesh position={[3, 1, 2]}><boxGeometry args={box} /></mesh>
        <DemandOrbitControls controlsRef={controls} />
        <BoundsCameraReset contentFitKey={part} signal={fit} viewAxis={null} viewAxisSignal={0} controlsRef={controls} covered={covered} middle={middle} glides={glides} isCapturing={isCapturing} />
        <GizmoCameraReset view={view ?? null} signal={signal} controlsRef={controls} covered={covered} middle={middle} glides={glides} />
        <KeepInMiddle covered={covered} middle={middle} controlsRef={controls} isCapturing={isCapturing} reducedMotion />
      </Bounds>
    );
  }
  const open = async (asked: Asked = {}) => {
    const wait = (work: FrameRequestCallback) => { frames.set(++last, work); return last; };
    const cancel = (id: number) => void frames.delete(id);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(wait);
    vi.spyOn(window, "setTimeout").mockImplementation(wait as typeof window.setTimeout);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(cancel);
    vi.spyOn(window, "clearTimeout").mockImplementation(cancel as typeof window.clearTimeout);
    scene = await mountScene(<Glided {...asked} />, { width: 1440, height: 900 });
    // The second fit of a new part.
    await play(64);
  };
  const play = (milliseconds: number, each: () => void = () => {}) => act(async () => {
    for (const end = now + milliseconds; now < end;) {
      now += 16;
      const due = [...frames.values()];
      frames.clear();
      for (const work of due) work(now);
      controls.current!.update();
      each();
    }
  });
  const pose = () => {
    const { camera } = scene!.state;
    camera.updateMatrixWorld(true);
    return [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, ...controls.current!.target];
  };
  const expectPose = (expected: number[]) => pose().forEach((value, index) => expect(value).toBeCloseTo(expected[index]!, 3));
  /** How far the horizon is from level. */
  const tilt = () => Math.abs(new THREE.Vector3(1, 0, 0).applyQuaternion(scene!.state.camera.quaternion).z);
  const middleOfPart = () => new THREE.Vector3(3, 1, 2).project(scene!.state.camera);
  /** Twice, as the scene says only with the next one that it has another camera. */
  const ask = async (asked: Asked) => {
    await scene!.render(<Glided {...asked} />);
    await scene!.render(<Glided {...asked} />);
  };
  const atOnce = async (asked: Asked) => {
    await ask({ ...asked, glides: false });
    return pose();
  };

  test.each([["perspective", false], ["orthographic", true]])("the %s view glides there upright, with the part where it is all the way", async (_, isFlat) => {
    await open({ isFlat });
    const home = await atOnce({ isFlat, fit: 1 });
    await play(64);
    let signal = 0;
    for (const view of [TOP, LEFT, RIGHT, TOP]) {
      const before = pose();
      await scene!.render(<Glided isFlat={isFlat} fit={1} view={view} signal={++signal} />);
      expectPose(before);
      const { x, y } = middleOfPart();
      let [farthest, turned] = [0, 0];
      await play(150, () => {
        farthest = Math.max(farthest, middleOfPart().sub(new THREE.Vector3(x, y, 0)).setZ(0).length());
        turned = Math.max(turned, tilt());
      });
      const between = pose();
      await play(700, () => { turned = Math.max(turned, tilt()); });
      const after = pose();
      const there = await atOnce({ isFlat, fit: 1, view, signal: ++signal });
      expect(Math.hypot(...between.map((value, index) => value - before[index]!))).toBeGreaterThan(0.1);
      expect(Math.hypot(...between.map((value, index) => value - after[index]!))).toBeGreaterThan(0.1);
      expect(farthest).toBeLessThan(0.02);
      expect(turned).toBeLessThan(1e-6);
      expect(frames.size).toBe(0);
      after.forEach((value, index) => expect(value).toBeCloseTo(there[index]!, 3));
    }
    // Its second fit does not start the way again.
    await scene!.render(<Glided isFlat={isFlat} view={TOP} signal={signal} fit={2} />);
    const steps: number[] = [];
    let before = pose();
    await play(700, () => {
      const next = pose();
      steps.push(Math.hypot(...next.map((value, index) => value - before[index]!)));
      before = next;
    });
    expectPose(home);
    const fastest = steps.indexOf(Math.max(...steps));
    expect(steps.slice(1, fastest).every((step, index) => step >= steps[index]! - 1e-6)).toBe(true);
  });

  test.each([["perspective", false], ["orthographic", true]])("the part of a %s view stays in its place also when it comes much nearer", async (_, isFlat) => {
    const bar: Asked = { box: [40, 2, 2], isFlat };
    await open(bar);
    await atOnce({ ...bar, view: { direction: [0, 1, 0] }, signal: 1 });
    await scene!.render(<Glided {...bar} view={LEFT} signal={2} />);
    const { x, y } = middleOfPart();
    let farthest = 0;
    await play(700, () => { farthest = Math.max(farthest, middleOfPart().sub(new THREE.Vector3(x, y, 0)).setZ(0).length()); });
    expect(farthest).toBeLessThan(0.01);
  });

  test("the second fit is left out when the user takes hold of the view before it, and when another view was asked for", async () => {
    for (const glides of [true, false]) {
      await open({ glides });
      await scene!.render(<Glided glides={glides} fit={1} />);
      turnByDrag(controls.current!, 200, 0, 900);
      const dragged = pose();
      await play(700);
      expectPose(dragged);

      await scene!.render(<Glided glides={glides} fit={2} />);
      await scene!.render(<Glided glides={glides} fit={2} view={LEFT} signal={1} />);
      await play(700);
      expect(scene!.state.camera.getWorldDirection(new THREE.Vector3()).x).toBeCloseTo(-1, 6);
      await scene!.unmount();
    }
  });

  test("the second fit counts for an orthographic view that got narrower meanwhile", async () => {
    const wide: Asked = { box: [40, 2, 2], isFlat: true, covered: NOTHING_COVERED };
    await open(wide);
    await scene!.render(<Glided {...wide} view={{ direction: [0, 1, 0] }} signal={1} fit={1} />);
    await scene!.render(<Glided {...wide} view={{ direction: [0, 1, 0] }} signal={1} fit={2} />);
    await act(async () => scene!.state.setSize(500, 900));
    await play(900);
    const { camera } = scene!.state;
    camera.updateMatrixWorld(true);
    for (const x of [-17, 23]) expect(Math.abs(new THREE.Vector3(x, 1, 2).project(camera).x)).toBeLessThan(1);
  });

  test("a new projection keeps the second fit, unless the view was taken hold of after it", async () => {
    const wide: Asked = { box: [40, 2, 2], covered: NOTHING_COVERED };
    await open(wide);
    await atOnce({ ...wide, isFlat: true, fit: 1 });
    await play(64);
    const flatHome = pose();
    await atOnce({ ...wide, fit: 2 });
    await ask({ ...wide, fit: 3, isFlat: true });
    await play(700);
    expectPose(flatHome);

    await ask({ ...wide, fit: 3 });
    await play(64);
    await scene!.render(<Glided {...wide} fit={4} />);
    await ask({ ...wide, fit: 4, isFlat: true });
    turnByDrag(controls.current!, 200, 0, 900);
    const dragged = pose();
    await play(700);
    expectPose(dragged);
  });

  test("a turn to a label goes on in a new projection, and ends there when another view is asked for", async () => {
    await open();
    const turn = orbitTurn(scene!.state.camera, controls.current!.target, (eye) => eye.x < -3);
    await ask({ isFlat: true });
    const { camera } = scene!.state;
    expect(turn.apply(camera, controls.current!, 0.3)).toBe(true);
    await scene!.render(<Glided isFlat view={LEFT} signal={1} />);
    expect(turn.apply(camera, controls.current!, 0.6)).toBe(false);
  });

  test("a turn to a label ends when another view is asked for", async () => {
    await open();
    const { camera } = scene!.state;
    const turn = orbitTurn(camera, controls.current!.target, (eye) => eye.x < -3);
    expect(turn.apply(camera, controls.current!, 0.3)).toBe(true);
    await scene!.render(<Glided view={LEFT} signal={1} />);
    await play(100);
    expect(turn.apply(camera, controls.current!, 0.6)).toBe(false);
    await play(700);
    expect(camera.getWorldDirection(new THREE.Vector3()).x).toBeCloseTo(-1, 6);
  });

  test("a new part is there at once, and so is every view when motion is reduced", async () => {
    await open();
    const home = pose();
    await scene!.render(<Glided view={TOP} signal={1} glides={false} />);
    const top = pose();
    expect(Math.hypot(...top.map((value, index) => value - home[index]!))).toBeGreaterThan(1);
    await scene!.render(<Glided view={TOP} signal={1} part="part-b" />);
    expectPose(home);
  });

  test("stops where it is when the user takes hold of it, and another view goes on from there", async () => {
    await open();
    await scene!.render(<Glided view={LEFT} signal={1} />);
    await play(150);
    const held = pose();
    takeCamera(scene!.state.camera);
    await play(500);
    expectPose(held);

    await scene!.render(<Glided view={TOP} signal={2} />);
    await play(150);
    turnByDrag(controls.current!, 30, 0, 900);
    const dragged = pose();
    await play(500);
    expectPose(dragged);
  });

  test.each<[string, Asked]>([
    ["the pictures of a report are taken", { isCapturing: true }],
    ["a card comes over the edge", { covered: { ...COVERED, left: 0 } }],
    ["the projection changes", { isFlat: true }]
  ])("is at its end before %s", async (_, change) => {
    await open();
    await scene!.render(<Glided view={LEFT} signal={1} />);
    await play(150);
    await scene!.render(<Glided view={LEFT} signal={1} {...change} />);
    await play(500);
    const direction = scene!.state.camera.getWorldDirection(new THREE.Vector3());
    expect(direction.x).toBeCloseTo(-1, 6);
  });

  test.each<[string, GizmoViewRequest | undefined]>([["home", undefined], ["the top", TOP], ["a side", LEFT]])("a drag from %s keeps the horizon level", async (_, view) => {
    await open({ glides: false });
    if (view) await scene!.render(<Glided glides={false} view={view} signal={1} />);
    for (const [x, y] of [[120, 0], [0, -200], [-300, 40], [50, 90]] as const) {
      turnByDrag(controls.current!, x, y, 900);
      expect(tilt()).toBeLessThan(1e-6);
    }
  });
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
