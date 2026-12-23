import type { DisplayModel } from "@openfea/schema";
import { Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useRef, useState } from "react";
import * as THREE from "three";
import { dimensionValuesForDisplayModel } from "../../../modelDimensions";
import type { ViewMode } from "../../../workspaceViewTypes";
import { boundaryMarkerScale, dimensionBoundsForDisplayModel, modelKindForDisplayModel, solverSurfaceDisplayBoundsForDisplayModel } from "../model/displayModelBounds";
import { useSceneColors } from "../viewerContexts";
import { LabelPlace } from "./sceneLabels";

export function shouldShowDimensionOverlay(showDimensions: boolean, viewMode: ViewMode) {
  return showDimensions && viewMode !== "results";
}

function formatDimensionLabel(value: number, units: string) {
  const formatted = Number.isInteger(value) ? `${value}` : value.toFixed(1);
  return `${formatted} ${units}`;
}

type Side = -1 | 1;
/** An edge of the box along one axis: its side of the box in each other axis, in order. Null where the view looks along the axis. */
type Edge = readonly [Side, Side] | null;

const AXES = [0, 1, 2] as const;
const EDGES: ReadonlyArray<NonNullable<Edge>> = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

/** The overall sizes, each along the edge of the part that outlines it in the view, so that its line stands clear of the part from every side. */
export function ModelDimensionOverlay({ displayModel, uploadedPreviewBounds }: { displayModel: DisplayModel; uploadedPreviewBounds: THREE.Box3 | null }) {
  const group = useRef<THREE.Group>(null);
  const [edges, setEdges] = useState<readonly Edge[]>([null, null, null]);
  const dimensionValues = displayModel.dimensions ? dimensionValuesForDisplayModel(displayModel) : null;
  const uploaded = modelKindForDisplayModel(displayModel) === "uploaded";
  // The body that the sizes describe: a payload that rests on it is not part of it.
  const bounds = solverSurfaceDisplayBoundsForDisplayModel(displayModel, uploadedPreviewBounds);
  // The lines stay clear of everything that is drawn, the payload included.
  const drawn = uploaded && uploadedPreviewBounds ? uploadedPreviewBounds : dimensionBoundsForDisplayModel(displayModel);
  const scale = boundaryMarkerScale(drawn);
  const room = drawn?.clone().expandByScalar(0.16 * scale);

  useFrame(({ camera }) => {
    if (!group.current || !room) return;
    group.current.updateWorldMatrix(true, false);
    const next = AXES.map((axis) => outliningEdge(room, axis, camera, group.current!.matrixWorld));
    if (String(next) !== String(edges)) setEdges(next);
  });
  if (!dimensionValues || !bounds || !room) return null;

  // The overlay renders in the model's local frame. Samples are drawn Y up, so
  // there local y carries the height that the user reads as Z.
  const { x, y, z, units } = dimensionValues;
  const sizes = uploaded ? [["X", x], ["Y", y], ["Z", z]] as const : [["X", x], ["Z", z], ["Y", y]] as const;
  return (
    <group ref={group} renderOrder={20}>
      {AXES.map((axis) => {
        const edge = edges[axis];
        if (!edge) return null;
        const start = pointOnEdge(room, axis, edge).setComponent(axis, bounds.min.getComponent(axis));
        const end = start.clone().setComponent(axis, bounds.max.getComponent(axis));
        const [letter, value] = sizes[axis];
        // At another edge it is a new label, which takes the best place there.
        return <DimensionLine key={axis} id={`size:${axis}:${edge}`} start={start} end={end} label={`${letter} ${formatDimensionLabel(value, units)}`} scale={scale} />;
      })}
    </group>
  );
}

const othersOf = (axis: number) => AXES.filter((other) => other !== axis);

/** The middle of an edge. */
function pointOnEdge(box: THREE.Box3, axis: number, edge: NonNullable<Edge>): THREE.Vector3 {
  const point = box.getCenter(new THREE.Vector3());
  othersOf(axis).forEach((other, index) => point.setComponent(other, (edge[index] === 1 ? box.max : box.min).getComponent(other)));
  return point;
}

/** An edge between a face of the box that the camera sees and one that it does not see: the lowest, or the one at the right. */
function outliningEdge(box: THREE.Box3, axis: number, camera: THREE.Camera, toWorld: THREE.Matrix4): Edge {
  const toLocal = toWorld.clone().invert();
  const eye = camera instanceof THREE.OrthographicCamera
    ? camera.getWorldDirection(new THREE.Vector3()).transformDirection(toLocal).multiplyScalar(-1e3 * box.getSize(new THREE.Vector3()).length()).add(box.getCenter(new THREE.Vector3()))
    : camera.position.clone().applyMatrix4(toLocal);
  const others = othersOf(axis);
  const isSeen = (other: number, side: Side) => side * (eye.getComponent(other) - (side === 1 ? box.max : box.min).getComponent(other)) > 0;
  let best: Edge = null;
  let bestScore = -Infinity;
  for (const edge of EDGES) {
    if (isSeen(others[0]!, edge[0]) === isSeen(others[1]!, edge[1])) continue;
    const { x, y } = pointOnEdge(box, axis, edge).applyMatrix4(toWorld).project(camera);
    if (x - 2 * y > bestScore) [best, bestScore] = [edge, x - 2 * y];
  }
  return best;
}

function DimensionLine({ id, start, end, label, scale }: { id: string; start: THREE.Vector3; end: THREE.Vector3; label: string; scale: number }) {
  const { text: color } = useSceneColors();
  const tangent = end.clone().sub(start).normalize();
  return (
    <group>
      <Line points={[start, end]} color={color} lineWidth={1.3} transparent opacity={0.9} />
      <DimensionArrowhead position={start} direction={tangent.clone().negate()} scale={scale} />
      <DimensionArrowhead position={end} direction={tangent} scale={scale} />
      <LabelPlace position={start.clone().lerp(end, 0.5).toArray()} label={{ id, text: label }} />
    </group>
  );
}

// Slender cone pointing outward along the dimension line, as in a drawing.
function DimensionArrowhead({ position, direction, scale }: { position: THREE.Vector3; direction: THREE.Vector3; scale: number }) {
  const { text: color } = useSceneColors();
  const length = 0.075 * scale;
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  return (
    <mesh position={position.clone().addScaledVector(direction, -length / 2)} quaternion={quaternion}>
      <coneGeometry args={[0.02 * scale, length, 12]} />
      <meshBasicMaterial color={color} depthTest={false} toneMapped={false} transparent opacity={0.92} />
    </mesh>
  );
}
