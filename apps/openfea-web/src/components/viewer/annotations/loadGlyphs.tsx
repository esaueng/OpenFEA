import type { DisplayFace } from "@openfea/schema";
import { LOAD_DEFINITIONS } from "@openfea/study-core";
import { Billboard } from "@react-three/drei";
import * as THREE from "three";
import { pointOnAxis } from "../../../bearingFaces";
import { faceNormalIsUsable, loadMarkerViewportPresentation } from "../../../loadPreview";
import type { ViewerLoadMarker } from "../../../workspaceViewTypes";
import type { PullEnds, PullHandleData } from "../PullControls";
import { useSceneColors } from "../viewerContexts";
import { ignoreRays, MarkRing } from "./marks";
import { LabelPlace } from "./sceneLabels";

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
const ARROW_TARGET = 0.09;
/** A pulled arrow keeps room for its head, and does not leave the picture. */
const SHORTEST_STRETCH = 0.4;
const LONGEST_STRETCH = 4;
/** From the end of the arrow to the middle of its handle. */
const HANDLE_GAP = 0.09;
const HANDLE_RIM = 0.105;

/**
 * The arrow of a bearing load, and the direction that leads out of the part
 * there. In a hole it starts on the axis at the mouth the load was picked from
 * and points at the wall that is pressed; on a pin it ends on the side the hub
 * presses. Null when the face does not give its axis.
 */
export function bearingLoadArrow(marker: ViewerLoadMarker, face: DisplayFace, scale = 1): { start: THREE.Vector3; end: THREE.Vector3; outward: THREE.Vector3; isTipFree?: boolean } | null {
  const { surfaceAxis, surfaceRadius: radius, surfaceLength: length } = face;
  const onAxis = LOAD_DEFINITIONS[marker.type].acrossCylinder && surfaceAxis && radius ? pointOnAxis(face, surfaceAxis) : null;
  if (!onAxis || !surfaceAxis || !radius) return null;
  const direction = markerDirectionInModelSpace(marker);
  const axis = new THREE.Vector3(...surfaceAxis);
  const center = new THREE.Vector3(...onAxis);
  const picked = marker.point ? new THREE.Vector3(...marker.point).sub(center).dot(axis) : 0;
  const arrow = direction.clone().multiplyScalar(arrowLength(marker, scale));
  if (!face.interiorSurface) {
    const along = length ? THREE.MathUtils.clamp(picked, -length / 2, length / 2) : 0;
    const end = center.addScaledVector(axis, along).addScaledVector(direction, -radius - 0.03 * scale);
    return { start: end.clone().sub(arrow), end, outward: direction.clone().negate() };
  }
  const outward = length && picked < 0 ? axis.clone().negate() : axis;
  const mouth = center.addScaledVector(outward, (length ?? 0) / 2 + 0.08 * scale);
  // On a result it ends at the wall, where the stress beyond it is what counts.
  const isTipFree = marker.factor === undefined && radius <= ARROW_LENGTH * scale;
  const end = mouth.addScaledVector(direction, isTipFree ? arrow.length() : radius);
  return { start: end.clone().sub(arrow), end, outward, isTipFree };
}

/** The way the arrow of a load points, unless it is a bearing load. A pressure all round a hole or pin has no single direction, so it has no arrow. */
export function loadArrowDirection(marker: ViewerLoadMarker, face: DisplayFace): THREE.Vector3 {
  if (LOAD_DEFINITIONS[marker.type].alongFaceNormal && (face.surfaceType === "cylindrical" || !faceNormalIsUsable(face))) return new THREE.Vector3();
  const direction = marker.directionLabel === "Normal" ? new THREE.Vector3(...face.normal).normalize() : markerDirectionInModelSpace(marker);
  // A combination with a negative factor turns the load round.
  return (marker.factor ?? 1) < 0 ? direction.negate() : direction;
}

const drawnStretch = ({ stretch = 1 }: ViewerLoadMarker) => THREE.MathUtils.clamp(stretch, SHORTEST_STRETCH, LONGEST_STRETCH);

const arrowLength = (marker: ViewerLoadMarker, scale: number): number => ARROW_LENGTH * scale * drawnStretch(marker);

/** The ends of an arrow for the one who pulls it: a load that pushes on its face is pulled at its tail, one that leads away from it at its tip. */
export function pullEnds({ start, end, isTipFree = false }: { start: THREE.Vector3; end: THREE.Vector3; isTipFree?: boolean }, outward: THREE.Vector3, gap: number): PullEnds {
  const [fixed, last] = isTipFree || end.clone().sub(start).dot(outward) > 1e-6 ? [start, end] : [end, start];
  return { fixed, free: last.clone().add(last.clone().sub(fixed).setLength(gap)) };
}

function markerDirectionInModelSpace(marker: ViewerLoadMarker) {
  return new THREE.Vector3(...marker.direction).normalize();
}

export function LoadGlyph({ marker, face, scale = 1, hasHandle = false }: { marker: ViewerLoadMarker; face: DisplayFace; scale?: number; hasHandle?: boolean }) {
  const { name, text, showArrow, showRing } = loadMarkerViewportPresentation(marker);
  const tone = marker.isOutOfCase ? "muted" : "load";
  const bearing = bearingLoadArrow(marker, face, scale);
  const normal = bearing?.outward ?? holeMouth(marker, face)?.outward ?? new THREE.Vector3(...face.normal).normalize();
  const center = new THREE.Vector3(...loadMarkerAnchor(marker, face));
  const arrowOf = (of: ViewerLoadMarker) => bearingLoadArrow(of, face, scale) ?? arrowPointsOutsideSurface(loadGlyphSurfacePoint(of, face, scale), normal, loadArrowDirection(of, face), arrowLength(of, scale), 0.12 * scale);
  const arrow = arrowOf(marker);
  const { start, end } = arrow;
  const { holdsToStretch } = marker;
  const isHoldsToDrawn = showArrow && holdsToStretch !== undefined && holdsToStretch >= SHORTEST_STRETCH && holdsToStretch <= LONGEST_STRETCH;
  return (
    <group>
      {showArrow && <ArrowGlyph start={start} end={end} edited={marker.edited} isSetBack={marker.isOutOfCase} dashed={marker.value === undefined && !marker.fromStudy} scale={scale} />}
      {hasHandle && showArrow && start.distanceTo(end) > 0.001 && <PullHandle ends={pullEnds(arrow, normal, HANDLE_GAP * scale)} tone={tone} scale={scale} />}
      {isHoldsToDrawn && <HoldsToMark free={pullEnds(arrow, normal, 0).free} at={pullEnds(arrowOf({ ...marker, stretch: holdsToStretch }), normal, 0).free} axis={end.clone().sub(start)} isPassed={(marker.stretch ?? 1) > holdsToStretch} scale={scale} />}
      {showRing && <AnchorRing tone={tone} anchor={center} inner={0.045} outer={0.072} scale={scale} />}
      {marker.edited && !showArrow && <AnchorRing tone={tone} anchor={center} inner={0.1} outer={0.13} scale={scale} />}
      <LabelPlace position={(showArrow ? start : center).toArray()} label={{ id: `load:${marker.id}`, name, text, tone, inside: showRing }} />
    </group>
  );
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);

/** A ring where the free end of the arrow is when the load is as large as the goal allows. */
function HoldsToMark({ free, at, axis, isPassed, scale }: { free: THREE.Vector3; at: THREE.Vector3; axis: THREE.Vector3; isPassed: boolean; scale: number }) {
  const colors = useSceneColors();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(Z_AXIS, axis.clone().normalize());
  const lead = at.clone().sub(free);
  const color = isPassed ? colors.warning : colors.text;
  return (
    <group userData={{ openfeaHoldsTo: true }}>
      <mesh position={at.toArray()} quaternion={quaternion} raycast={ignoreRays}>
        <torusGeometry args={[0.13 * scale, 0.018 * scale, 12, 40]} />
        <meshBasicMaterial color={color} toneMapped={false} />
      </mesh>
      {/* Where the arrow does not reach it yet, a thin line leads there. */}
      {!isPassed && lead.length() > 1e-6 ? (
        <group quaternion={new THREE.Quaternion().setFromUnitVectors(Z_AXIS, lead.clone().normalize())} position={free.clone().lerp(at, 0.5).toArray()}>
          <mesh rotation={[Math.PI / 2, 0, 0]} raycast={ignoreRays}>
            <cylinderGeometry args={[0.008 * scale, 0.008 * scale, lead.length(), 8]} />
            <meshBasicMaterial color={color} toneMapped={false} />
          </mesh>
        </group>
      ) : null}
    </group>
  );
}

/** Where an arrow is taken hold of: a ball with a rim. The part hides it like the arrow. */
function PullHandle({ ends, tone, scale }: { ends: PullEnds; tone: "load" | "muted"; scale: number }) {
  const colors = useSceneColors();
  return (
    <group userData={{ openfeaPull: { ...ends, radius: HANDLE_RIM * scale } } satisfies PullHandleData}>
      {[{ radius: 0.07, color: colors.ground, side: THREE.FrontSide }, { radius: HANDLE_RIM, color: colors[tone], side: THREE.BackSide }].map(({ radius, color, side }) => (
        <mesh key={side} position={ends.free.toArray()} raycast={ignoreRays}>
          <sphereGeometry args={[radius * scale, 24, 16]} />
          <meshBasicMaterial color={color} side={side} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function AnchorRing({ tone, anchor, inner, outer, scale }: { tone: "load" | "muted"; anchor: THREE.Vector3; inner: number; outer: number; scale: number }) {
  return (
    <Billboard position={anchor.toArray()}>
      <group scale={scale}>
        <MarkRing tone={tone} inner={inner} outer={outer} />
      </group>
    </Billboard>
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

/** The pieces of a shaft: where they stand along it, and how much of it they are. */
const SOLID = [{ middle: 0.5, share: 1 }];
const DASHES = [{ middle: 0.13, share: 0.26 }, { middle: 0.65, share: 0.26 }];

/** An arrow without a size is dashed. Drawn twice: the second arrow, a little larger and inside out, is the outline that sets the first off from the part. */
function ArrowGlyph({ start, end, edited = false, isSetBack = false, dashed, scale }: { start: THREE.Vector3; end: THREE.Vector3; edited?: boolean; isSetBack?: boolean; dashed: boolean; scale: number }) {
  const colors = useSceneColors();
  const direction = end.clone().sub(start);
  if (direction.length() < 0.001) return null;
  const unitDirection = direction.clone().normalize();
  const shaftRadius = (edited ? 0.036 : 0.02) * scale;
  const headRadius = (edited ? 0.1 : 0.072) * scale;
  const headLength = 0.2 * scale;
  const shaftEnd = end.clone().addScaledVector(unitDirection, -headLength * 0.72);
  const shaftLength = Math.max(0.001, shaftEnd.distanceTo(start));
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), unitDirection);
  const coneCenter = end.clone().addScaledVector(unitDirection, -headLength * 0.5);
  const drawn = [{ grow: 0, color: isSetBack ? colors.muted : colors.load, side: THREE.FrontSide }, { grow: 0.012 * scale, color: colors.ground, side: THREE.BackSide }].map(({ grow, color, side }) => (
    <group key={side}>
      {(dashed ? DASHES : SOLID).map(({ middle, share }) => (
        <mesh key={middle} position={start.clone().lerp(shaftEnd, middle).toArray()} quaternion={quaternion}>
          <cylinderGeometry args={[shaftRadius + grow, shaftRadius + grow, shaftLength * share + 2 * grow, 16]} />
          <meshBasicMaterial color={color} side={side} toneMapped={false} />
        </mesh>
      ))}
      <mesh position={coneCenter.clone().addScaledVector(unitDirection, grow).toArray()} quaternion={quaternion}>
        <coneGeometry args={[headRadius + 1.4 * grow, headLength + 4 * grow, 24]} />
        <meshBasicMaterial color={color} side={side} toneMapped={false} />
      </mesh>
    </group>
  ));
  return (
    <group userData={{ openfeaArrow: [start, end] }}>
      {drawn}
      {/* The shaft alone is too thin to hit. */}
      <mesh position={start.clone().lerp(end, 0.5).toArray()} quaternion={quaternion} visible={false}>
        <cylinderGeometry args={[ARROW_TARGET * scale, ARROW_TARGET * scale, start.distanceTo(end), 8]} />
      </mesh>
    </group>
  );
}
