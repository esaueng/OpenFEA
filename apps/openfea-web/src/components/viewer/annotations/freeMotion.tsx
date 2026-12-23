import * as THREE from "three";
import type { FreeMovement } from "../../../freeMovements";
import type { FreeBody } from "../../../setupFindings";
import { useSceneColors } from "../viewerContexts";
import { ignoreRays, MarkLine } from "./marks";
import { LabelPlace, type SceneLabel } from "./sceneLabels";

/** An arc leaves this much of the circle open, so that it reads as a turn. */
const ARC = 1.5 * Math.PI;
const ARC_STEPS = 36;

/** How a body can still move: a double arrow through it for a slide, an arc about the axis for a turn. */
export function FreeMotion({ id, body: { text, center, radius, movements } }: { id: string; body: FreeBody }) {
  // More than three arrows at one place cannot be told apart.
  const drawn = movements.length > 3 ? movements.filter(({ kind }) => kind === "slide") : movements;
  const label: SceneLabel = { id: `free:${id}`, name: text, tone: "warning", inside: true };
  return (
    <group userData={{ openfeaCaptureExclude: true }}>
      {drawn.map((movement, index) => {
        const points = movement.kind === "slide" ? slidePoints(movement, center, radius) : turnPoints(movement, center, radius);
        return <DoubleArrow key={index} points={points} headLength={0.22 * radius} label={index === 0 ? label : undefined} />;
      })}
    </group>
  );
}

function slidePoints({ direction }: FreeMovement, center: THREE.Vector3Tuple, radius: number): THREE.Vector3[] {
  // The radius is a quarter of the diagonal of the body, so both ends stand out of it.
  const reach = new THREE.Vector3(...direction).setLength(2.3 * radius);
  const middle = new THREE.Vector3(...center);
  return [middle.clone().sub(reach), middle.add(reach)];
}

function turnPoints({ direction, point = [0, 0, 0] }: FreeMovement, center: THREE.Vector3Tuple, radius: number): THREE.Vector3[] {
  const axis = new THREE.Vector3(...direction).normalize();
  const onAxis = new THREE.Vector3(...point);
  // Beside the middle of the body.
  const middle = onAxis.addScaledVector(axis, new THREE.Vector3(...center).sub(onAxis).dot(axis));
  const start = new THREE.Vector3(1, 0, 0).cross(axis);
  if (start.lengthSq() < 0.01) start.set(0, 1, 0).cross(axis);
  start.setLength(0.7 * radius);
  return Array.from({ length: ARC_STEPS + 1 }, (_, step) => start.clone().applyAxisAngle(axis, (step / ARC_STEPS) * ARC).add(middle));
}

function DoubleArrow({ points, headLength, label }: { points: THREE.Vector3[]; headLength: number; label?: SceneLabel }) {
  // What stands in the view keeps clear of the line between these.
  const corners = points.length > 2 ? points.filter((_, step) => step % 6 === 0) : points;
  const ends = [[points[0]!, points[1]!], [points.at(-1)!, points.at(-2)!]] as const;
  return (
    <>
      <MarkLine points={points.map((point) => point.toArray())} lineWidth={3} tone="warning" depthTest={false} />
      {ends.map(([tip, before], end) => (
        <ArrowHead key={end} tip={tip} direction={tip.clone().sub(before).normalize()} length={headLength} />
      ))}
      {corners.slice(1).map((corner, index) => <group key={index} userData={{ openfeaArrow: [corners[index]!, corner] }} />)}
      {label ? ends.map(([tip], end) => <LabelPlace key={end} position={tip.toArray()} label={label} />) : null}
    </>
  );
}

function ArrowHead({ tip, direction, length }: { tip: THREE.Vector3; direction: THREE.Vector3; length: number }) {
  const { ground, warning } = useSceneColors();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  return (
    <group position={tip.clone().addScaledVector(direction, -length / 2)} quaternion={quaternion}>
      <mesh renderOrder={22} raycast={ignoreRays} position={[0, 0.1 * length, 0]}>
        <coneGeometry args={[0.4 * length, 1.2 * length, 20]} />
        <meshBasicMaterial color={ground} depthTest={false} transparent toneMapped={false} />
      </mesh>
      <mesh renderOrder={23} raycast={ignoreRays}>
        <coneGeometry args={[0.3 * length, length, 20]} />
        <meshBasicMaterial color={warning} depthTest={false} transparent toneMapped={false} />
      </mesh>
    </group>
  );
}
