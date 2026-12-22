import type { DisplayFace } from "@openfea/schema";
import { LOAD_DEFINITIONS } from "@openfea/study-core";
import { Billboard, Line } from "@react-three/drei";
import * as THREE from "three";
import { pointOnAxis } from "../../../bearingFaces";
import { payloadMassLabelOffset } from "../../../calloutLabelLayout";
import { faceNormalIsUsable, loadMarkerViewportPresentation } from "../../../loadPreview";
import type { ViewerLoadMarker } from "../../../workspaceViewTypes";
import { BoundaryLabelLeader, SceneLabel } from "./sceneLabels";

export function loadMarkerAnchor(marker: ViewerLoadMarker, face: DisplayFace): [number, number, number] {
  return marker.point ?? marker.payloadObject?.center ?? face.center;
}

/**
 * The mouth of a hole whose wall was not picked at a point: the centre of that
 * face is inside the hole, where the part would hide the arrow. Null for any
 * other face or point.
 */
export function holeMouth(marker: ViewerLoadMarker, face: DisplayFace): { center: THREE.Vector3; outward: THREE.Vector3 } | null {
  const { surfaceAxis, surfaceLength, interiorSurface } = face;
  // The point of a remote force and of a payload is part of the load.
  if (!interiorSurface || !surfaceAxis || !surfaceLength || marker.type === "remote_force" || marker.payloadObject) return null;
  const center = new THREE.Vector3(...face.center);
  if (center.distanceTo(new THREE.Vector3(...loadMarkerAnchor(marker, face))) > 0.001 * surfaceLength) return null;
  const outward = new THREE.Vector3(...surfaceAxis);
  return { center: center.addScaledVector(outward, surfaceLength / 2), outward };
}

export function loadGlyphSurfacePoint(marker: ViewerLoadMarker, face: DisplayFace, scale = 1) {
  const mouth = holeMouth(marker, face);
  const center = mouth?.center ?? new THREE.Vector3(...loadMarkerAnchor(marker, face));
  if (marker.point || marker.payloadObject) return center;
  const normal = mouth?.outward ?? new THREE.Vector3(...face.normal).normalize();
  const tangent = new THREE.Vector3().crossVectors(normal, new THREE.Vector3(0, 1, 0));
  if (tangent.lengthSq() < 0.001) tangent.set(1, 0, 0);
  tangent.normalize();
  return center.add(tangent.multiplyScalar((marker.stackIndex - 0.5) * 0.22 * scale));
}

const ARROW_LENGTH = 0.54;

/**
 * The arrow of a bearing load, and the direction that leads out of the part
 * there. In a hole it starts on the axis at the mouth the load was picked from
 * and points at the wall that is pressed; on a pin it ends on the side the hub
 * presses. Null when the face does not give its axis.
 */
export function bearingLoadArrow(marker: ViewerLoadMarker, face: DisplayFace, scale = 1): { start: THREE.Vector3; end: THREE.Vector3; outward: THREE.Vector3 } | null {
  const { surfaceAxis, surfaceRadius: radius, surfaceLength: length } = face;
  const onAxis = LOAD_DEFINITIONS[marker.type].acrossCylinder && surfaceAxis && radius ? pointOnAxis(face, surfaceAxis) : null;
  if (!onAxis || !surfaceAxis || !radius) return null;
  const direction = markerDirectionInModelSpace(marker);
  const axis = new THREE.Vector3(...surfaceAxis);
  const center = new THREE.Vector3(...onAxis);
  const picked = marker.point ? new THREE.Vector3(...marker.point).sub(center).dot(axis) : 0;
  const arrow = direction.clone().multiplyScalar(ARROW_LENGTH * scale);
  if (!face.interiorSurface) {
    const along = length ? THREE.MathUtils.clamp(picked, -length / 2, length / 2) : 0;
    const end = center.addScaledVector(axis, along).addScaledVector(direction, -radius - 0.03 * scale);
    return { start: end.clone().sub(arrow), end, outward: direction.clone().negate() };
  }
  const outward = length && picked < 0 ? axis.clone().negate() : axis;
  const mouth = center.addScaledVector(outward, (length ?? 0) / 2 + 0.08 * scale);
  const end = mouth.addScaledVector(direction, Math.max(radius, ARROW_LENGTH * scale));
  return { start: end.clone().sub(arrow), end, outward };
}

/** The way the arrow of a load points, unless it is a bearing load. A pressure all round a hole or pin has no single direction, so it has no arrow. */
export function loadArrowDirection(marker: ViewerLoadMarker, face: DisplayFace): THREE.Vector3 {
  if (LOAD_DEFINITIONS[marker.type].alongFaceNormal && (face.surfaceType === "cylindrical" || !faceNormalIsUsable(face))) return new THREE.Vector3();
  return marker.directionLabel === "Normal" ? new THREE.Vector3(...face.normal).normalize() : markerDirectionInModelSpace(marker);
}

function markerDirectionInModelSpace(marker: ViewerLoadMarker) {
  return new THREE.Vector3(...marker.direction).normalize();
}

function labelLaneOffset(index: number) {
  const safeIndex = Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0;
  const lane = (safeIndex % 3) - 1;
  const row = Math.floor(safeIndex / 3);
  return { lane, row };
}

export function LoadGlyph({ marker, face, active, labelPosition, scale = 1 }: { marker: ViewerLoadMarker; face: DisplayFace; active: boolean; labelPosition?: [number, number, number]; scale?: number }) {
  const presentation = loadMarkerViewportPresentation(marker);
  const markerColor = marker.type === "gravity" ? presentation.color : active ? "#4da3ff" : presentation.color;
  const labelTone = marker.type === "gravity" ? presentation.tone : active ? "active-load" : presentation.tone;

  const bearing = bearingLoadArrow(marker, face, scale);
  const normal = bearing?.outward ?? holeMouth(marker, face)?.outward ?? new THREE.Vector3(...face.normal).normalize();
  const center = new THREE.Vector3(...loadMarkerAnchor(marker, face));
  const tangent = new THREE.Vector3().crossVectors(normal, new THREE.Vector3(0, 1, 0));
  if (tangent.lengthSq() < 0.001) tangent.set(1, 0, 0);
  tangent.normalize();
  const arrowDirection = loadArrowDirection(marker, face);
  const { start, end } = bearing ?? arrowPointsOutsideSurface(loadGlyphSurfacePoint(marker, face, scale), normal, arrowDirection, ARROW_LENGTH * scale, 0.12 * scale);
  const payloadOffset = payloadMassLabelOffset(marker.labelIndex);
  const massLabelPosition = labelPosition ? new THREE.Vector3(...labelPosition) : center
    .clone()
    .add(tangent.clone().multiplyScalar(payloadOffset.tangent * scale))
    .add(normal.clone().multiplyScalar(0.24 * scale))
    .add(new THREE.Vector3(0, payloadOffset.lift * scale, 0));
  const forceLabelPosition = labelPosition ? new THREE.Vector3(...labelPosition) : loadGlyphLabelPosition(marker, face, start, normal, arrowDirection, scale);
  const glyphAnchor = presentation.showArrow ? end.toArray() as [number, number, number] : center.toArray() as [number, number, number];

  return (
    <group>
      {presentation.showArrow && <ArrowGlyph start={start} end={end} color={markerColor} scale={scale} />}
      {presentation.showLeader && (
        <PayloadMassLeader
          anchor={center}
          labelPosition={massLabelPosition}
          color={markerColor}
          scale={scale}
        />
      )}
      {labelPosition && <BoundaryLabelLeader anchor={glyphAnchor} labelPosition={labelPosition} color={markerColor} scale={scale} />}
      <SceneLabel
        label={presentation.label}
        position={(presentation.showArrow ? forceLabelPosition : massLabelPosition).toArray()}
        tone={labelTone}
        scale={scale}
      />
    </group>
  );
}

export function loadGlyphLabelPosition(
  marker: ViewerLoadMarker,
  face: DisplayFace,
  arrowStart?: THREE.Vector3,
  faceNormal?: THREE.Vector3,
  arrowDirection?: THREE.Vector3,
  scale = 1
) {
  const normal = faceNormal?.clone().normalize() ?? new THREE.Vector3(...face.normal).normalize();
  const direction = arrowDirection?.clone().normalize() ?? markerDirectionInModelSpace(marker);
  const start = arrowStart?.clone() ?? arrowPointsOutsideSurface(
    loadGlyphSurfacePoint(marker, face, scale),
    normal,
    marker.directionLabel === "Normal" ? normal : direction,
    ARROW_LENGTH * scale,
    0.12 * scale
  ).start;
  const side = new THREE.Vector3().crossVectors(direction, normal);
  if (side.lengthSq() < 0.001) side.crossVectors(direction, new THREE.Vector3(0, 1, 0));
  if (side.lengthSq() < 0.001) side.set(1, 0, 0);
  side.normalize();
  const { lane, row } = labelLaneOffset(marker.labelIndex);
  return start
    .add(direction.clone().multiplyScalar(-0.18 * scale))
    .add(normal.clone().multiplyScalar((0.1 + row * 0.08) * scale))
    .add(side.multiplyScalar(lane * 0.22 * scale));
}

export function PickedLoadLocationMarker({ marker, face, active, scale = 1 }: { marker: ViewerLoadMarker; face: DisplayFace; active: boolean; scale?: number }) {
  const normal = new THREE.Vector3(...face.normal).normalize();
  const anchor = loadGlyphSurfacePoint(marker, face, scale).clone().add(normal.multiplyScalar(0.035 * scale));
  const color = active ? "#4da3ff" : "#93c5fd";
  return (
    <Billboard position={anchor.toArray()} renderOrder={24}>
      <group scale={scale}>
        <mesh>
          <ringGeometry args={[0.055, 0.075, 36]} />
          <meshBasicMaterial color={color} depthTest={false} transparent opacity={0.96} toneMapped={false} />
        </mesh>
        <mesh>
          <circleGeometry args={[0.026, 28]} />
          <meshBasicMaterial color={color} depthTest={false} transparent opacity={0.72} toneMapped={false} />
        </mesh>
        <Line points={[[-0.105, 0, 0.002], [-0.078, 0, 0.002]]} color={color} transparent opacity={0.82} lineWidth={1.15} depthTest={false} />
        <Line points={[[0.078, 0, 0.002], [0.105, 0, 0.002]]} color={color} transparent opacity={0.82} lineWidth={1.15} depthTest={false} />
        <Line points={[[0, -0.105, 0.002], [0, -0.078, 0.002]]} color={color} transparent opacity={0.82} lineWidth={1.15} depthTest={false} />
        <Line points={[[0, 0.078, 0.002], [0, 0.105, 0.002]]} color={color} transparent opacity={0.82} lineWidth={1.15} depthTest={false} />
      </group>
    </Billboard>
  );
}

function PayloadMassLeader({ anchor, labelPosition, color, scale = 1 }: { anchor: THREE.Vector3; labelPosition: THREE.Vector3; color: string; scale?: number }) {
  const labelAnchor = labelPosition.clone().add(anchor.clone().sub(labelPosition).normalize().multiplyScalar(0.16 * scale));
  return (
    <group>
      <Line points={[anchor.toArray(), labelAnchor.toArray()]} color={color} transparent opacity={0.82} lineWidth={1.4} />
      <Billboard position={anchor.toArray()}>
        <mesh scale={scale}>
          <ringGeometry args={[0.045, 0.072, 28]} />
          <meshBasicMaterial color={color} depthTest={false} toneMapped={false} transparent opacity={0.92} />
        </mesh>
      </Billboard>
    </group>
  );
}

export function arrowPointsOutsideSurface(surfacePoint: THREE.Vector3, normal: THREE.Vector3, direction: THREE.Vector3, length: number, clearance = 0.12) {
  const faceNormal = normal.clone().normalize();
  const arrowDirection = direction.clone().normalize();
  const rawStart = surfacePoint.clone().add(arrowDirection.clone().multiplyScalar(-length));
  const rawEnd = surfacePoint.clone();
  const minNormalDistance = Math.min(
    rawStart.clone().sub(surfacePoint).dot(faceNormal),
    rawEnd.clone().sub(surfacePoint).dot(faceNormal)
  );
  const outsideShift = faceNormal.multiplyScalar(clearance - minNormalDistance);
  return {
    start: rawStart.add(outsideShift),
    end: rawEnd.add(outsideShift)
  };
}

function ArrowGlyph({
  start,
  end,
  color,
  scale = 1,
  shaftRadius = 0.02 * scale,
  headRadius = 0.072 * scale,
  headLength = 0.2 * scale
}: {
  start: THREE.Vector3;
  end: THREE.Vector3;
  color: string;
  scale?: number;
  shaftRadius?: number;
  headRadius?: number;
  headLength?: number;
}) {
  const direction = end.clone().sub(start);
  const directionLength = direction.length();
  if (directionLength < 0.001) return null;
  const unitDirection = direction.clone().normalize();
  const shaftEnd = end.clone().add(unitDirection.clone().multiplyScalar(-headLength * 0.72));
  const shaftDirection = shaftEnd.clone().sub(start);
  const shaftLength = Math.max(0.001, shaftDirection.length());
  const midpoint = start.clone().add(shaftDirection.clone().multiplyScalar(0.5));
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), unitDirection);
  const conePosition = end.clone().add(unitDirection.clone().multiplyScalar(-headLength * 0.5));
  return (
    <>
      <mesh position={midpoint.toArray()} quaternion={quaternion}>
        <cylinderGeometry args={[shaftRadius, shaftRadius, shaftLength, 16]} />
        <meshBasicMaterial color={color} />
      </mesh>
      <mesh position={conePosition.toArray()} quaternion={quaternion}>
        <coneGeometry args={[headRadius, headLength, 24]} />
        <meshBasicMaterial color={color} />
      </mesh>
    </>
  );
}
