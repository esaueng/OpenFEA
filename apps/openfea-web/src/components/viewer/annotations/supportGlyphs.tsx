import type { DisplayFace } from "@openfea/schema";
import * as THREE from "three";
import { BRACKET_DISPLAY } from "../../../bracketDisplayGeometry";
import type { SampleModelKind } from "../../../modelSelection";
import type { ViewerSupportMarker } from "../../../workspaceViewTypes";
import { useSceneColors } from "../viewerContexts";
import { BoundaryLabelLeader, rotationForNormal, SceneLabel } from "./sceneLabels";

/** Supports drew at the load arrows' scale but are flat bursts, so they read as specks
 *  next to the arrows (both themes). A modest bump on the supports alone. */
export const SUPPORT_GLYPH_EMPHASIS = 1.35;

// The bracket is held over the whole underside of its base, which the home view cannot see.
// Its label points at the lower edge on the camera side, and cones ring the face from below.
const BRACKET_BASE_SUPPORT_ANCHOR: [number, number, number] = [
  (BRACKET_DISPLAY.outerX + BRACKET_DISPLAY.endX) / 2,
  BRACKET_DISPLAY.bottomY,
  -BRACKET_DISPLAY.halfWidth
];
const BRACKET_BASE_SUPPORT_POINTS = [0.06, 0.35, 0.65, 0.94].flatMap((along) => [-0.86, 0.86].map((across): [number, number, number] => [
  THREE.MathUtils.lerp(BRACKET_DISPLAY.outerX, BRACKET_DISPLAY.endX, along),
  BRACKET_DISPLAY.bottomY,
  across * BRACKET_DISPLAY.halfWidth
]));

function isBracketBaseSupport(kind: SampleModelKind, faceId: string): boolean {
  return kind === "bracket" && faceId === "face-base-left";
}

export function supportMarkerAnchor(kind: SampleModelKind, marker: ViewerSupportMarker, face: DisplayFace): [number, number, number] {
  if (isBracketBaseSupport(kind, marker.faceId)) return BRACKET_BASE_SUPPORT_ANCHOR;
  return face.center;
}

export function supportGlyphAnchor(kind: SampleModelKind, marker: ViewerSupportMarker, face: DisplayFace, scale = 1) {
  return new THREE.Vector3(...supportMarkerAnchor(kind, marker, face)).add(new THREE.Vector3(...face.normal).normalize().multiplyScalar(0.04 * scale));
}

export type HoleSupportGlyphGeometry = {
  center: [number, number, number];
  axis: [number, number, number];
  shaftRadius: number;
  shaftLength: number;
  collarRadius: number;
  collarThickness: number;
  negativeEnd: [number, number, number];
  positiveEnd: [number, number, number];
};

/** Geometry for a bolt-like support marker that passes through a STEP hole. */
export function holeSupportGlyphGeometry(face: DisplayFace, scale = 1): HoleSupportGlyphGeometry | null {
  const holeRadius = face.surfaceRadius;
  const holeLength = face.surfaceLength;
  if (
    face.surfaceType !== "cylindrical" ||
    !face.interiorSurface ||
    !face.surfaceAxis ||
    typeof holeRadius !== "number" ||
    typeof holeLength !== "number" ||
    !Number.isFinite(holeRadius) ||
    !Number.isFinite(holeLength) ||
    !(holeRadius > 1e-9) ||
    !(holeLength > 1e-9)
  ) return null;

  const axisVector = new THREE.Vector3(...face.surfaceAxis);
  if (!(axisVector.lengthSq() > 1e-18)) return null;
  axisVector.normalize();
  const markerScale = Number.isFinite(scale) && scale > 1e-9 ? scale : 1;
  const shaftRadius = holeRadius * 0.52;
  const axialOverhang = Math.max(holeRadius * 1.15, 0.08 * markerScale);
  const shaftLength = holeLength + axialOverhang * 2;
  const collarRadius = holeRadius * 0.82;
  const collarThickness = Math.max(holeRadius * 0.18, 0.018 * markerScale);
  const center = new THREE.Vector3(...face.center);
  const halfShaft = axisVector.clone().multiplyScalar(shaftLength / 2);

  return {
    center: [...face.center],
    axis: axisVector.toArray() as [number, number, number],
    shaftRadius,
    shaftLength,
    collarRadius,
    collarThickness,
    negativeEnd: center.clone().sub(halfShaft).toArray() as [number, number, number],
    positiveEnd: center.clone().add(halfShaft).toArray() as [number, number, number]
  };
}

export function SupportGlyph({ kind, marker, face, labelPosition, scale = 1 }: { kind: SampleModelKind; marker: ViewerSupportMarker; face: DisplayFace; labelPosition?: [number, number, number]; scale?: number }) {
  const { text: color } = useSceneColors();
  if (isBracketBaseSupport(kind, face.id)) {
    const height = 0.13 * scale;
    const drop = Math.min(marker.stackIndex, 2) * height;
    const position = labelPosition ?? [BRACKET_BASE_SUPPORT_ANCHOR[0], BRACKET_BASE_SUPPORT_ANCHOR[1] - 0.4 - marker.stackIndex * 0.16, BRACKET_BASE_SUPPORT_ANCHOR[2]] as [number, number, number];
    return (
      <group>
        {BRACKET_BASE_SUPPORT_POINTS.map(([x, y, z]) => (
          <mesh key={`${x},${z}`} position={[x, y - height / 2 - drop, z]}>
            <coneGeometry args={[height * 0.42, height, 4]} />
            <meshBasicMaterial color={color} toneMapped={false} />
          </mesh>
        ))}
        <BoundaryLabelLeader anchor={BRACKET_BASE_SUPPORT_ANCHOR} labelPosition={position} color={color} scale={scale} />
        <SceneLabel label={supportLabel(marker)} position={position} scale={scale} />
      </group>
    );
  }

  const holeGeometry = holeSupportGlyphGeometry(face, scale);
  if (holeGeometry) {
    const axis = new THREE.Vector3(...holeGeometry.axis);
    const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    const endOffset = (holeGeometry.shaftLength - holeGeometry.collarThickness) / 2;
    const center = new THREE.Vector3(...holeGeometry.center);
    const negativeCollar = center.clone().addScaledVector(axis, -endOffset).toArray() as [number, number, number];
    const positiveCollar = center.clone().addScaledVector(axis, endOffset).toArray() as [number, number, number];
    const position = labelPosition ?? center.clone()
      .addScaledVector(axis, holeGeometry.shaftLength / 2 + 0.16 * scale)
      .add(new THREE.Vector3(0, 0.12 * scale, 0))
      .toArray() as [number, number, number];
    return (
      <group renderOrder={24}>
        <mesh position={holeGeometry.center} quaternion={quaternion}>
          <cylinderGeometry args={[holeGeometry.shaftRadius, holeGeometry.shaftRadius, holeGeometry.shaftLength, 32]} />
          <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.28} metalness={0.72} roughness={0.24} depthTest={false} depthWrite={false} transparent opacity={0.94} />
        </mesh>
        {[negativeCollar, positiveCollar].map((collarPosition, index) => (
          <mesh key={`${marker.id}-hole-collar-${index}`} position={collarPosition} quaternion={quaternion}>
            <cylinderGeometry args={[holeGeometry.collarRadius, holeGeometry.collarRadius, holeGeometry.collarThickness, 32]} />
            <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.35} metalness={0.62} roughness={0.3} depthTest={false} depthWrite={false} />
          </mesh>
        ))}
        <BoundaryLabelLeader anchor={holeGeometry.positiveEnd} labelPosition={position} color={color} scale={scale} />
        <SceneLabel label={supportLabel(marker)} position={position} scale={scale} />
      </group>
    );
  }

  const normal = new THREE.Vector3(...face.normal).normalize();
  const anchor = supportGlyphAnchor(kind, marker, face, scale);
  const position = labelPosition ?? anchor.clone().add(normal.clone().multiplyScalar(0.32 * scale)).add(new THREE.Vector3(0, 0.14 * scale, 0)).toArray() as [number, number, number];
  return (
    <group>
      <mesh position={anchor.toArray()} rotation={rotationForNormal(face.normal)}>
        <ringGeometry args={[0.088 * scale, 0.108 * scale, 40]} />
        <meshBasicMaterial color={color} transparent opacity={0.92} side={THREE.DoubleSide} toneMapped={false} />
      </mesh>
      <mesh position={anchor.toArray()} rotation={rotationForNormal(face.normal)}>
        <circleGeometry args={[0.026 * scale, 24]} />
        <meshBasicMaterial color={color} transparent opacity={0.85} side={THREE.DoubleSide} toneMapped={false} />
      </mesh>
      <SupportBurstAt position={anchor.toArray()} normal={normal} scale={scale} />
      <BoundaryLabelLeader anchor={anchor.toArray()} labelPosition={position} color={color} scale={scale} />
      <SceneLabel label={supportLabel(marker)} position={position} scale={scale} />
    </group>
  );
}

function SupportBurstAt({ position, normal, scale = 1 }: { position: [number, number, number]; normal: THREE.Vector3; scale?: number }) {
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal.clone().normalize());
  return (
    <group position={position} quaternion={quaternion}>
      <SupportBurst radius={0.11 * scale} scale={scale} />
    </group>
  );
}

function supportLabel(marker: ViewerSupportMarker) {
  return marker.displayLabel;
}

function SupportBurst({ radius, scale = 1 }: { radius: number; scale?: number }) {
  const { text: color } = useSceneColors();
  return (
    <group>
      {[0, Math.PI / 2, Math.PI, Math.PI * 1.5].map((angle) => {
        const x = Math.cos(angle) * radius * 1.9;
        const y = Math.sin(angle) * radius * 1.9;
        return (
          <mesh key={angle} position={[x, y, 0.03 * scale]} rotation={[0, 0, angle - Math.PI / 2]}>
            <coneGeometry args={[0.03 * scale, 0.09 * scale, 3]} />
            <meshBasicMaterial color={color} toneMapped={false} />
          </mesh>
        );
      })}
    </group>
  );
}
