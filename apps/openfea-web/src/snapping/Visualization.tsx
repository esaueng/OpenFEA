import { Billboard } from "@react-three/drei";
import { SceneLabelText } from "../components/SceneLabelText";
import * as THREE from "three";
import { MarkLine, MarkRing } from "../components/viewer/annotations/marks";
import { useSceneColors } from "../components/viewer/viewerContexts";
import type { HoveredEntity, SnapMeasurement, SnapResult, Vec3 } from "./types";

export const SNAP_OVERLAY_USER_DATA_KEY = "openfeaSnapOverlay";

export function snapOverlayUserData() {
  return { [SNAP_OVERLAY_USER_DATA_KEY]: true };
}

export function isSnapOverlayObject(object: THREE.Object3D | null | undefined) {
  let current: THREE.Object3D | null | undefined = object;
  while (current) {
    if (current.userData[SNAP_OVERLAY_USER_DATA_KEY] === true) return true;
    current = current.parent;
  }
  return false;
}

export function disableSnapOverlayRaycast(_raycaster?: THREE.Raycaster, _intersections?: THREE.Intersection[]) {
  // Snap helpers are visual affordances only; model geometry must remain the pick target.
}

export function SnapVisualization({ result, mode }: { result: SnapResult | null; mode: "loads" | "supports" }) {
  if (!result) return null;
  return (
    <group renderOrder={40} userData={snapOverlayUserData()}>
      <HoveredEntityHighlight entity={result.hovered} />
      <SnapConstructionGuides result={result} />
      <SnapMeasurementGuides result={result} />
      <SnapIndicator result={result} />
      {mode === "loads" ? <SnapForcePreview result={result} /> : <SnapSupportPreview result={result} />}
    </group>
  );
}

export function snapMeasurementGuides(result: SnapResult): SnapMeasurement[] {
  return result.measurements ?? [];
}

export interface SnapMeasurementRuler {
  line: [Vec3, Vec3];
  ticks: Array<[Vec3, Vec3]>;
  labelPosition: Vec3;
  label: string;
  lineWidth: number;
  opacity: number;
  fontSize: number;
  outlineWidth: number;
  maxWidth: number;
}

export interface SnapConstructionGuide {
  kind: "centerline" | "alignment" | "midpoint-tick";
  points: [Vec3, Vec3];
  lineWidth: number;
  opacity: number;
}

export function snapConstructionGuides(result: SnapResult): SnapConstructionGuide[] {
  if (result.hovered.type === "edge" && result.hovered.endpoints) {
    return [
      { kind: "alignment", points: result.hovered.endpoints, lineWidth: 3.4, opacity: 0.88 },
      { kind: "midpoint-tick", points: midpointTick(result), lineWidth: 3, opacity: 0.96 }
    ];
  }

  const [firstAxis, secondAxis] = faceGuideAxes(result.hovered.normal ?? result.direction);
  const origin = new THREE.Vector3(...result.hovered.position);
  const halfLength = 0.46;
  return [firstAxis, secondAxis].map((axis) => ({
    kind: "centerline" as const,
    points: [
      origin.clone().add(axis.clone().multiplyScalar(-halfLength)).toArray() as Vec3,
      origin.clone().add(axis.clone().multiplyScalar(halfLength)).toArray() as Vec3
    ],
    lineWidth: 2.2,
    opacity: 0.72
  }));
}

function SnapConstructionGuides({ result }: { result: SnapResult }) {
  return (
    <group>
      {snapConstructionGuides(result).map((guide, index) => (
        <MarkLine key={`${guide.kind}-${index}`} points={guide.points} lineWidth={guide.lineWidth} opacity={guide.opacity} />
      ))}
    </group>
  );
}

function SnapMeasurementGuides({ result }: { result: SnapResult }) {
  return (
    <group>
      {snapMeasurementGuides(result).map((measurement, index) => (
        <EdgeDistanceGuide key={`${measurement.kind}-${index}`} measurement={measurement} normal={result.hovered.normal ?? result.direction} />
      ))}
    </group>
  );
}

function EdgeDistanceGuide({ measurement, normal }: { measurement: SnapMeasurement; normal: Vec3 }) {
  const ruler = snapMeasurementRuler(measurement, normal);
  const { ground, text } = useSceneColors();
  return (
    <group>
      <MarkLine points={ruler.line} lineWidth={ruler.lineWidth} opacity={ruler.opacity} />
      {ruler.ticks.map((tick, index) => (
        <MarkLine key={`tick-${index}`} points={tick} lineWidth={ruler.lineWidth} opacity={ruler.opacity} />
      ))}
      <Billboard position={ruler.labelPosition}>
        <SceneLabelText
          renderOrder={52}
          anchorX="center"
          anchorY="middle"
          color={text}
          material-depthTest={false}
          material-depthWrite={false}
          material-toneMapped={false}
          fontSize={ruler.fontSize}
          letterSpacing={0}
          maxWidth={ruler.maxWidth}
          outlineColor={ground}
          outlineOpacity={1}
          outlineWidth={ruler.outlineWidth}
          raycast={disableSnapOverlayRaycast}
        >
          {ruler.label}
        </SceneLabelText>
      </Billboard>
    </group>
  );
}

export function snapMeasurementRuler(measurement: SnapMeasurement, normal: Vec3): SnapMeasurementRuler {
  const start = new THREE.Vector3(...measurement.start);
  const end = new THREE.Vector3(...measurement.end);
  const faceNormal = new THREE.Vector3(...normal).normalize();
  const lineDirection = end.clone().sub(start).normalize();
  const tickDirection = rulerTickDirection(faceNormal, lineDirection);
  const lift = faceNormal.clone().multiplyScalar(0.014);
  const labelOffset = tickDirection.clone().multiplyScalar(0.066).add(faceNormal.clone().multiplyScalar(0.022));
  const liftedStart = start.clone().add(lift);
  const liftedEnd = end.clone().add(lift);
  const midpoint = liftedStart.clone().add(liftedEnd).multiplyScalar(0.5);
  return {
    line: [liftedStart.toArray() as Vec3, liftedEnd.toArray() as Vec3],
    ticks: [
      rulerTick(liftedStart, tickDirection, 0.04),
      rulerTick(midpoint, tickDirection, 0.026),
      rulerTick(liftedEnd, tickDirection, 0.04)
    ],
    labelPosition: midpoint.add(labelOffset).toArray() as Vec3,
    label: measurement.label,
    lineWidth: 1.15,
    opacity: 0.62,
    fontSize: 0.052,
    outlineWidth: 0.01,
    maxWidth: 0.8
  };
}

function rulerTick(origin: THREE.Vector3, direction: THREE.Vector3, halfLength: number): [Vec3, Vec3] {
  return [
    origin.clone().add(direction.clone().multiplyScalar(-halfLength)).toArray() as Vec3,
    origin.clone().add(direction.clone().multiplyScalar(halfLength)).toArray() as Vec3
  ];
}

function rulerTickDirection(normal: THREE.Vector3, lineDirection: THREE.Vector3) {
  const tickDirection = new THREE.Vector3().crossVectors(normal, lineDirection).normalize();
  if (tickDirection.lengthSq() < 0.001) return perpendicularAxis(lineDirection);
  return tickDirection;
}

export function HoveredEntityHighlight({ entity }: { entity: HoveredEntity }) {
  if (entity.type === "edge" && entity.endpoints) return <MarkLine points={entity.endpoints} lineWidth={3} opacity={0.92} />;
  return (
    <Billboard position={entity.position}>
      <MarkRing inner={0.05} outer={0.07} />
    </Billboard>
  );
}

export const SNAP_INDICATOR = { ringInnerRadius: 0.032, ringOuterRadius: 0.044, ringOpacity: 0.88, dotRadius: 0.013, dotOpacity: 0.95 };
export const SNAP_PREVIEW_ARROW = { length: 0.28, lineWidth: 1.45, opacity: 0.58 };

export function SnapIndicator({ result }: { result: SnapResult }) {
  return (
    <Billboard position={result.rawSnapPoint}>
      <MarkRing inner={SNAP_INDICATOR.ringInnerRadius} outer={SNAP_INDICATOR.ringOuterRadius} opacity={SNAP_INDICATOR.ringOpacity} />
      <MarkRing inner={0} outer={SNAP_INDICATOR.dotRadius} opacity={SNAP_INDICATOR.dotOpacity} />
    </Billboard>
  );
}

export function SnapForcePreview({ result }: { result: SnapResult }) {
  const end = new THREE.Vector3(...result.rawSnapPoint);
  const start = end.clone().addScaledVector(new THREE.Vector3(...result.direction).normalize(), -SNAP_PREVIEW_ARROW.length);
  return <MarkLine tone="load" points={[start.toArray(), end.toArray()]} lineWidth={SNAP_PREVIEW_ARROW.lineWidth} opacity={SNAP_PREVIEW_ARROW.opacity} />;
}

export function SnapSupportPreview({ result }: { result: SnapResult }) {
  const normal = new THREE.Vector3(...result.direction).normalize();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
  return (
    <group position={result.rawSnapPoint} quaternion={quaternion}>
      <MarkRing inner={0.078} outer={0.095} />
      <MarkLine points={[[-0.11, -0.11, 0.01], [0.11, 0.11, 0.01]]} lineWidth={2} />
      <MarkLine points={[[0.11, -0.11, 0.01], [-0.11, 0.11, 0.01]]} lineWidth={2} />
    </group>
  );
}

function midpointTick(result: SnapResult): [Vec3, Vec3] {
  const endpoints = result.hovered.endpoints;
  if (!endpoints) return [result.rawSnapPoint, result.rawSnapPoint];
  const edgeDirection = new THREE.Vector3(...endpoints[1]).sub(new THREE.Vector3(...endpoints[0])).normalize();
  const faceNormal = new THREE.Vector3(...(result.hovered.normal ?? [0, 0, 1])).normalize();
  let tickDirection = new THREE.Vector3().crossVectors(faceNormal, edgeDirection).normalize();
  if (tickDirection.lengthSq() < 0.001) tickDirection = perpendicularAxis(edgeDirection);
  const origin = new THREE.Vector3(...result.rawSnapPoint);
  return [
    origin.clone().add(tickDirection.clone().multiplyScalar(-0.14)).toArray() as Vec3,
    origin.clone().add(tickDirection.clone().multiplyScalar(0.14)).toArray() as Vec3
  ];
}

function faceGuideAxes(normalValue: Vec3): [THREE.Vector3, THREE.Vector3] {
  const normal = new THREE.Vector3(...normalValue).normalize();
  const reference = Math.abs(normal.z) > 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  const firstAxis = new THREE.Vector3().crossVectors(reference, normal).normalize();
  const secondAxis = new THREE.Vector3().crossVectors(normal, firstAxis).normalize();
  return [firstAxis, secondAxis];
}

function perpendicularAxis(axis: THREE.Vector3) {
  const reference = Math.abs(axis.z) > 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  return new THREE.Vector3().crossVectors(axis, reference).normalize();
}
