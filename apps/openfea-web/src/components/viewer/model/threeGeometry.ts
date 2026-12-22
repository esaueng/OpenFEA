import { meshVolumeM3FromTriangleSource, type Triangle } from "@openfea/units";
import * as THREE from "three";
import { tryNormalizedStlGeometryFromBuffer } from "../../../stlPreview";

export function volumeM3FromThreeGeometry(geometry: THREE.BufferGeometry): number | undefined {
  const positions = geometry.getAttribute("position");
  if (!positions) return undefined;
  const index = geometry.getIndex();
  const triangleCount = Math.floor((index?.count ?? positions.count) / 3);
  return meshVolumeM3FromTriangleSource(triangleCount, (triangleIndex): Triangle => {
    const offset = triangleIndex * 3;
    return index
      ? [threeVertexAt(positions, index.getX(offset)), threeVertexAt(positions, index.getX(offset + 1)), threeVertexAt(positions, index.getX(offset + 2))]
      : [threeVertexAt(positions, offset), threeVertexAt(positions, offset + 1), threeVertexAt(positions, offset + 2)];
  });
}

function threeVertexAt(positions: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, index: number): [number, number, number] {
  return [positions.getX(index), positions.getY(index), positions.getZ(index)];
}

function disposeMaterialValue(material: THREE.Material | THREE.Material[] | undefined) {
  if (Array.isArray(material)) {
    for (const item of material) item.dispose();
    return;
  }
  material?.dispose();
}

export function disposeObjectTree(root: THREE.Object3D) {
  root.traverse((child) => {
    const disposable = child as THREE.Object3D & {
      geometry?: { dispose?: () => void };
      material?: THREE.Material | THREE.Material[];
    };
    disposable.geometry?.dispose?.();
    disposeMaterialValue(disposable.material);
  });
}

export function base64ToArrayBuffer(value: string): ArrayBuffer {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

export function uploadedStlGeometryFromBase64(contentBase64: string): THREE.BufferGeometry | null {
  let buffer: ArrayBuffer;
  try {
    buffer = base64ToArrayBuffer(contentBase64);
  } catch {
    return null;
  }
  return tryNormalizedStlGeometryFromBuffer(buffer);
}
