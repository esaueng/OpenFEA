import * as THREE from "three";
import { PART_COLOR } from "./components/viewer/sceneColors";

export function highlightPayloadObjectMeshes(
  root: THREE.Object3D,
  activePayloadObjectId: string | null | undefined,
  highlightColor: string
): void {
  root.traverse((child) => {
    // The tint of a supported, loaded or picked face keeps its own color.
    if (!(child instanceof THREE.Mesh) || child.userData.openfeaFaceHighlight === true) return;
    const active = Boolean(activePayloadObjectId) && child.userData.openfeaObjectId === activePayloadObjectId;
    for (const material of meshMaterials(child.material)) {
      if (!("color" in material) || !(material.color instanceof THREE.Color)) continue;
      material.color.set(active ? highlightColor : PART_COLOR);
      if ("emissive" in material && material.emissive instanceof THREE.Color) {
        material.emissive.set(active ? highlightColor : "#000000");
      }
      if ("emissiveIntensity" in material && typeof material.emissiveIntensity === "number") {
        material.emissiveIntensity = active ? 0.3 : 0;
      }
    }
  });
}

function meshMaterials(material: THREE.Material | THREE.Material[]): THREE.Material[] {
  return Array.isArray(material) ? material : [material];
}
