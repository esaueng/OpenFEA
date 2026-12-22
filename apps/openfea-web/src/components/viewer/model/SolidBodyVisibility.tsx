import { useFrame } from "@react-three/fiber";
import { type RefObject, useEffect } from "react";
import * as THREE from "three";

/**
 * Hides the display solid while the element mesh stands in for it. Drawing both leaves
 * patches where their two tessellations of a curve cross. Face highlights stay, and so does
 * picking: ray casts ignore material visibility.
 */
export function SolidBodyVisibility({ root, hidden }: { root: RefObject<THREE.Object3D | null>; hidden: boolean }) {
  // Per frame because a STEP body, and its recoloured materials, arrive after this mounts.
  useFrame(() => {
    if (root.current) setSolidBodyHidden(root.current, hidden);
  });
  useEffect(() => {
    const object = root.current;
    return () => {
      if (object) setSolidBodyHidden(object, false);
    };
  }, [root]);
  return null;
}

export function setSolidBodyHidden(root: THREE.Object3D, hidden: boolean): void {
  root.traverse((object) => {
    if (object.userData.openfeaFaceHighlight === true) return;
    const value = (object as THREE.Mesh).material;
    if (!value) return;
    for (const material of Array.isArray(value) ? value : [value]) material.visible = !hidden;
  });
}
