import { StrictMode } from "react";
import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import type { StepFaceRegistry } from "../../stepFaces";
import { createFaceMark, type FaceMark, FaceMarks, shapesOnPart, shapesOnResult } from "./FaceMarks";
import { ResultSurfaceGeometry } from "./results/resultSurfaceGeometry";
import { ResultSurfaceMesh } from "./results/ResultSurfaceMesh";
import { createResultSurfaceUniforms } from "./results/resultMaterials";
import { partFaces, type SolvedFaces } from "./results/solvedFaces";
import { SCENE_COLORS } from "./sceneColors";
import { mountScene, type TestScene } from "./sceneTestHarness";

let scene: TestScene | undefined;
afterEach(async () => {
  await scene?.unmount();
  scene = undefined;
});

const PLANE = { fill: new THREE.PlaneGeometry(1, 1), rim: new THREE.BufferGeometry() };
const colorOf = (object: THREE.Object3D) => `#${((object as THREE.Mesh).material as THREE.MeshBasicMaterial).color.getHexString()}`;

test("the mark of a loaded face covers exactly that face, in the colour of loads, and cannot be picked", () => {
  const registry = {
    meshes: [{ positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1], indices: [0, 1, 4, 0, 1, 2, 0, 2, 3], faceRanges: [{ first: 0, last: 0 }, { first: 1, last: 2 }] }],
    normalization: { scale: 1, offset: [0, 0, 0] }
  } as unknown as StepFaceRegistry;
  const tint = createFaceMark(shapesOnPart(partFaces("uploaded", registry)!)(["step-face-1"])!, "load", "light");

  expect(Array.from(tint.geometry.getAttribute("position").array)).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0]);
  expect(colorOf(tint)).toBe(SCENE_COLORS.light.load);
  const ray = new THREE.Raycaster(new THREE.Vector3(0.5, 0.25, 5), new THREE.Vector3(0, 0, -1));
  expect(ray.intersectObject(tint)).toEqual([]);
});

test.each(["dark", "light"] as const)("a picked face, a held face and a loaded face differ by more than their hue in the %s theme", (themeMode) => {
  const [picked, held, loaded] = (["picked", "support", "load"] as const).map((kind) => createFaceMark(PLANE, kind, themeMode)) as [THREE.Mesh, THREE.Mesh, THREE.Mesh];

  // Only the picked face is edged, so its fill stands out from grey and from any result colour.
  expect(colorOf(picked)).toBe(SCENE_COLORS[themeMode].text);
  expect(picked.children.map(colorOf)).toEqual([SCENE_COLORS[themeMode].ground]);
  expect(held.children).toEqual([]);
  // Only the held face is hatched.
  const hatched = (mesh: THREE.Mesh) => (mesh.material as THREE.Material).customProgramCacheKey() === "openfea-hatch";
  expect([picked, held, loaded].map(hatched)).toEqual([false, true, false]);
  const ray = new THREE.Raycaster(new THREE.Vector3(0.5, 0.2, 5), new THREE.Vector3(0, 0, -1));
  expect(ray.intersectObject(picked, true)).toEqual([]);
});

test("the hatch of a held face keeps its spacing on screen when the view changes its resolution", () => {
  const held = createFaceMark(PLANE, "support", "dark");
  const shader = { uniforms: {} as Record<string, THREE.IUniform>, fragmentShader: "#include <color_fragment>" };
  (held.material as THREE.Material).onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  expect(shader.fragmentShader).toMatch(/9\.0 \* pixelRatio\) > 2\.0 \* pixelRatio/);
  for (const ratio of [2, 1.25]) {
    held.onBeforeRender({ getPixelRatio: () => ratio } as THREE.WebGLRenderer, ...([] as unknown as [THREE.Scene, THREE.Camera, THREE.BufferGeometry, THREE.Material, THREE.Group]));
    expect(shader.uniforms.pixelRatio?.value).toBe(ratio);
  }
});

test("the marks on a result keep their shape while effects run twice, and give it up with the marks", async () => {
  const surface = new ResultSurfaceMesh(new ResultSurfaceGeometry({ nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], triangles: [[0, 1, 2]] }), createResultSurfaceUniforms());
  const solved = { facetsOf: () => [{ triangle: [0, 1, 2], middle: new THREE.Vector3(1 / 3, 1 / 3, 0), out: new THREE.Vector3(0, 0, 1) }] } as unknown as SolvedFaces;
  const shapeOf = shapesOnResult(surface, solved);
  const drawn = () => {
    const found: THREE.BufferGeometry[] = [];
    scene!.state.scene.traverse((object) => { if ("geometry" in object) found.push(object.geometry as THREE.BufferGeometry); });
    return found;
  };
  const show = (marks: readonly FaceMark[]) => <StrictMode><FaceMarks marks={marks} shapeOf={shapeOf} /></StrictMode>;
  // React runs the effects of what comes into a mounted scene twice.
  scene = await mountScene(<StrictMode />);
  await scene.render(show([{ faceIds: ["a"], kind: "picked" }]));
  const first = drawn();
  expect(first.map((geometry) => geometry.hasAttribute("position"))).toEqual([true, true]);
  await scene.render(show([]));
  expect(drawn()).toEqual([]);
  // The buffers are those of the result, which is still drawn: a disposed mark must not free them.
  expect(first.map((geometry) => geometry.hasAttribute("position"))).toEqual([false, false]);
});
