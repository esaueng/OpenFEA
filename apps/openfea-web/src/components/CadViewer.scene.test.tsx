import { readFileSync } from "node:fs";
import type { ResultField } from "@openfea/schema";
import { bracketDisplayModel } from "@openfea/samples";
import type { CanvasProps } from "@react-three/fiber";
import { Children, type ComponentProps, isValidElement, type ReactElement, type ReactNode, useContext } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as THREE from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { BEAM_PAYLOAD, BLOCK_SAMPLE_DIMENSIONS, BLOCK_SAMPLE_FACES, PAYLOAD_FACE_ID } from "../blockSampleGeometry";
import { BRACKET_DISPLAY_FACES } from "../bracketDisplayGeometry";
import { modelToViewerMatrix } from "../modelOrientation";
import type { SolverSurfaceMesh } from "../projectFile";
import { peekStepFaceRegistryForBase64 } from "../stepFaces";
import { stepPreviewFromBase64 } from "../stepPreview";
import { CadViewer } from "./CadViewer";
import { BoundsCameraReset } from "./viewer/camera/CameraControllers";
import { labelsOf } from "./viewer/annotations/sceneLabels";
import { warmStepFaceRegistry } from "./viewer/picking/stepPicking";
import { ResultSurfaceMesh } from "./viewer/results/ResultSurfaceMesh";
import { OpenSectionLabel, SectionClippingController } from "./viewer/section/sectionClipping";
import { SCENE_COLORS } from "./viewer/sceneColors";
import { mountScene, type TestScene } from "./viewer/sceneTestHarness";
import { SceneThemeContext } from "./viewer/viewerContexts";

const canvas = vi.hoisted(() => ({ children: undefined as unknown, onPointerMissed: undefined as ((event: MouseEvent) => void) | undefined, theme: "" }));
vi.mock("@react-three/fiber", async (original) => ({
  ...(await original<typeof import("@react-three/fiber")>()),
  Canvas: (props: CanvasProps) => {
    canvas.children = props.children;
    canvas.onPointerMissed = props.onPointerMissed;
    canvas.theme = useContext(SceneThemeContext);
    return null;
  }
}));
// Glyph layout runs in a web worker, and the view cube draws in its own overlay scene.
vi.mock("./SceneLabelText", () => ({ SceneLabelText: () => null }));
vi.mock("./viewer/gizmo/ViewCube", () => ({ CleanAxisGizmo: () => null }));
vi.mock("./viewer/Html", () => ({ Html: () => null }));
// The scene is made without effects, so a STEP part has to hand over its faces at once.
vi.mock("./panels/useStepFaceRegistry", async () => {
  const { peekStepFaceRegistryForBase64: peek } = await import("../stepFaces");
  return { useStepFaceRegistry: ({ nativeCad }: Props["displayModel"]) => peek(nativeCad?.contentBase64 ?? "") ?? null };
});
vi.mock("occt-import-js/dist/occt-import-js.wasm?url", async () => ({ default: (await import("node:module")).createRequire(import.meta.url).resolve("occt-import-js/dist/occt-import-js.wasm") }));

type Props = ComponentProps<typeof CadViewer>;
const noop = () => {};
/** The built-in cantilever, without the project around it. */
const cantileverDisplayModel: Props["displayModel"] = {
  id: "display-cantilever", name: "Cantilever", bodyCount: 1, dimensions: { x: 180, y: 24, z: 24, units: "mm" }, faces: []
};
const base: Props = {
  displayModel: bracketDisplayModel, activeStep: "model", selectedFaceId: null, payloadObjectSelectionMode: false, selectedPayloadObject: null,
  onViewerMiss: noop, onSelectFace: noop, onOpenEntry: noop, viewMode: "model", resultMode: "stress", showDeformed: false, resultPlaybackPlaying: false, showDimensions: false,
  sectionPlane: { enabled: false, axis: "x", offset: 0.5, flipped: false }, stressExaggeration: 1, resultFields: [], unitSystem: "SI", themeMode: "dark",
  fitSignal: 0, viewAxis: null, viewAxisSignal: 0, loadMarkers: [], supportMarkers: [], printLayerOrientation: null
};

/** The scene CadViewer hands to its canvas. */
function sceneFor(props: Partial<Props>): ReactNode {
  renderToStaticMarkup(<CadViewer {...base} {...props} />);
  return canvas.children as ReactNode;
}

/** The cantilever's solved surface in solver metres, Z up: 180 x 24 x 24 mm. */
const [length, width, height] = [0.18, 0.024, 0.024];
const surfaceMesh: SolverSurfaceMesh = {
  id: "surface",
  nodes: [[0, 0, 0], [length, 0, 0], [length, width, 0], [0, width, 0], [0, 0, height], [length, 0, height], [length, width, height], [0, width, height]],
  triangles: [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]],
  nodeMap: [0, 1, 2, 3, 4, 5, 6, 7],
  coordinateSpace: "solver"
};
const resultFields: ResultField[] = [{
  id: "stress", runId: "run", type: "stress", location: "node", surfaceMeshRef: surfaceMesh.id, units: "MPa", values: [0, 1, 2, 3, 4, 5, 6, 7], min: 0, max: 7
}];

function findElement<P>(node: ReactNode, type: (props: P) => ReactNode): ReactElement<P> | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode }>(child)) continue;
    if (child.type === type) return child as unknown as ReactElement<P>;
    const nested = findElement(child.props.children, type);
    if (nested) return nested;
  }
  return undefined;
}

let scene: TestScene | undefined;
afterEach(async () => {
  await scene?.unmount();
  scene = undefined;
});

function worldBounds(match: (object: THREE.Object3D) => boolean): THREE.Box3 {
  const box = new THREE.Box3();
  scene!.state.scene.updateMatrixWorld(true);
  scene!.state.scene.traverse((object) => {
    if (match(object)) box.expandByObject(object);
  });
  return box;
}
const results = { activeStep: "results", viewMode: "results", resultsEligible: true, displayModel: cantileverDisplayModel, surfaceMesh, resultFields } as const;

/** Of the part and what belongs to it. The stage of a wide window is around it. */
const isDrawn = (object: THREE.Object3D) => {
  if (object.parent?.name === "stage") return false;
  const material = (object as THREE.Mesh).material as THREE.Material | undefined;
  let shown = Boolean((object as THREE.Mesh).isMesh && material?.visible);
  object.traverseAncestors(({ visible }) => { shown &&= visible; });
  return shown && object.visible;
};
const isResult = (object: THREE.Object3D) => object instanceof ResultSurfaceMesh;

function expectSameBox(actual: THREE.Box3, expected: THREE.Box3) {
  const tolerance = expected.getSize(new THREE.Vector3()).length() * 0.01;
  expect(actual.min.distanceTo(expected.min)).toBeLessThan(tolerance);
  expect(actual.max.distanceTo(expected.max)).toBeLessThan(tolerance);
}

describe("viewer scene", () => {
  test("draws results where the part stands: same place, size and way up", async () => {
    scene = await mountScene(sceneFor({ displayModel: cantileverDisplayModel }));
    const part = worldBounds(isDrawn);
    expect(part.isEmpty()).toBe(false);

    await scene.render(sceneFor(results));
    expectSameBox(worldBounds(isResult), part);
    // Only the solved surface is drawn; the display solid would hide or shimmer through it.
    expectSameBox(worldBounds(isDrawn), part);
    expect(worldBounds((object) => isDrawn(object) && !isResult(object)).isEmpty()).toBe(true);
  });

  test("tells that a view is ready once its scene is built, which is what a picture waits for", async () => {
    const drawnWhenReady: Array<[string, boolean]> = [];
    const onViewReady = (viewMode: string) => drawnWhenReady.push([viewMode, scene ? !worldBounds(isResult).isEmpty() : false]);
    scene = await mountScene(sceneFor({ displayModel: cantileverDisplayModel, onViewReady }));
    await scene.render(sceneFor({ ...results, onViewReady }));
    expect(drawnWhenReady).toEqual([["model", false], ["results", true]]);
  });

  test("asks for a new view only when the part changes or the user does", () => {
    const fitRequest = (props: Partial<Props>) => {
      const { contentFitKey, signal, viewAxisSignal } = findElement(sceneFor({ displayModel: cantileverDisplayModel, ...props }), BoundsCameraReset)!.props;
      return [contentFitKey, signal, viewAxisSignal].join("|");
    };
    const setup = fitRequest({});
    for (const props of [
      { activeStep: "supports" }, { activeStep: "loads" }, { activeStep: "mesh", viewMode: "mesh", meshPreviewSurface: surfaceMesh }, results,
      { ...results, resultMode: "displacement" }, { ...results, resultPlaybackPlaying: true }, { ...results, showDeformed: true, stressExaggeration: 2 },
      { projectionMode: "orthographic" }, { themeMode: "light" }
    ] as const) expect(fitRequest(props), JSON.stringify(Object.keys(props))).toBe(setup);

    expect(fitRequest({ fitSignal: 1 })).not.toBe(setup);
    expect(fitRequest({ displayModel: bracketDisplayModel })).not.toBe(setup);
  });

  test("shows the whole part in the figures of a report, whatever section cut is open", () => {
    const cut = { ...results, sectionPlane: { ...base.sectionPlane, enabled: true } };
    const shown = (props: Partial<Props>) => {
      const node = sceneFor(props);
      return [findElement(node, SectionClippingController)!.props.state.enabled, findElement(node, OpenSectionLabel) !== undefined];
    };
    expect(shown(cut)).toEqual([true, true]);
    expect(shown({ ...cut, captureBusy: true })).toEqual([false, false]);
  });

  test("draws the figures of a report for white paper, whatever theme is open", () => {
    const theme = (props: Partial<Props>) => {
      void sceneFor(props);
      return canvas.theme;
    };
    expect(theme({ themeMode: "dark" })).toBe("dark");
    expect(theme({ themeMode: "dark", captureBusy: true })).toBe("light");
  });

  test("paints a body in the colour of loads only while it is picked as one", async () => {
    const facet = "facet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\n";
    const uploaded: Props["displayModel"] = {
      id: "display-uploaded", name: "Bar", bodyCount: 1, faces: [],
      visualMesh: { format: "stl", filename: "bar.stl", contentBase64: btoa(`solid bar\n${facet}endsolid bar\n`) }
    };
    const bodyColor = async (props: Partial<Props>) => {
      const node = sceneFor({ displayModel: uploaded, ...props });
      if (scene) await scene.render(node);
      else scene = await mountScene(node);
      const body = scene.state.scene.getObjectsByProperty("type", "Mesh").find((object) => object.userData.openfeaObjectId === "uploaded-stl-object") as THREE.Mesh;
      return `#${(body.material as THREE.MeshStandardMaterial).color.getHexString()}`;
    };
    expect(await bodyColor({ activeStep: "material", highlightedBodyId: "uploaded-stl-object" })).toBe(SCENE_COLORS.dark.muted);
    const payload = { id: "uploaded-stl-object", label: "Bar", center: [0, 0, 0] as [number, number, number] };
    expect(await bodyColor({ activeStep: "loads", payloadObjectSelectionMode: true, selectedPayloadObject: payload })).toBe(SCENE_COLORS.dark.load);
  });

  test("picks the clicked face in every section, also in Results while there is none", async () => {
    const top = bracketDisplayModel.faces.find((face) => face.id === "face-load-top")!;
    const onSelectFace = vi.fn<Props["onSelectFace"]>();
    const picks = async (props: Partial<Props>, button?: 2) => {
      onSelectFace.mockClear();
      const node = sceneFor({ onSelectFace, ...props });
      if (scene) await scene.render(node);
      else scene = await mountScene(node);
      await scene.frame();
      const target = new THREE.Vector3(...top.center).applyMatrix4(modelToViewerMatrix(bracketDisplayModel));
      scene.state.camera.lookAt(target);
      await scene.click(target, { button });
      return onSelectFace.mock.calls.map(([face, , , pick]) => [face.id, pick?.card !== null]);
    };
    for (const activeStep of ["model", "material", "supports", "loads", "mesh", "run", "goal", "results"] as const) expect(await picks({ activeStep }), activeStep).toEqual([[top.id, true]]);
    // The element mesh covers the solid.
    expect(await picks({ activeStep: "mesh", viewMode: "mesh", meshPreviewSurface: surfaceMesh })).toEqual([[top.id, true]]);
    // A side of a connection is chosen by the click itself.
    expect(await picks({ activeStep: "connections" })).toEqual([[top.id, false]]);
    expect(await picks({ activeStep: "connections" }, 2)).toEqual([[top.id, true]]);
  });

  test("a click on an arrow or a support mark opens its load or support, not the face behind it", async () => {
    const [onSelectFace, onOpenEntry] = [vi.fn(), vi.fn()];
    const face = (id: string) => bracketDisplayModel.faces.find((item) => item.id === id)!;
    const [loaded, held] = [face("face-load-top"), face("face-web-front")];
    scene = await mountScene(sceneFor({
      activeStep: "supports", displayModel: { ...bracketDisplayModel, faces: BRACKET_DISPLAY_FACES }, onSelectFace, onOpenEntry,
      loadMarkers: [{ id: "load-1", faceId: loaded.id, type: "force", value: 500, units: "N", direction: [0, -1, 0], directionLabel: "-Z", labelIndex: 0, stackIndex: 0 }],
      supportMarkers: [{ id: "support-1", faceId: held.id, faceIds: [held.id], type: "fixed", displayLabel: "FS 1", label: held.label, stackIndex: 0 }]
    }));
    await scene.frame();
    let cursor = "";
    const clicked = async (point: THREE.Vector3, from: THREE.Vector3) => {
      onOpenEntry.mockClear();
      scene!.state.camera.position.copy(from);
      scene!.state.camera.lookAt(point);
      cursor = await scene!.pointAt(point);
      await scene!.click(point);
      return onOpenEntry.mock.calls;
    };
    const place = (id: string) => labelsOf(scene!.state.scene).get(id)!.ends[0]!.getWorldPosition(new THREE.Vector3());
    // The label of an arrow stands at its tail.
    const arrow = place("load:load-1").add(new THREE.Vector3(0, 0, -0.1));
    expect(await clicked(arrow, arrow.clone().add(new THREE.Vector3(5, 0, 0.5)))).toEqual([["load", "load-1"]]);
    expect(cursor).toBe("pointer");
    const mark = place("support:support-1");
    expect(await clicked(mark, mark.clone().addScaledVector(new THREE.Vector3(...held.normal).transformDirection(modelToViewerMatrix(bracketDisplayModel)), 5))).toEqual([["support", "support-1"]]);
    expect(cursor).toBe("pointer");
    expect(onSelectFace).not.toHaveBeenCalled();
    // Below the part the arrow is behind it: the click picks a face, and the pointer promises nothing else.
    expect(await clicked(arrow, arrow.clone().add(new THREE.Vector3(0.1, 0.1, -5)))).toEqual([]);
    expect(cursor).toBe("");
    expect(onSelectFace).toHaveBeenCalledTimes(1);
  });

  test("a click on empty space is a miss; one on the part, or one that would add a face, is not", async () => {
    const onViewerMiss = vi.fn();
    scene = await mountScene(sceneFor({ activeStep: "supports", onViewerMiss }));
    scene.state.set({ onPointerMissed: canvas.onPointerMissed });
    const part = worldBounds(isDrawn).getCenter(new THREE.Vector3());
    const beside = part.clone().add(new THREE.Vector3(0, 4, 0));
    scene.state.camera.lookAt(part);
    await scene.click(beside, { ctrlKey: true });
    await scene.click(new THREE.Vector3(...bracketDisplayModel.faces.find((face) => face.id === "face-load-top")!.center).applyMatrix4(modelToViewerMatrix(bracketDisplayModel)));
    expect(onViewerMiss).not.toHaveBeenCalled();
    await scene.click(beside);
    expect(onViewerMiss).toHaveBeenCalledTimes(1);
  });

  test("a click in a section hits what is seen: no face that is cut away or behind the cut face, and beside both it is a miss", async () => {
    const [onSelectFace, onViewerMiss] = [vi.fn<Props["onSelectFace"]>(), vi.fn()];
    const clicked = async (point: THREE.Vector3, enabled: boolean) => {
      onSelectFace.mockClear();
      onViewerMiss.mockClear();
      const node = sceneFor({ activeStep: "supports", onSelectFace, onViewerMiss, sectionPlane: { ...base.sectionPlane, enabled } });
      if (scene) await scene.render(node);
      else scene = await mountScene(node);
      scene.state.set({ onPointerMissed: canvas.onPointerMissed });
      await scene.frame();
      scene.state.camera.lookAt(point);
      await scene.click(point);
      return { picked: onSelectFace.mock.calls.map(([face]) => face.id), missed: onViewerMiss.mock.calls.length };
    };
    // Both points are seen through the base of the bracket; the cut is at X = 0.4.
    const [throughCutFace, throughCutAway] = [new THREE.Vector3(0.3, 0, -0.2), new THREE.Vector3(1, 0, 0.3)];
    for (const point of [throughCutFace, throughCutAway]) expect(await clicked(point, false)).toEqual({ picked: ["face-base-bottom"], missed: 0 });
    expect(await clicked(throughCutFace, true)).toEqual({ picked: [], missed: 0 });
    expect(await clicked(throughCutAway, true)).toEqual({ picked: [], missed: 1 });
  });

  test("a click on a STEP part with a hole hits what is seen, with and without a section", async () => {
    // A block of 60 × 40 × 20 mm, drawn 2.4 × 1.6 × 0.8 around the origin, with a bore of 12 mm along Z.
    const contentBase64 = readFileSync(new URL("../../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step", import.meta.url)).toString("base64");
    await Promise.all([warmStepFaceRegistry(contentBase64), stepPreviewFromBase64(contentBase64, "#fff")]);
    const { faces, displayFaces } = peekStepFaceRegistryForBase64(contentBase64)!;
    const bore = faces.find(({ cylinder }) => cylinder?.interior)!;
    // Its opening lies over the one of the bore, as that of a counterbore does.
    const counterbore = { ...bore, faceId: "step-face-counterbore", cylinder: { ...bore.cylinder!, length: 22 } };
    faces.push(counterbore);
    const displayModel: Props["displayModel"] = {
      id: "display-uploaded", name: "Block", bodyCount: 1, nativeCad: { format: "step", filename: "block.step", contentBase64 },
      faces: [...displayFaces, { ...displayFaces.find(({ id }) => id === bore.faceId)!, id: counterbore.faceId }]
    };
    const [onSelectFace, onViewerMiss] = [vi.fn<Props["onSelectFace"]>(), vi.fn()];
    type Point = [number, number, number];
    const clicked = async (point: Point, from: Point, section: Partial<Props["sectionPlane"]> = {}) => {
      onSelectFace.mockClear();
      onViewerMiss.mockClear();
      const node = sceneFor({ displayModel, activeStep: "supports", holeWallPicking: true, onSelectFace, onViewerMiss, sectionPlane: { ...base.sectionPlane, ...section } });
      if (scene) await scene.render(node);
      else scene = await mountScene(node);
      await vi.waitFor(() => expect(worldBounds(isDrawn).isEmpty()).toBe(false));
      await scene.frame();
      scene.state.set({ onPointerMissed: canvas.onPointerMissed });
      scene.state.camera.position.set(...from);
      scene.state.camera.lookAt(...point);
      await scene.click(new THREE.Vector3(...point));
      return onSelectFace.mock.calls[0]?.[0].id ?? (onViewerMiss.mock.calls.length ? "miss" : "nothing");
    };
    const top = "step-face-2";
    const home: Point = [4.8, 4.8, 4.8];
    const alongY = { enabled: true, axis: "y" } as const;

    // The wall of the bore through the opening of the counterbore, also where the ray passes the edge between them.
    for (const z of [0.1, 0.32]) expect(await clicked([0, -0.24, z], [0, 1.5, 5]), `wall at ${z}`).toBe(bore.faceId);
    // Nothing of the part is seen straight through a hole: its opening stands for it while it is whole.
    const throughBore: [Point, Point] = [[0, -0.05, 0.4], [0, 0.3, 5]];
    expect(await clicked(...throughBore)).toBe(counterbore.faceId);
    expect(await clicked(...throughBore, alongY)).toBe("miss");
    // A pixel or two beside an edge of the block and beside the rim of the bore, on either side of each.
    const side = faces.find(({ surfaceType, avgNormal }) => surfaceType === "planar" && avgNormal[0] > 0.99)!.faceId;
    const onRim = 0.24 * Math.SQRT1_2;
    expect(await clicked([1.2, 0.3, 0.395], home)).toBe(side);
    expect(await clicked([1.195, 0.3, 0.4], home)).toBe(top);
    expect(await clicked([-onRim, -onRim, 0.395], home)).toBe(bore.faceId);
    expect(await clicked([onRim + 0.004, onRim + 0.004, 0.4], home)).toBe(top);
    // An edge of the half that is cut away, with nothing behind it.
    expect(await clicked([0.9, 0.8, 0.4], home)).toBe(top);
    expect(await clicked([0.9, 0.8, 0.4], home, alongY)).toBe("miss");
    // The cut face, also right beside the top of the block, and one that hides the openings of a bore that is whole.
    expect(await clicked([0.6, 0, 0.38], home, alongY)).toBe("nothing");
    expect(await clicked([0, 0, -0.4], [-4.8, 0, 3], { enabled: true, offset: 0.25, flipped: true })).toBe("nothing");
    expect(await clicked([0, -0.24, 0], home, alongY)).toBe(bore.faceId);
  });

  describe("on a result", () => {
    // The fixed end is at X = 0 of the solver, which is where the part starts in the display too.
    const held = { id: "face-end", label: "Fixed end", color: "#fff", center: [-1.9, 0.18, 0] as [number, number, number], normal: [-1, 0, 0] as [number, number, number], stressValue: 0, surfaceType: "planar" as const };
    const tip = { ...held, id: "face-tip", label: "Free end", center: [1.9, 0.18, 0] as [number, number, number], normal: [1, 0, 0] as [number, number, number] };
    const displayModel = { ...cantileverDisplayModel, faces: [held, tip] };
    const loadMarkers: Props["loadMarkers"] = [{ id: "a", faceId: tip.id, type: "force", value: 500, units: "N", direction: [0, 0, -1], directionLabel: "-Z", labelIndex: 0, stackIndex: 0, factor: 1.35 }];
    const supportMarkers: Props["supportMarkers"] = [{ id: "b", faceId: held.id, faceIds: [held.id], type: "fixed", displayLabel: "FS 1", label: held.label, stackIndex: 0 }];
    const onResult = { ...results, displayModel, loadMarkers, supportMarkers };
    /** The free end sinks by 1 mm. */
    const sinking: ResultField = {
      id: "displacement", runId: "run", type: "displacement", location: "node", surfaceMeshRef: surfaceMesh.id, units: "mm", min: 0, max: 1,
      values: surfaceMesh.nodes.map(([x]) => (x ? 1 : 0)), vectors: surfaceMesh.nodes.map(([x]) => [0, 0, x ? -1 : 0])
    };
    const labels = () => labelsOf(scene!.state.scene);
    const placeOf = (id: string) => labels().get(id)!.ends[0]!.getWorldPosition(new THREE.Vector3());

    test("the loads and supports stay, and nothing is drawn on the coloured faces", async () => {
      scene = await mountScene(sceneFor(onResult));
      await scene.frame();
      expect([...labels().values()].map(({ label }) => [label.name, label.text])).toEqual(expect.arrayContaining([["L1", "500 N × 1.35"], ["FS 1", undefined]]));
      const surface = worldBounds(isResult);
      const marks: THREE.Box3[] = [];
      scene.state.scene.traverse((object) => {
        if (isDrawn(object) && !isResult(object)) marks.push(new THREE.Box3().setFromObject(object));
      });
      expect(marks.length).toBeGreaterThan(0);
      // Every mark is outside the part, or the line along the rim of the held end, which is as flat as that face.
      for (const mark of marks) expect(mark.intersectsBox(surface.clone().expandByScalar(-0.02))).toBe(false);
    });

    test("the marks follow the bent shape", async () => {
      scene = await mountScene(sceneFor({ ...onResult, resultFields: [...resultFields, sinking] }));
      await scene.frame();
      const straight = { load: placeOf("load:a"), support: placeOf("support:b"), surface: worldBounds(isResult) };
      await scene.render(sceneFor({ ...onResult, resultFields: [...resultFields, sinking], showDeformed: true }));
      await scene.frame();
      const sunk = straight.surface.min.z - worldBounds(isResult).min.z;
      expect(sunk).toBeGreaterThan(0.05);
      expect(straight.load.z - placeOf("load:a").z).toBeCloseTo(sunk, 4);
      expect(placeOf("support:b").distanceTo(straight.support)).toBeLessThan(1e-6);
    });

    test("the pointer shows a mark that a click would open, not one behind the part", async () => {
      const [onSelectFace, onOpenEntry] = [vi.fn(), vi.fn()];
      const faces = BLOCK_SAMPLE_FACES.cantilever;
      const end = faces.find(({ normal }) => normal[0] === -1)!;
      scene = await mountScene(sceneFor({ ...onResult, displayModel: { ...cantileverDisplayModel, faces }, supportMarkers: [{ ...supportMarkers[0]!, faceId: end.id, faceIds: [end.id] }], activeStep: "loads", onSelectFace, onOpenEntry }));
      await scene.frame();
      // The ticks stand on the rim of the held end and point away from the bar.
      const mark = placeOf("support:b");
      const up = Math.sign(mark.z - worldBounds(isResult).getCenter(new THREE.Vector3()).z);
      mark.x -= 0.03;
      for (const [from, cursor] of [[new THREE.Vector3(1, 0.1, 5 * up), "pointer"], [new THREE.Vector3(5, 0.1, -3 * up), ""]] as const) {
        onOpenEntry.mockClear();
        scene.state.camera.position.copy(mark).add(from);
        scene.state.camera.lookAt(mark);
        expect(await scene.pointAt(mark)).toBe(cursor);
        await scene.click(mark);
        expect(onOpenEntry).toHaveBeenCalledTimes(cursor ? 1 : 0);
        expect(onSelectFace).toHaveBeenCalledTimes(cursor ? 0 : 1);
      }
    });

    test("a click picks the same face as on the plain part, also where the part is bent", async () => {
      const faces = BLOCK_SAMPLE_FACES.cantilever;
      const onSelectFace = vi.fn<Props["onSelectFace"]>();
      const pickedAt = async (props: Partial<Props>, point: THREE.Vector3, normal: THREE.Vector3) => {
        onSelectFace.mockClear();
        const node = sceneFor({ ...onResult, displayModel: { ...cantileverDisplayModel, faces }, loadMarkers: [], supportMarkers: [], activeStep: "loads", onSelectFace, ...props });
        if (scene) await scene.render(node);
        else scene = await mountScene(node);
        await scene.frame();
        scene.state.camera.position.copy(point).addScaledVector(normal, 4).add(new THREE.Vector3(0.3, 0.2, 0.1));
        scene.state.camera.lookAt(point);
        await scene.click(point);
        const [face, at] = onSelectFace.mock.calls[0] ?? [];
        return { id: face?.id, at: at && new THREE.Vector3(...at) };
      };
      const toView = modelToViewerMatrix(cantileverDisplayModel);
      const bent = { resultFields: [...resultFields, sinking], showDeformed: true };
      const hidden = await pickedAt({ viewMode: "model" }, new THREE.Vector3(), new THREE.Vector3(1, 0, 0)).then(() => worldBounds(isDrawn));
      expect(hidden.isEmpty()).toBe(false);
      for (const face of faces) {
        const [point, normal] = [new THREE.Vector3(...face.center).applyMatrix4(toView), new THREE.Vector3(...face.normal).transformDirection(toView)];
        const plain = await pickedAt({ viewMode: "model" }, point, normal);
        expect(plain.id, face.label).toBe(face.id);
        const straight = await pickedAt({}, point, normal);
        expect(straight.id, face.label).toBe(face.id);
        expect(straight.at!.distanceTo(plain.at!), face.label).toBeLessThan(0.02);
        await scene!.render(sceneFor({ ...onResult, ...bent }));
        await scene!.frame();
        // The part sinks towards its free end, by more than the length of an arrow; halfway along it sinks by half of that.
        const sunk = worldBounds(isResult).min.z - hidden.min.z;
        expect(sunk).toBeLessThan(-0.05);
        const share = (point.x - hidden.min.x) / (hidden.max.x - hidden.min.x);
        const moved = await pickedAt(bent, point.clone().add(new THREE.Vector3(0, 0, sunk * share)), normal);
        expect(moved.id, face.label).toBe(face.id);
        expect(moved.at!.distanceTo(plain.at!), face.label).toBeLessThan(0.05);
      }
    });

    test("a click in Results reads the value there; a right click picks the face and still knows that place", async () => {
      const faces = BLOCK_SAMPLE_FACES.cantilever;
      const [onSelectFace, onAddResultProbe] = [vi.fn<Props["onSelectFace"]>(), vi.fn()];
      scene = await mountScene(sceneFor({ ...results, displayModel: { ...cantileverDisplayModel, faces }, onSelectFace, onAddResultProbe }));
      await scene.frame();
      const point = new THREE.Vector3(...faces.find(({ normal }) => normal[1] === 1)!.center).applyMatrix4(modelToViewerMatrix(cantileverDisplayModel));
      scene.state.camera.lookAt(point);
      await scene.click(point);
      expect(onAddResultProbe).toHaveBeenCalledTimes(1);
      expect(onSelectFace).not.toHaveBeenCalled();
      await scene.click(point, { button: 2 });
      expect(onAddResultProbe).toHaveBeenCalledTimes(1);
      const [face, , , pick] = onSelectFace.mock.calls[0]!;
      expect(face.normal).toEqual([0, 1, 0]);
      expect(pick!.card!.probe).toEqual(onAddResultProbe.mock.calls[0]![0]);
      // The line goes on through the bar and leaves it at another side.
      expect(pick!.card!.behind).toHaveLength(1);
      // A click on the pin adds no second one, and elsewhere picks the face it is on.
      const pinned = { displayModel: { ...cantileverDisplayModel, faces }, onSelectFace, onAddResultProbe, resultProbes: [{ id: "pin", anchor: onAddResultProbe.mock.calls[0]![0] }] };
      onSelectFace.mockClear();
      for (const activeStep of ["results", "loads"] as const) {
        await scene.render(sceneFor({ ...results, ...pinned, activeStep }));
        await scene.click(point);
        expect(onAddResultProbe).toHaveBeenCalledTimes(1);
        expect(onSelectFace).toHaveBeenCalledTimes(activeStep === "loads" ? 1 : 0);
      }
    });

    test("a tap in Results opens the card with the reading in it; where no face is, it reads the value", async () => {
      const faces = BLOCK_SAMPLE_FACES.cantilever;
      const [onSelectFace, onAddResultProbe] = [vi.fn<Props["onSelectFace"]>(), vi.fn()];
      scene = await mountScene(sceneFor({ ...results, displayModel: { ...cantileverDisplayModel, faces }, onSelectFace, onAddResultProbe }));
      await scene.frame();
      const point = new THREE.Vector3(...faces.find(({ normal }) => normal[1] === 1)!.center).applyMatrix4(modelToViewerMatrix(cantileverDisplayModel));
      scene.state.camera.lookAt(point);
      await scene.click(point, { pointerType: "touch" });
      expect(onAddResultProbe).not.toHaveBeenCalled();
      expect(onSelectFace.mock.calls[0]![3]!.card!.probe).toBeTruthy();
      await scene.click(point, { pointerType: "mouse" });
      expect(onAddResultProbe).toHaveBeenCalledTimes(1);
      await scene.render(sceneFor({ ...results, displayModel: { ...cantileverDisplayModel, id: "display-blank", faces: [] }, onSelectFace, onAddResultProbe }));
      await scene.frame();
      const middle = worldBounds(isResult).getCenter(new THREE.Vector3());
      scene.state.camera.lookAt(middle);
      await scene.click(middle, { pointerType: "touch" });
      expect(onAddResultProbe).toHaveBeenCalledTimes(2);
      expect(onSelectFace).toHaveBeenCalledTimes(1);
    });

    test("while faces are added a click in Results picks the face too, and one beside the part keeps them", async () => {
      const faces = BLOCK_SAMPLE_FACES.cantilever;
      const [onSelectFace, onAddResultProbe, onViewerMiss] = [vi.fn(), vi.fn(), vi.fn()];
      scene = await mountScene(sceneFor({ ...results, displayModel: { ...cantileverDisplayModel, faces }, onSelectFace, onAddResultProbe, onViewerMiss, faceCard: { at: [0, 0, 0], behind: [], adding: true } }));
      scene.state.set({ onPointerMissed: canvas.onPointerMissed });
      await scene.frame();
      const point = new THREE.Vector3(...faces.find(({ normal }) => normal[1] === 1)!.center).applyMatrix4(modelToViewerMatrix(cantileverDisplayModel));
      scene.state.camera.lookAt(point);
      await scene.click(point);
      expect(onSelectFace).toHaveBeenCalledOnce();
      await scene.click(point.clone().add(new THREE.Vector3(0, 4, 0)));
      expect(onAddResultProbe).not.toHaveBeenCalled();
      expect(onViewerMiss).not.toHaveBeenCalled();
    });

    test("a result without its part has no faces to pick, and is read in Results as ever", async () => {
      const [onSelectFace, onAddResultProbe] = [vi.fn(), vi.fn()];
      const imported = { ...cantileverDisplayModel, id: "display-blank", faces: [] };
      scene = await mountScene(sceneFor({ ...results, displayModel: imported, activeStep: "loads", onSelectFace, onAddResultProbe }));
      await scene.frame();
      const point = worldBounds(isResult).getCenter(new THREE.Vector3());
      scene.state.camera.lookAt(point);
      await scene.click(point);
      expect(onSelectFace).not.toHaveBeenCalled();
      await scene.render(sceneFor({ ...results, displayModel: imported, onSelectFace, onAddResultProbe }));
      await scene.click(point);
      expect(onAddResultProbe).toHaveBeenCalledTimes(1);
    });

    test("a load on the payload block of the beam sample stands on the beam, which is all that was solved", async () => {
      const payload = { ...held, id: PAYLOAD_FACE_ID, center: BEAM_PAYLOAD.center, normal: [0, 1, 0] as [number, number, number] };
      const beam = { ...cantileverDisplayModel, id: "display-plate", faces: [payload] };
      const { x, y, z } = BLOCK_SAMPLE_DIMENSIONS.plate;
      const solved = { ...surfaceMesh, nodes: surfaceMesh.nodes.map(([a, b, c]) => [a / length * x / 1000, b / width * z / 1000, c / height * y / 1000] as [number, number, number]) };
      scene = await mountScene(sceneFor({ ...onResult, displayModel: beam, surfaceMesh: solved, supportMarkers: [], loadMarkers: [{ ...loadMarkers[0]!, faceId: payload.id, direction: [0, -1, 0] }] }));
      await scene.frame();
      const gap = worldBounds((object) => isDrawn(object) && !isResult(object)).min.z - worldBounds(isResult).max.z;
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeLessThan(0.15);
    });

    test("a hidden result shows the set-up marks on the part again", async () => {
      scene = await mountScene(sceneFor({ ...onResult, viewMode: "model" }));
      await scene.frame();
      expect([...labels().keys()].sort()).toEqual(["load:a", "support:b"]);
    });
  });

  test.each<[string, Partial<Props>]>([
    ["the generated mesh", { activeStep: "mesh", meshPreviewSurface: surfaceMesh }],
    ["the solved mesh, where no other was generated since", { activeStep: "results", surfaceMesh, resultFields }]
  ])("shows %s in place of the solid in the mesh view", async (_name, props) => {
    scene = await mountScene(sceneFor({ displayModel: cantileverDisplayModel }));
    const part = worldBounds(isDrawn);
    await scene.render(sceneFor({ displayModel: cantileverDisplayModel, viewMode: "mesh", ...props }));
    await scene.frame();

    const drawn: THREE.Object3D[] = [];
    scene.state.scene.traverse((object) => { if (isDrawn(object)) drawn.push(object); });
    expect(drawn).toHaveLength(1);
    expectSameBox(worldBounds((object) => object === drawn[0]), part);
    // Twelve triangles share eighteen edges, the six face diagonals included.
    const edgeCounts: number[] = [];
    scene.state.scene.traverse((object) => {
      if ((object as THREE.LineSegments).isLineSegments) edgeCounts.push(((object as THREE.LineSegments).geometry.index?.count ?? 0) / 2);
    });
    expect(edgeCounts).toContain(18);
  });
});
