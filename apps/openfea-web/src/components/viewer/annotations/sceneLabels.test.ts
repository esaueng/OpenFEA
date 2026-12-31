import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { PAPER_COLORS, SCENE_COLORS } from "../sceneColors";
import { drawnOutline, labelsOf, labelsOnScreen, paintLabels, type SceneLabel, sightOf } from "./sceneLabels";

/** WCAG contrast ratio of two hex colours. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const { r, g, b: blue } = new THREE.Color(hex);
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const [low, high] = [luminance(a), luminance(b)].sort((left, right) => left - right) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

describe("scene label colours", () => {
  // They are also drawn into pictures, where no DOM contrast check can reach them.
  test.each(["dark", "light"] as const)("read on the ground of the view in the %s theme", (themeMode) => {
    const { ground, load, text } = SCENE_COLORS[themeMode];
    expect(contrast(text, ground)).toBeGreaterThan(7);
    expect(contrast(load, ground)).toBeGreaterThan(4.5);
  });

  test("read on paper", () => {
    expect(contrast(PAPER_COLORS.text, PAPER_COLORS.ground)).toBeGreaterThan(7);
    expect(contrast(PAPER_COLORS.load, PAPER_COLORS.ground)).toBeGreaterThan(7);
  });
});

const WIDE = { width: 800, height: 600 };

/** A cube of side 2 seen from +Z, with the places of labels around it. */
function cubeWith(places: Array<{ at: [number, number, number]; label: SceneLabel }>, viewport = WIDE) {
  const scene = new THREE.Scene();
  const part = new THREE.Group();
  part.userData.openfeaSectionClippable = true;
  part.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial()));
  scene.add(part);
  for (const { at, label } of places) {
    const place = new THREE.Object3D();
    place.position.set(...at);
    place.userData.openfeaLabel = label;
    scene.add(place);
  }
  const camera = new THREE.PerspectiveCamera(45, viewport.width / viewport.height, 0.1, 100);
  camera.position.set(0, 0, 10);
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  const shown = (widest?: number) => {
    const labels = labelsOf(scene);
    return labelsOnScreen(labels, sightOf(labels, scene, camera), camera, viewport, widest);
  };
  return { scene, camera, shown };
}

test("a crowded view keeps the value that was asked for, and shortens the other labels", () => {
  const places = Array.from({ length: 40 }, (_, index) => ({ at: [0, 0, 1] as [number, number, number], label: { id: `load:${index}`, name: `L${index + 1}`, text: "500 N" } as SceneLabel }));
  const { shown } = cubeWith([...places, { at: [0, 0, 1], label: { id: "probe:1", name: "P1", text: "0.239 MPa", asked: true } }]);
  expect(shown().filter(({ label }) => label.text).map(({ id }) => id)).toEqual(["probe:1"]);
});

describe("the place of a label", () => {
  test("is where the camera sees it, and behind when the part hides it", () => {
    const { shown } = cubeWith([
      { at: [0, 0, 1], label: { id: "front", text: "Front" } },
      { at: [0, 0, -1], label: { id: "back", text: "Back" } },
      { at: [0, 0, 0], label: { id: "payload", text: "Inside", inside: true } },
      { at: [0, 40, 0], label: { id: "outside", text: "Outside the picture" } }
    ]);
    expect(shown().map(({ id, behind, place }) => [id, behind, Math.round(place.x), Math.round(place.y)])).toEqual([["front", false, 400, 300], ["back", true, 400, 300], ["payload", false, 400, 300]]);
  });

  test("is the end that is in sight when a label has several, and that end as long as it can be seen", () => {
    const label = { id: "support", name: "FS 1" };
    const { scene, camera, shown } = cubeWith([{ at: [0, 0, -1], label }, { at: [0.5, 0, 1], label }, { at: [-0.5, 0, 1], label }]);
    expect(shown()).toHaveLength(1);
    expect(shown()[0]!.behind).toBe(false);
    expect(sightOf(labelsOf(scene), scene, camera, new Map([["support", { end: 2, behind: false }]])).get("support")!.end).toBe(2);
    expect(sightOf(labelsOf(scene), scene, camera, new Map([["support", { end: 0, behind: true }]])).get("support")!.end).not.toBe(0);
  });

  test("gives up the word for the far side before a part of its value, in a narrow view", () => {
    const places = [{ at: [0, 0, -1] as [number, number, number], label: { id: "peak", text: "Highest 13.52 MPa", peak: true } }];
    expect(cubeWith(places).shown(60)[0]).toMatchObject({ behind: true, isShort: false, width: 60 });
    const { shown } = cubeWith(places, { width: 184, height: 220 });
    const [whole] = shown();
    expect(whole).toMatchObject({ behind: true, isShort: false });
    const [narrow] = shown(whole!.width - 1);
    expect(narrow).toMatchObject({ behind: true, isShort: true, title: undefined });
    expect(narrow!.width).toBeLessThan(whole!.width - 1);
    expect(shown(narrow!.width - 1)[0]).toMatchObject({ isShort: true, title: "Highest 13.52 MPa", width: narrow!.width - 1 });
  });

  test("keeps only its name in a crowded view, with the whole text in the title", () => {
    const loads = (count: number) => Array.from({ length: count }, (_, index) => ({ at: [0, 0, 1] as [number, number, number], label: { id: `load:${index}`, name: `L${index + 1}`, text: "1,000 N" } }));
    expect(cubeWith(loads(8)).shown()[0]).toMatchObject({ label: { text: "1,000 N" }, title: undefined });
    expect(cubeWith(loads(60)).shown()[0]).toMatchObject({ label: { name: "L1", text: undefined }, title: "L1 1,000 N" });
  });

  test("has the outline of all that is drawn to stay clear of", () => {
    const { scene, camera } = cubeWith([]);
    const reach = () => Math.max(...drawnOutline(scene, camera, WIDE).map(({ x }) => x));
    const part = reach();
    const arrow = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 0.1), new THREE.MeshBasicMaterial());
    arrow.position.x = 2;
    scene.add(arrow);
    scene.updateMatrixWorld(true);
    expect(reach()).toBeGreaterThan(part);
    arrow.userData.openfeaCaptureExclude = true;
    expect(reach()).toBe(part);
  });
});

test("a picture gets the texts the view shows", () => {
  const written: string[] = [];
  const context = new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) => target[key] ?? (key === "measureText" ? () => ({ width: 10 }) : key === "fillText" ? (text: string) => written.push(text) : () => {}),
    set: (target, key: string, value) => { target[key] = value; return true; }
  }) as unknown as CanvasRenderingContext2D;
  const box = { x: 0, y: 0, width: 90, height: 22, side: "left" as const, shift: 0, lineStart: { x: 90, y: 11 }, place: { x: 120, y: 11 } };
  paintLabels(context, [{ ...box, id: "load:a", label: { id: "load:a", name: "L1", text: "1,000 N × 1.35", tone: "load" }, behind: true }], SCENE_COLORS.light);
  expect(written).toEqual(["L1", "1,000 N × 1.35", "behind"]);
});
