import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { createFaceHighlightMesh } from "./components/viewer/picking/stepPicking";
import { PART_COLOR, SCENE_COLORS } from "./components/viewer/sceneColors";
import { highlightPayloadObjectMeshes } from "./payloadObjectHighlight";

const colorOf = (mesh: THREE.Mesh) => `#${(mesh.material as THREE.MeshStandardMaterial).color.getHexString()}`;

describe("payload object highlighting", () => {
  test("highlights only the mesh carrying the active payload object id", () => {
    const root = new THREE.Group();
    const first = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    first.userData.openfeaObjectId = "rod-1";
    const second = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    second.userData.openfeaObjectId = "rod-2";
    root.add(first, second);

    highlightPayloadObjectMeshes(root, "rod-2", SCENE_COLORS.dark.load);

    expect(colorOf(first)).toBe(PART_COLOR);
    expect(colorOf(second)).toBe(SCENE_COLORS.dark.load);
    expect(`#${(second.material as THREE.MeshStandardMaterial).emissive.getHexString()}`).toBe(SCENE_COLORS.dark.load);
  });

  test("leaves the tint of a supported or loaded face alone", () => {
    // The tints hang on the part's own meshes, and the part is painted after them when the viewer shows it again.
    const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    const tint = createFaceHighlightMesh(new THREE.PlaneGeometry(1, 1), "support", "dark");
    body.add(tint);

    highlightPayloadObjectMeshes(body, null, SCENE_COLORS.dark.load);

    expect(colorOf(body)).toBe(PART_COLOR);
    expect(colorOf(tint)).toBe(SCENE_COLORS.dark.text);
  });
});
