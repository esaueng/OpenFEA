import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { createFaceHighlightMesh } from "./components/viewer/picking/stepPicking";
import { highlightPayloadObjectMeshes } from "./payloadObjectHighlight";

describe("payload object highlighting", () => {
  test("highlights only the mesh carrying the active payload object id", () => {
    const root = new THREE.Group();
    const first = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: "#9aa7b4" }));
    first.userData.openfeaObjectId = "rod-1";
    const second = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: "#9aa7b4" }));
    second.userData.openfeaObjectId = "rod-2";
    root.add(first, second);

    highlightPayloadObjectMeshes(root, "rod-2", { baseColor: "#9aa7b4", highlightColor: "#34d399" });

    expect((first.material as THREE.MeshStandardMaterial).color.getHexString()).toBe("9aa7b4");
    expect((second.material as THREE.MeshStandardMaterial).color.getHexString()).toBe("34d399");
    expect((second.material as THREE.MeshStandardMaterial).emissive.getHexString()).toBe("1f6fb8");
  });

  test("leaves the tint of a supported or loaded face alone", () => {
    // The tints hang on the part's own meshes, and the part is painted after them when the viewer shows it again.
    const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    const tint = createFaceHighlightMesh(new THREE.PlaneGeometry(1, 1), "#4fd1c5");
    body.add(tint);

    highlightPayloadObjectMeshes(body, null, { baseColor: "#9aa7b4", highlightColor: "#34d399" });

    expect((body.material as THREE.MeshStandardMaterial).color.getHexString()).toBe("9aa7b4");
    expect((tint.material as THREE.MeshBasicMaterial).color.getHexString()).toBe("4fd1c5");
  });
});
