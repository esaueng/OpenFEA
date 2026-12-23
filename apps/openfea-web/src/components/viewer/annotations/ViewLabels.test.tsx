// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as THREE from "three";
import { afterEach, expect, test, vi } from "vitest";
import { createStore } from "../../../state/store";
import type { PlacedSceneLabel } from "./sceneLabels";
import { type LabelView, NO_LABELS, ViewLabels, ViewLabelTracker } from "./ViewLabels";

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

test("labels are text beside the part; one that is behind is a button that turns the part to it", () => {
  const turnTo = vi.fn();
  const frame = { x: 0, y: 0, width: 400, height: 300 };
  const load = placed({ label: { id: "load:a", name: "L1", text: "1,000 N × 1.35", tone: "load" }, title: "L1 1,000 N × 1.35" });
  const peak = placed({ label: { id: "peak", text: "Peak 146 MPa over the limit", tone: "over", peak: true }, behind: true });
  const store = createStore<LabelView>({ frame, labels: [load, peak], turnTo });
  render(<ViewLabels store={store} themeMode="dark" />);

  expect(screen.getByTitle("L1 1,000 N × 1.35").textContent).toBe(" L1 1,000 N × 1.35");
  expect(screen.getAllByRole("button")).toHaveLength(1);
  const button = screen.getByRole("button", { name: /^Peak 146 MPa over the limit\s*behind$/ });
  expect(button.title).toMatch(/far side/);
  button.focus();
  fireEvent.click(button);
  expect(turnTo).toHaveBeenCalledWith("peak");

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
  render(<ViewLabelTracker store={store} compact={false} playing={playing} interacting={false} reducedMotion={false} controlsRef={{ current: null }} />);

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
