import * as THREE from "three";
import { expect, test } from "vitest";
import { setSolidBodyHidden } from "./SolidBodyVisibility";

test("hides the display solid but keeps face highlights visible and the solid pickable", () => {
  const solid = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()]);
  const highlight = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
  highlight.userData.openfeaFaceHighlight = true;
  const root = new THREE.Group().add(solid, highlight);

  setSolidBodyHidden(root, true);
  expect(solid.material.map((material) => material.visible)).toEqual([false, false]);
  expect(highlight.material.visible).toBe(true);
  expect(solid.visible).toBe(true);

  setSolidBodyHidden(root, false);
  expect(solid.material.map((material) => material.visible)).toEqual([true, true]);
});
