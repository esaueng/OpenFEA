import * as THREE from "three";
import { expect, test } from "vitest";
import type { StepFaceRecord, StepFaceRegistry } from "../../../stepFaces";
import { SCENE_COLORS } from "../sceneColors";
import { createFaceHighlightMesh, createStepFaceHighlightMesh } from "./stepPicking";

const colorOf = (object: THREE.Object3D) => `#${((object as THREE.Mesh).material as THREE.MeshBasicMaterial).color.getHexString()}`;

test("the mark of a loaded face covers exactly that face, in the colour of loads, and cannot be picked", () => {
  const registry = {
    meshes: [{ positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1], indices: [0, 1, 4, 0, 1, 2, 0, 2, 3] }]
  } as unknown as StepFaceRegistry;
  const record = { meshIndex: 0, triangleRange: [1, 2] } as unknown as StepFaceRecord;
  const tint = createStepFaceHighlightMesh(registry, record, "load", "light");

  expect(Array.from(tint.geometry.getAttribute("position").array)).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0]);
  expect(colorOf(tint)).toBe(SCENE_COLORS.light.load);
  const ray = new THREE.Raycaster(new THREE.Vector3(0.5, 0.25, 5), new THREE.Vector3(0, 0, -1));
  expect(ray.intersectObject(tint)).toEqual([]);
});

test.each(["dark", "light"] as const)("a picked face, a held face and a loaded face differ by more than their hue in the %s theme", (themeMode) => {
  const [picked, held, loaded] = (["picked", "support", "load"] as const).map((kind) => createFaceHighlightMesh(new THREE.PlaneGeometry(1, 1), kind, themeMode)) as [THREE.Mesh, THREE.Mesh, THREE.Mesh];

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
  const held = createFaceHighlightMesh(new THREE.PlaneGeometry(1, 1), "support", "dark");
  const shader = { uniforms: {} as Record<string, THREE.IUniform>, fragmentShader: "#include <color_fragment>" };
  (held.material as THREE.Material).onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  expect(shader.fragmentShader).toMatch(/9\.0 \* pixelRatio\) > 2\.0 \* pixelRatio/);
  for (const ratio of [2, 1.25]) {
    held.onBeforeRender({ getPixelRatio: () => ratio } as THREE.WebGLRenderer, ...([] as unknown as [THREE.Scene, THREE.Camera, THREE.BufferGeometry, THREE.Material, THREE.Group]));
    expect(shader.uniforms.pixelRatio?.value).toBe(ratio);
  }
});
