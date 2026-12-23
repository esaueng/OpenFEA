import type { DisplayFace } from "@openfea/schema";
import * as THREE from "three";
import { BRACKET_DISPLAY } from "../../../bracketDisplayGeometry";
import type { SampleModelKind } from "../../../modelSelection";
import type { ViewerSupportMarker } from "../../../workspaceViewTypes";
import { useSceneColors } from "../viewerContexts";
import { MarkRing } from "./marks";
import { BoundaryLabelLeader, SceneLabel } from "./sceneLabels";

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

export interface HoleSupportRings {
  axis: [number, number, number];
  /** Wider than the hole, so the hole stays in sight. */
  innerRadius: number;
  /** Just above the part at each end of the hole, the end against the axis first. */
  ends: [[number, number, number], [number, number, number]];
}

/** Where the rings of a held STEP hole go: around it, at both of its ends. */
export function holeSupportRings(face: DisplayFace, scale = 1): HoleSupportRings | null {
  const { surfaceRadius: radius = 0, surfaceLength: length = 0 } = face;
  if (face.surfaceType !== "cylindrical" || !face.interiorSurface || !face.surfaceAxis || !(radius > 0 && length > 0)) return null;
  const axis = new THREE.Vector3(...face.surfaceAxis).normalize();
  const end = (side: 1 | -1) => new THREE.Vector3(...face.center).addScaledVector(axis, side * (length / 2 + 0.02 * scale)).toArray();
  return { axis: axis.toArray(), innerRadius: radius + 0.02 * scale, ends: [end(-1), end(1)] };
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

  const hole = holeSupportRings(face, scale);
  if (hole) {
    const axis = new THREE.Vector3(...hole.axis);
    const position = labelPosition ?? new THREE.Vector3(...hole.ends[1]).addScaledVector(axis, 0.32 * scale).add(new THREE.Vector3(0, 0.14 * scale, 0)).toArray();
    const labelSide = new THREE.Vector3(...position).sub(new THREE.Vector3(...face.center)).dot(axis);
    return (
      <group>
        <SupportSign position={hole.ends[0]} normal={axis.clone().negate()} innerRadius={hole.innerRadius / scale} scale={scale} />
        <SupportSign position={hole.ends[1]} normal={axis} innerRadius={hole.innerRadius / scale} scale={scale} />
        <BoundaryLabelLeader anchor={hole.ends[labelSide < 0 ? 0 : 1]} labelPosition={position} color={color} scale={scale} />
        <SceneLabel label={supportLabel(marker)} position={position} scale={scale} />
      </group>
    );
  }

  const normal = new THREE.Vector3(...face.normal).normalize();
  const anchor = supportGlyphAnchor(kind, marker, face, scale);
  const position = labelPosition ?? anchor.clone().add(normal.clone().multiplyScalar(0.32 * scale)).add(new THREE.Vector3(0, 0.14 * scale, 0)).toArray() as [number, number, number];
  return (
    <group>
      <SupportSign position={anchor.toArray()} normal={normal} innerRadius={0.088} dot scale={scale} />
      <BoundaryLabelLeader anchor={anchor.toArray()} labelPosition={position} color={color} scale={scale} />
      <SceneLabel label={supportLabel(marker)} position={position} scale={scale} />
    </group>
  );
}

function supportLabel(marker: ViewerSupportMarker) {
  return marker.displayLabel;
}

/** A ring with four teeth that point away from it. */
function SupportSign({ position, normal, innerRadius, dot = false, scale }: { position: [number, number, number]; normal: THREE.Vector3; innerRadius: number; dot?: boolean; scale: number }) {
  const { ground, text } = useSceneColors();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
  const reach = innerRadius + 0.121;
  return (
    <group position={position} quaternion={quaternion} scale={scale}>
      <MarkRing inner={innerRadius} outer={innerRadius + 0.02} depthTest />
      {dot && <MarkRing inner={0} outer={0.026} depthTest />}
      {[0, Math.PI / 2, Math.PI, Math.PI * 1.5].map((angle) => (
        <group key={angle} position={[Math.cos(angle) * reach, Math.sin(angle) * reach, 0.03]} rotation={[0, 0, angle - Math.PI / 2]}>
          <mesh>
            <coneGeometry args={[0.03, 0.09, 3]} />
            <meshBasicMaterial color={text} toneMapped={false} />
          </mesh>
          <mesh>
            <coneGeometry args={[0.05, 0.13, 3]} />
            <meshBasicMaterial color={ground} side={THREE.BackSide} toneMapped={false} />
          </mesh>
        </group>
      ))}
    </group>
  );
}
