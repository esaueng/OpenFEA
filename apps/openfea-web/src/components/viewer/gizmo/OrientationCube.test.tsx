// @vitest-environment happy-dom
import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { OrientationCube, type TurnCube } from "./OrientationCube";

const captures: Element[] = [];
beforeEach(() => {
  Element.prototype.setPointerCapture = function capture() { captures.push(this); };
});
afterEach(() => {
  cleanup();
  captures.length = 0;
  vi.useRealTimers();
});

function show() {
  const turn = createRef<TurnCube>();
  const calls = { onSelectView: vi.fn(), onDrag: vi.fn(), onDragging: vi.fn() };
  const page = render(<OrientationCube turn={turn} {...calls} />);
  const lookFrom = (x: number, y: number, z: number) => act(() => {
    const camera = new THREE.PerspectiveCamera();
    camera.up.set(0, 0, 1);
    camera.position.set(x, y, z);
    camera.lookAt(0, 0, 0);
    turn.current!(camera.quaternion);
  });
  lookFrom(1, 1, 1);
  return { ...page, ...calls, lookFrom };
}
const facet = (name: string) => [...document.querySelectorAll<SVGElement>(".cube-target")]
  .find((target) => target.getAttribute("aria-label") === `Look from the ${name}` && (target.parentNode as SVGElement).style.display !== "none")!;
const stops = () => [...document.querySelectorAll(".cube-target[tabindex='0']")].map((target) => target.getAttribute("aria-label"));
/** The event of this environment has no place and no pointer. */
function point(type: "pointerDown" | "pointerMove" | "pointerUp", target: Element, clientX: number, clientY: number, more = {}) {
  const event = createEvent[type](target);
  Object.defineProperties(event, Object.fromEntries(Object.entries({ button: 0, isPrimary: true, pointerId: 7, clientX, clientY, ...more }).map(([key, value]) => [key, { value }])));
  fireEvent(target, event);
}

test("a press on a side or a corner asks for the view from there, and one on the side that is seen straight on for the one behind it", () => {
  const { onSelectView, lookFrom } = show();
  fireEvent.click(facet("left"));
  expect(onSelectView).toHaveBeenLastCalledWith({ direction: [1, 0, 0], up: [0, 0, 1] });
  fireEvent.click(facet("top front left corner"));
  expect(onSelectView).toHaveBeenLastCalledWith({ direction: [1, 1, 1], up: undefined });

  lookFrom(5, 0, 0);
  expect(facet("left")).toBeUndefined();
  fireEvent.click(facet("right"));
  expect(onSelectView).toHaveBeenLastCalledWith({ direction: [-1, 0, 0], up: [0, 0, 1] });
});

test("a drag turns the view and is no press, also when its facet turns away, and a press may waver", () => {
  vi.useFakeTimers();
  const { onSelectView, onDrag, onDragging, container } = show();
  const cube = container.querySelector("svg")!;
  const front = facet("front");
  point("pointerDown", front, 100, 100);
  point("pointerMove", front, 102, 101);
  expect(onDragging).not.toHaveBeenCalled();
  point("pointerMove", front, 110, 105);
  point("pointerMove", cube, 112, 100);
  expect(onDrag.mock.calls).toEqual([[10, 5], [2, -5]]);
  expect(captures).toEqual([front, cube]);
  // The facet gives the pointer to the cube, which does not end the drag.
  fireEvent.lostPointerCapture(front);
  expect(onDragging.mock.calls).toEqual([[true]]);
  point("pointerUp", cube, 112, 100);
  fireEvent.click(front);
  expect(onDragging.mock.calls).toEqual([[true], [false]]);
  expect(onSelectView).not.toHaveBeenCalled();

  vi.runAllTimers();
  // As from a screen reader, without a pointer.
  fireEvent.click(front);
  expect(onSelectView).toHaveBeenCalledTimes(1);
});

test("a second finger neither turns the view nor ends the drag of the first", () => {
  const { onDrag, onDragging, container } = show();
  const cube = container.querySelector("svg")!;
  const second = { isPrimary: false, pointerId: 8 };
  point("pointerDown", facet("front"), 100, 100);
  point("pointerMove", facet("front"), 110, 100);
  point("pointerDown", facet("left"), 60, 100, second);
  point("pointerMove", facet("left"), 80, 100, second);
  point("pointerUp", facet("left"), 80, 100, second);
  point("pointerMove", cube, 120, 100);
  expect(onDrag.mock.calls).toEqual([[10, 0], [10, 0]]);
  expect(onDragging.mock.calls).toEqual([[true]]);
});

test("the letter of an axis leads to the side at its end, and is gone when the axis points at the camera", () => {
  const { container, onSelectView, lookFrom } = show();
  const letters = [...container.querySelectorAll<SVGCircleElement>(".cube-letter")];
  letters.forEach((letter) => fireEvent.click(letter));
  expect(onSelectView.mock.calls.map(([{ direction }]) => direction)).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  lookFrom(5, 0, 0);
  expect(letters.map(({ style }) => style.display)).toEqual(["none", "", ""]);
});

test("another button or a second finger does not turn the view", () => {
  const { onDrag } = show();
  for (const more of [{ button: 2 }, { isPrimary: false }]) {
    point("pointerDown", facet("front"), 100, 100, more);
    point("pointerMove", facet("front"), 150, 100, more);
  }
  expect(onDrag).not.toHaveBeenCalled();
});

test("a drag ends when the cube goes away", () => {
  const { onDragging, unmount } = show();
  point("pointerDown", facet("front"), 100, 100);
  point("pointerMove", facet("front"), 150, 100);
  unmount();
  expect(onDragging.mock.calls).toEqual([[true], [false]]);
});

test("the keyboard comes to one facet, goes on with the arrow keys and looks from there with Enter or Space", () => {
  const { onSelectView, lookFrom } = show();
  expect(screen.getByRole("toolbar", { name: "View cube" })).toBeTruthy();
  expect(stops()).toEqual(["Look from the front"]);
  act(() => facet("front").focus());
  fireEvent.keyDown(facet("front"), { key: "ArrowUp" });
  fireEvent.keyDown(facet("top front right corner"), { key: "ArrowLeft" });
  expect(document.activeElement).toBe(facet("top"));
  expect(stops()).toEqual(["Look from the top"]);
  fireEvent.keyDown(facet("top"), { key: "Enter" });
  expect(onSelectView).toHaveBeenLastCalledWith({ direction: [0, 0, 1], up: [-1, 0, 0] });
  fireEvent.keyDown(facet("top"), { key: " " });
  expect(onSelectView).toHaveBeenCalledTimes(2);

  // From below the top is out of sight, and the focus with it if nothing took it.
  lookFrom(1, 5, -1);
  expect(document.activeElement).toBe(facet("front"));
  expect(stops()).toEqual(["Look from the front"]);
});
