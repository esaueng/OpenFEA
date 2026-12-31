// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as THREE from "three";
import { afterEach, expect, test, vi } from "vitest";
import { createStore } from "../../../state/store";
import type { PlacedSceneLabel } from "./sceneLabels";
import { type LabelView, NO_LABELS, obstaclesIn, targetsReachingIn, ViewLabels, ViewLabelTracker } from "./ViewLabels";

const fiber = vi.hoisted(() => ({ view: {} as Record<string, unknown>, afterFrame: () => {} }));
vi.mock("@react-three/fiber", () => ({
  useThree: () => fiber.view,
  useFrame: () => {},
  addAfterEffect: (afterFrame: () => void) => { fiber.afterFrame = afterFrame; return () => {}; }
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const placed = (patch: Partial<PlacedSceneLabel> & Pick<PlacedSceneLabel, "label">): PlacedSceneLabel => ({
  id: patch.label.id, x: 10, y: 20, width: 90, height: 22, place: { x: 200, y: 31 }, lineStart: { x: 100, y: 31 }, side: "left", shift: 0, behind: false, ...patch
});

test("a label is text beside the part; one that is behind is a button that turns the part to it, and one of a load opens the load", () => {
  const [turnTo, onOpenEntry] = [vi.fn(), vi.fn()];
  const frame = { x: 0, y: 0, width: 400, height: 300 };
  const load = placed({ label: { id: "load:a", name: "L1", text: "1,000 N × 1.35", tone: "load" }, title: "L1 1,000 N × 1.35" });
  const peak = placed({ label: { id: "peak", text: "Peak 146 MPa over the limit", tone: "over", peak: true }, behind: true });
  const probe = placed({ label: { id: "probe", text: "12 MPa" } });
  const store = createStore<LabelView>({ frame, labels: [load, peak, probe], turnTo });
  render(<ViewLabels store={store} themeMode="dark" onOpenEntry={onOpenEntry} />);

  expect(screen.getByText("12 MPa").closest("button")).toBeNull();
  expect(screen.getAllByRole("button")).toHaveLength(2);
  const arrow = screen.getByRole("button", { name: "L1 1,000 N × 1.35" });
  expect(arrow.title).toBe("Open L1 1,000 N × 1.35");
  fireEvent.click(arrow);
  expect(onOpenEntry).toHaveBeenCalledWith("load", "a");
  const button = screen.getByRole("button", { name: /^Peak 146 MPa over the limit\s*behind$/ });
  expect(button.title).toMatch(/far side/);
  button.focus();
  fireEvent.click(button);
  expect(turnTo).toHaveBeenCalledWith("peak");

  // In a narrow view only its title says it.
  act(() => store.update((view) => ({ ...view, labels: [load, { ...peak, isShort: true }] })));
  expect(screen.getByRole("button", { name: "Peak 146 MPa over the limit" }).title).toMatch(/far side/);

  // In sight again it keeps the focus of the person who pressed it.
  act(() => store.update((view) => ({ ...view, labels: [load, { ...peak, behind: false }] })));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Peak 146 MPa over the limit" }));
});

test.each([false, true])("a label says that it is behind while the view still turns, also while the part plays: %s", (playing) => {
  vi.useFakeTimers();
  const canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
  const part = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  part.userData.openfeaSectionClippable = true;
  const place = new THREE.Object3D();
  place.position.set(0, 0, 1);
  place.userData.openfeaLabel = { id: "load:a", name: "L1", text: "1,000 N", tone: "load" };
  const scene = new THREE.Scene().add(part, place);
  const camera = new THREE.PerspectiveCamera(50, 4 / 3, 0.1, 100);
  fiber.view = { camera, gl: { domElement: canvas }, invalidate: () => {}, scene };
  const store = createStore<LabelView>(NO_LABELS);
  render(<ViewLabelTracker store={store} playing={playing} interacting={false} reducedMotion={false} controlsRef={{ current: null }} box={{ current: null }} />);

  /** Half a turn, one frame each 16 ms without a rest. */
  const behindAt: number[] = [];
  for (let frame = 0; frame <= 60; frame += 1) {
    const angle = (frame / 60) * Math.PI;
    camera.position.set(8 * Math.sin(angle), 0, 8 * Math.cos(angle));
    camera.lookAt(0, 0, 0);
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    fiber.afterFrame();
    if (store.getState().labels[0]?.behind) behindAt.push(frame);
    vi.advanceTimersByTime(16);
  }
  // The face with the load goes out of sight a little before a quarter turn, at frame 28.
  expect(behindAt[0]).toBeGreaterThanOrEqual(27);
  expect(behindAt[0]).toBeLessThanOrEqual(28 + 14);
});

test("the box takes the place of its label, off the arrow", () => {
  const canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 900, 600);
  const part = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  part.userData.openfeaSectionClippable = true;
  const [label, arrow] = [new THREE.Object3D(), new THREE.Group()];
  label.position.set(0, 1, 1);
  label.userData.openfeaLabel = { id: "load:a", name: "L1", text: "1,000 N", tone: "load" };
  const ends = [new THREE.Vector3(0, 1, 1), new THREE.Vector3(0, 2.5, 1)];
  arrow.userData.openfeaArrow = ends;
  const scene = new THREE.Scene().add(part, label, arrow);
  const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 100);
  camera.position.set(0, 0, 10);
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  fiber.view = { camera, gl: { domElement: canvas }, invalidate: () => {}, scene };
  const box = document.createElement("div");
  box.dataset.label = "load:a";
  Object.defineProperties(box, { offsetWidth: { value: 365 }, offsetHeight: { value: 42 } });
  const store = createStore<LabelView>(NO_LABELS);
  render(<ViewLabelTracker store={store} playing={false} interacting={false} reducedMotion controlsRef={{ current: null }} box={{ current: box }} />);
  fiber.afterFrame();

  const { labels, box: spot } = store.getState();
  expect(labels.map(({ id }) => id)).toEqual(["load:a"]);
  expect(labels[0]).toMatchObject({ width: 365, height: 42, x: spot!.x, y: spot!.y });
  for (const end of ends) {
    const seen = end.clone().project(camera);
    const [x, y] = [(seen.x + 1) * 450, (1 - seen.y) * 300];
    expect(x > spot!.x && x < spot!.x + 365 && y > spot!.y && y < spot!.y + 42).toBe(false);
  }
});

test("in a wide window the label of a load shows when the pointer or the keyboard comes to it, and what was asked for stays", () => {
  const frame = { x: 0, y: 0, width: 400, height: 300 };
  const load = placed({ label: { id: "load:a", name: "L1", text: "1,000 N", tone: "load" } });
  const peak = placed({ label: { id: "peak", text: "Peak 146 MPa", peak: true }, place: { x: 200, y: 250 }, x: 10, y: 240 });
  const probe = placed({ label: { id: "probe", text: "12 MPa" } });
  const store = createStore<LabelView>({ frame, labels: [load, peak, probe], turnTo: vi.fn() });
  const { container } = render(<ViewLabels store={store} themeMode="light" onOpenEntry={vi.fn()} onPointing />);
  const waiting = () => [...container.querySelectorAll(".view-label.waiting")].map(({ textContent }) => textContent!.trim());
  const pointAt = (clientX: number, clientY: number, buttons = 0) => fireEvent.pointerMove(container, { clientX, clientY, buttons });

  expect(waiting()).toEqual(["L1 1,000 N", "Peak 146 MPa"]);
  pointAt(210, 40);
  expect(waiting()).toEqual(["Peak 146 MPa"]);
  // On the way to the text it would go away again.
  pointAt(60, 30);
  expect(waiting()).toEqual(["Peak 146 MPa"]);
  // Not while the part is turned.
  pointAt(210, 245, 1);
  expect(waiting()).toEqual(["Peak 146 MPa"]);
  pointAt(390, 150);
  expect(waiting()).toHaveLength(2);
  act(() => screen.getByRole("button", { name: /^L1/ }).focus());
  expect(waiting()).toEqual(["Peak 146 MPa"]);
});

test("a card over the view from outside it is in the way of the labels", () => {
  const [app, shell, card] = [document.createElement("div"), document.createElement("div"), document.createElement("div")];
  app.className = "app-shell";
  card.dataset.overPart = "";
  card.getBoundingClientRect = () => new DOMRect(114, 214, 260, 200);
  app.appendChild(shell);
  app.appendChild(card);
  const canvas = new DOMRect(100, 200, 900, 600);
  expect(obstaclesIn(shell, canvas)).toEqual([{ x: 14, y: 14, width: 260, height: 200 }]);
  // Under the view it is not.
  card.getBoundingClientRect = () => new DOMRect(114, 800, 260, 200);
  expect(obstaclesIn(shell, canvas)).toEqual([]);
});

test("a notice over the viewer is in the way of the labels too", () => {
  const [area, shell, notice] = [document.createElement("div"), document.createElement("div"), document.createElement("div")];
  notice.className = "workspace-notice";
  notice.getBoundingClientRect = () => new DOMRect(110, 220, 300, 60);
  area.appendChild(shell);
  area.appendChild(notice);
  expect(obstaclesIn(shell, new DOMRect(100, 200, 900, 600))).toEqual([{ x: 10, y: 20, width: 300, height: 60 }]);
});

test("a button of the scale above a small view keeps labels off what its target covers of the view", () => {
  const shell = document.createElement("div");
  shell.innerHTML = '<div class="legend-band"><button></button></div>';
  // As on a small phone: the canvas begins 2 px under the button, whose target reaches 11 px down.
  shell.querySelector("button")!.getBoundingClientRect = () => new DOMRect(268, 196, 44, 18);
  const canvas = new DOMRect(0, 216, 360, 101);
  const inset = vi.spyOn(window, "getComputedStyle");
  const reach = (left: string, bottom: string) => inset.mockReturnValue({ left, bottom } as CSSStyleDeclaration);
  reach("-8px", "-11px");
  expect(targetsReachingIn(shell, canvas)).toEqual([{ x: 260, y: -20, width: 60, height: 29 }]);
  // Without a finger it ends above the view.
  reach("-2px", "-2px");
  expect(targetsReachingIn(shell, canvas)).toEqual([]);
  reach("auto", "auto");
  expect(targetsReachingIn(shell, canvas)).toEqual([]);
  inset.mockRestore();
});

test("on a touch screen only a label that can be pressed makes way for the target of the scale", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)", addEventListener: () => {}, removeEventListener: () => {} }));
  const shell = document.createElement("div");
  shell.className = "viewer-shell";
  shell.innerHTML = '<div class="legend-band"><button></button></div><div><canvas></canvas></div>';
  const canvas = shell.querySelector("canvas")!;
  canvas.getBoundingClientRect = () => new DOMRect(0, 216, 360, 160);
  shell.querySelector("button")!.getBoundingClientRect = () => new DOMRect(0, 196, 360, 18);
  const inset = vi.spyOn(window, "getComputedStyle").mockReturnValue({ left: "-8px", bottom: "-11px" } as CSSStyleDeclaration);
  const part = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2));
  part.userData.openfeaSectionClippable = true;
  const topOf = (label: PlacedSceneLabel["label"]) => {
    const place = new THREE.Object3D();
    place.position.set(1, 1.6, 1);
    place.userData.openfeaLabel = label;
    const scene = new THREE.Scene().add(part, place);
    const camera = new THREE.PerspectiveCamera(30, 360 / 160, 0.1, 100);
    camera.position.set(0, 0, 9);
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    fiber.view = { camera, gl: { domElement: canvas }, invalidate: () => {}, scene };
    const store = createStore<LabelView>(NO_LABELS);
    render(<ViewLabelTracker store={store} playing={false} interacting={false} reducedMotion controlsRef={{ current: null }} box={{ current: null }} />);
    fiber.afterFrame();
    cleanup();
    return store.getState().labels.map(({ y }) => y);
  };
  const [text] = topOf({ id: "peak", text: "Peak 146 MPa", peak: true });
  const [button] = topOf({ id: "load:a", name: "L1", text: "1,000 N", tone: "load" });
  // The target ends 9 px down.
  expect(text).toBeLessThan(9);
  expect(button).toBeGreaterThan(9);
  inset.mockRestore();
  vi.unstubAllGlobals();
});
