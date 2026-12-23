import * as THREE from "three";
import { describe, expect, test } from "vitest";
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
});
