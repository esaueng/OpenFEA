// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import * as THREE from "three";
import { afterEach, expect, test, vi } from "vitest";
import type { ShownComparison } from "../../state/readComparison";
import type { PictureSet } from "../viewer/capture/reportCapture";
import { ComparedScene } from "./ComparedScene";
import type { ComparedView } from "./comparedView";

const scene = vi.hoisted(() => ({ labelsWithin: [] as Array<(work: () => unknown) => unknown>, drawing: () => undefined as void, render: vi.fn() }));
vi.mock("@react-three/drei", () => ({ OrbitControls: () => null, useBounds: () => ({ refresh: () => ({ getSize: () => ({ box: new THREE.Box3() }) }) }) }));
vi.mock("@react-three/fiber", () => {
  const camera = new THREE.PerspectiveCamera();
  const state = { gl: { render: scene.render, domElement: { width: 400, height: 300 } }, scene: {}, camera, invalidate: () => undefined, size: { width: 800, height: 600 } };
  return { useFrame: (draw: () => void, priority: number) => { if (priority > 0) scene.drawing = draw; }, useThree: () => state };
});
vi.mock("../viewer/camera/CameraControllers", () => ({ ShiftPanControls: () => null }));
vi.mock("../viewer/annotations/ViewLabels", () => ({ ViewLabelTracker: ({ within }: { within: (work: () => unknown) => unknown }) => {
  scene.labelsWithin.push(within);
  return null;
} }));

afterEach(() => {
  cleanup();
  scene.render.mockClear();
});

test("a word from before a change does not hide the picture that is there now", () => {
  const own = { current: new THREE.Group() };
  const picture = { fields: [], data: { surfaceMesh: { id: "surface", nodes: [], triangles: [] } } };
  const compared = (leftPicture: object | null) => ({ alone: null, own: "right", shown: { mode: "stress", left: { picture: leftPicture }, right: { picture } } as unknown as ShownComparison }) satisfies ComparedView;
  const show = (view: ComparedView) => (
    <ComparedScene compared={view} own={own} copy={document.createElement("canvas")} labels={{} as never} pictures={createRef<PictureSet>()} controlsRef={{ current: null }} footprintOf={() => ({ scale: 1, position: [0, 0, 0] })} view={{ stressExaggeration: 1, showDeformed: false }} isNarrow={false} isCompact={false} hasViewCube isTurning={false} reducedMotion onInteractionChange={() => undefined} />
  );
  const page = render(show(compared(picture)));
  expect(own.current.visible).toBe(false);
  const [within] = scene.labelsWithin;

  // The left picture is gone, so the scene shows the right one.
  page.rerender(show(compared(null)));
  expect(own.current.visible).toBe(true);
  expect(within!(() => own.current.visible)).toBe(true);
  expect(own.current.visible).toBe(true);
});

// The cube draws the scene under itself, and a phone has none.
test.each([[true, true, 0], [false, true, 1], [true, false, 1], [false, false, 2]])("draws each picture once, on one place %s, with the view cube %s", (isNarrow, hasViewCube, times) => {
  const own = { current: new THREE.Group() };
  const picture = { fields: [], data: { surfaceMesh: { id: "surface", nodes: [], triangles: [] } } };
  const compared = { alone: null, own: "left", shown: { mode: "stress", left: { picture }, right: { picture } } as unknown as ShownComparison } satisfies ComparedView;
  const copy = document.createElement("canvas");
  const drawImage = vi.fn();
  vi.spyOn(copy, "getContext").mockReturnValue({ drawImage } as never);
  const drawn: boolean[] = [];
  scene.render.mockImplementation(() => drawn.push(own.current.visible));
  render(<ComparedScene compared={compared} own={own} copy={copy} labels={{} as never} pictures={createRef<PictureSet>()} controlsRef={{ current: null }} footprintOf={() => ({ scale: 1, position: [0, 0, 0] })} view={{ stressExaggeration: 1, showDeformed: false }} isNarrow={isNarrow} isCompact={false} hasViewCube={hasViewCube} isTurning={false} reducedMotion onInteractionChange={() => undefined} />);
  scene.drawing();
  expect(drawn).toHaveLength(times);
  expect(drawImage).toHaveBeenCalledTimes(isNarrow ? 0 : 1);
  // The canvas of the scene ends with the left picture.
  if (!hasViewCube) expect(drawn.at(-1)).toBe(true);
});
