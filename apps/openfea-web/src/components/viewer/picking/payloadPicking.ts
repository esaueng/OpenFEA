import type { DisplayFace, DisplayModel } from "@openfea/schema";
import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { viewerPointToModelSpace } from "../../../modelOrientation";
import type { SampleModelKind } from "../../../modelSelection";
import type { PayloadObjectSelection } from "../../../workspaceViewTypes";
import { dimensionBoundsForDisplayModel } from "../model/displayModelBounds";
import { BEAM_PAYLOAD_CENTER, BEAM_PAYLOAD_LABEL, BEAM_PAYLOAD_OBJECT_ID, BEAM_PAYLOAD_VOLUME_M3 } from "../model/sampleGeometry";

export function payloadHighlightObjectId(payloadObjectSelectionMode: boolean, payloadObject: PayloadObjectSelection | null | undefined) {
  return payloadObjectSelectionMode ? payloadObject?.id : undefined;
}

export function beamPayloadSelectionForTarget(targetId: unknown): PayloadObjectSelection | null {
  if (targetId !== BEAM_PAYLOAD_OBJECT_ID) return null;
  return {
    id: BEAM_PAYLOAD_OBJECT_ID,
    label: BEAM_PAYLOAD_LABEL,
    center: BEAM_PAYLOAD_CENTER,
    volumeM3: BEAM_PAYLOAD_VOLUME_M3,
    volumeSource: "bounds-fallback",
    volumeStatus: "estimated"
  };
}

export function payloadObjectFromEvent(event: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>, displayModel: DisplayModel, kind: SampleModelKind, face: DisplayFace): PayloadObjectSelection {
  if (kind === "plate") {
    const payloadObject = beamPayloadSelectionForTarget(payloadObjectTargetFor(event.object).userData.openfeaObjectId);
    if (payloadObject) return payloadObject;
  }
  if (kind !== "uploaded") {
    const volumeM3 = fallbackDisplayModelVolumeM3(displayModel);
    return {
      id: `payload-${displayModel.id}`,
      label: displayModel.name,
      center: face.center,
      ...(volumeM3 ? { volumeM3, volumeSource: "bounds-fallback" as const, volumeStatus: "estimated" as const } : { volumeStatus: "unknown" as const })
    };
  }

  const target = payloadObjectTargetFor(event.object);
  const bounds = new THREE.Box3().setFromObject(target);
  const center = bounds.isEmpty()
    ? event.point
    : bounds.getCenter(new THREE.Vector3());
  return {
    id: String(target.userData.openfeaObjectId ?? target.uuid),
    label: String(target.userData.openfeaObjectLabel ?? (target.name || displayModel.name)),
    center: viewerPointToModelSpace(center, displayModel).toArray() as [number, number, number],
    ...payloadVolumeMetadata(target, displayModel, bounds)
  };
}

function payloadVolumeMetadata(target: THREE.Object3D, displayModel: DisplayModel, bounds: THREE.Box3): Pick<PayloadObjectSelection, "volumeM3" | "volumeSource" | "volumeStatus"> {
  const directVolume = Number(target.userData.openfeaVolumeM3);
  if (Number.isFinite(directVolume) && directVolume > 0) {
    return {
      volumeM3: directVolume,
      volumeSource: target.userData.openfeaVolumeSource === "step" ? "step" : "mesh",
      volumeStatus: "available"
    };
  }
  const fallback = fallbackVolumeM3ForBounds(displayModel, bounds);
  return fallback ? { volumeM3: fallback, volumeSource: "bounds-fallback", volumeStatus: "estimated" } : { volumeStatus: "unknown" };
}

function fallbackDisplayModelVolumeM3(displayModel: DisplayModel): number | undefined {
  const dimensions = displayModel.dimensions;
  return dimensions ? dimensionsVolumeM3(dimensions.x, dimensions.y, dimensions.z) : undefined;
}

function fallbackVolumeM3ForBounds(displayModel: DisplayModel, bounds: THREE.Box3): number | undefined {
  const dimensions = displayModel.dimensions;
  if (!dimensions || bounds.isEmpty()) return undefined;
  const full = dimensionBoundsForDisplayModel(displayModel);
  if (!full) return undefined;
  const fullSize = full.getSize(new THREE.Vector3());
  const targetSize = bounds.getSize(new THREE.Vector3());
  const fullVolume = fullSize.x * fullSize.y * fullSize.z;
  const targetVolume = targetSize.x * targetSize.y * targetSize.z;
  const ratio = fullVolume > 0 && targetVolume > 0 ? Math.min(1, targetVolume / fullVolume) : 1;
  return dimensionsVolumeM3(dimensions.x, dimensions.y, dimensions.z) * ratio;
}

function dimensionsVolumeM3(x: number, y: number, z: number) {
  return Math.max(x, 0) * Math.max(y, 0) * Math.max(z, 0) / 1_000_000_000;
}

function payloadObjectTargetFor(object: THREE.Object3D) {
  let target: THREE.Object3D = object;
  let current: THREE.Object3D | null = object;
  while (current) {
    if (current.userData.openfeaObjectLabel) return current;
    if (current instanceof THREE.Mesh) target = current;
    current = current.parent;
  }
  return target;
}
