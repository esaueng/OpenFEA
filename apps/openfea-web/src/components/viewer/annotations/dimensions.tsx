import type { DisplayModel } from "@openfea/schema";
import { Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useContext, useRef } from "react";
import * as THREE from "three";
import { dimensionValuesForDisplayModel } from "../../../modelDimensions";
import type { ViewMode } from "../../../workspaceViewTypes";
import { SceneLabelText } from "../../SceneLabelText";
import { boundaryMarkerScale, dimensionBoundsForDisplayModel, modelKindForDisplayModel, solverSurfaceDisplayBoundsForDisplayModel } from "../model/displayModelBounds";
import { SceneThemeContext } from "../viewerContexts";
import { sceneLabelColors } from "./sceneLabels";

export function shouldShowDimensionOverlay(showDimensions: boolean, viewMode: ViewMode) {
  return showDimensions && viewMode !== "results";
}

function formatDimensionLabel(value: number, units: string) {
  const formatted = Number.isInteger(value) ? `${value}` : value.toFixed(1);
  return `${formatted} ${units}`;
}

export function ModelDimensionOverlay({ displayModel, uploadedPreviewBounds }: { displayModel: DisplayModel; uploadedPreviewBounds: THREE.Box3 | null }) {
  const dimensions = displayModel.dimensions;
  const dimensionValues = dimensionValuesForDisplayModel(displayModel);
  const uploaded = modelKindForDisplayModel(displayModel) === "uploaded";
  // The body that the sizes describe: a payload that rests on it is not part of it.
  const bounds = solverSurfaceDisplayBoundsForDisplayModel(displayModel, uploadedPreviewBounds);
  // The lines stay clear of everything that is drawn, the payload included.
  const drawn = uploaded && uploadedPreviewBounds ? uploadedPreviewBounds : dimensionBoundsForDisplayModel(displayModel);
  if (!dimensions || !dimensionValues || !bounds || !drawn) return null;

  const scale = boundaryMarkerScale(drawn);
  const min = bounds.min;
  const max = bounds.max;
  const xOffset = Math.max(0.16 * scale, (max.x - min.x) * 0.04);
  const yOffset = Math.max(0.16 * scale, (max.y - min.y) * 0.08);
  const zOffset = Math.max(0.16 * scale, (max.z - min.z) * 0.18);
  const xLineY = min.y - yOffset;
  const xLineZ = drawn.min.z - zOffset;
  const axisLineX = max.x + xOffset;
  // A payload and its label are in the way at the end that carries it, so the height goes past the support's label at the other end.
  const [heightX, heightZ] = drawn.max.y > max.y ? [min.x - 3 * xOffset, xLineZ] : [axisLineX, max.z + zOffset];
  const annotationScale = dimensionAnnotationScale(drawn);

  // The overlay renders in the model's local frame. Samples sit inside the
  // legacy Y-up base rotation with y/z-swapped dimension values, so local z
  // carries the user-facing "Y" width and local y the "Z" height. Uploaded
  // models render unrotated with unswapped values, so their local axes match
  // the user frame directly — labelling local z as "Y" would cross the values.
  const zSpanLabel = uploaded
    ? `Z ${formatDimensionLabel(dimensionValues.z, dimensionValues.units)}`
    : `Y ${formatDimensionLabel(dimensionValues.y, dimensionValues.units)}`;
  const ySpanLabel = uploaded
    ? `Y ${formatDimensionLabel(dimensionValues.y, dimensionValues.units)}`
    : `Z ${formatDimensionLabel(dimensionValues.z, dimensionValues.units)}`;

  return (
    <group renderOrder={20}>
      <DimensionLine
        start={[min.x, xLineY, xLineZ]}
        end={[max.x, xLineY, xLineZ]}
        label={`X ${formatDimensionLabel(dimensionValues.x, dimensionValues.units)}`}
        scale={annotationScale}
      />
      <DimensionLine
        start={[axisLineX, xLineY, min.z]}
        end={[axisLineX, xLineY, max.z]}
        label={zSpanLabel}
        scale={annotationScale}
      />
      <DimensionLine
        start={[heightX, min.y, heightZ]}
        end={[heightX, max.y, heightZ]}
        label={ySpanLabel}
        scale={annotationScale}
      />
    </group>
  );
}

const DIMENSION_LABEL_FONT_SIZE = 0.095;
// Approximate troika glyph advance per character, used to decide whether the
// label fits inside its dimension line.
const DIMENSION_LABEL_GLYPH_ASPECT = 0.62;
// Clear space on each side of an inline label, so the broken line stops short of
// the text's outline instead of touching it.
const DIMENSION_LABEL_GAP_PADDING = 0.05;

export function dimensionAnnotationScale(bounds: THREE.Box3 | null): number {
  return boundaryMarkerScale(bounds);
}

/**
 * The drawn pieces of a dimension line. An inline label sits at the midpoint, so
 * the line breaks around it the way a drawing sets dimension text: one unbroken
 * segment ran straight through "X 120 mm" and struck the text out. A label that
 * does not fit sits past the end instead, and the line stays whole.
 */
export function dimensionLineSegments(
  start: [number, number, number],
  end: [number, number, number],
  labelWidth: number,
  inline: boolean,
  padding: number
): Array<[[number, number, number], [number, number, number]]> {
  if (!inline) return [[start, end]];
  const startVec = new THREE.Vector3(...start);
  const endVec = new THREE.Vector3(...end);
  const length = startVec.distanceTo(endVec);
  const halfGap = Math.min(labelWidth / 2 + padding, length / 2);
  if (halfGap >= length / 2) return [];
  const tangent = endVec.clone().sub(startVec).normalize();
  const mid = startVec.clone().add(endVec).multiplyScalar(0.5);
  const gapStart = mid.clone().addScaledVector(tangent, -halfGap).toArray() as [number, number, number];
  const gapEnd = mid.clone().addScaledVector(tangent, halfGap).toArray() as [number, number, number];
  return [[start, gapStart], [gapEnd, end]];
}

function DimensionLine({ start, end, label, scale }: { start: [number, number, number]; end: [number, number, number]; label: string; scale: number }) {
  const startVec = new THREE.Vector3(...start);
  const endVec = new THREE.Vector3(...end);
  const tangent = endVec.clone().sub(startVec);
  const lineLength = tangent.length();
  tangent.normalize();
  const fontSize = DIMENSION_LABEL_FONT_SIZE * scale;
  const estimatedLabelWidth = label.length * fontSize * DIMENSION_LABEL_GLYPH_ASPECT;
  // Sit the label on the line itself when it fits; expand it out past the end
  // of the line when the span is too short to hold the text.
  const inline = estimatedLabelWidth <= lineLength * 0.8;
  const labelPosition = inline
    ? startVec.clone().add(endVec).multiplyScalar(0.5)
    : endVec.clone().add(tangent.clone().multiplyScalar(estimatedLabelWidth / 2 + 0.14 * scale));
  const segments = dimensionLineSegments(start, end, estimatedLabelWidth, inline, DIMENSION_LABEL_GAP_PADDING * scale);
  return (
    <group>
      {segments.map((points, index) => (
        <Line key={index} points={points} color="#4da3ff" lineWidth={1.3} transparent opacity={0.9} />
      ))}
      <DimensionArrowhead position={startVec} direction={tangent.clone().negate()} scale={scale} />
      <DimensionArrowhead position={endVec} direction={tangent} scale={scale} />
      <DimensionLineLabel label={label} position={labelPosition.toArray() as [number, number, number]} tangent={tangent.toArray() as [number, number, number]} scale={scale} />
    </group>
  );
}

// Slender cone pointing outward along the dimension line, replacing the old
// sphere endpoints — reads as a standard CAD dimension arrow.
function DimensionArrowhead({ position, direction, scale }: { position: THREE.Vector3; direction: THREE.Vector3; scale: number }) {
  const length = 0.075 * scale;
  const unit = direction.clone().normalize();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), unit);
  const conePosition = position.clone().add(unit.multiplyScalar(-length / 2));
  return (
    <mesh position={conePosition.toArray()} quaternion={quaternion}>
      <coneGeometry args={[0.02 * scale, length, 12]} />
      <meshBasicMaterial color="#4da3ff" depthTest={false} toneMapped={false} transparent opacity={0.92} />
    </mesh>
  );
}

// How far the line must lean off screen-vertical before its reading direction
// is allowed to flip. A line pointing straight up the screen sits exactly on the
// left-to-right test's boundary, so without a deadband the tiniest orbit
// sign-flips it and the label strobes 180 degrees every frame.
const DIMENSION_LABEL_FLIP_DEADBAND = 0.2;

/**
 * Whether dimension text should read along the reversed line axis.
 *
 * `screenRight`/`screenUp` are the line axis projected onto the camera's right
 * and up vectors. Text reads left-to-right when the axis leans right, so the
 * axis flips once it leans left — but only past a deadband, inside which the
 * previous orientation is held. Near-vertical lines therefore keep whatever
 * orientation they last settled on instead of flickering across the boundary.
 * With no previous orientation to hold (the first frame), a near-vertical line
 * falls back to reading bottom-to-top, as drawings conventionally set them.
 */
export function dimensionLabelFlipped(
  previous: boolean | null,
  screenRight: number,
  screenUp: number,
  deadband = DIMENSION_LABEL_FLIP_DEADBAND
): boolean {
  if (screenRight > deadband) return false;
  if (screenRight < -deadband) return true;
  return previous ?? screenUp < 0;
}

// Dimension text runs along its line (rotated with the model) while staying
// readable: each frame the label plane is tilted toward the camera around the
// line axis, and the reading direction flips so it never renders mirrored.
function DimensionLineLabel({ label, position, tangent, scale }: { label: string; position: [number, number, number]; tangent: [number, number, number]; scale: number }) {
  const groupRef = useRef<THREE.Group>(null);
  const flippedRef = useRef<boolean | null>(null);
  const colors = sceneLabelColors("dimension", useContext(SceneThemeContext));
  useFrame(({ camera }) => {
    const group = groupRef.current;
    if (!group?.parent) return;
    const parentQuaternion = group.parent.getWorldQuaternion(new THREE.Quaternion());
    const lineAxis = new THREE.Vector3(...tangent).applyQuaternion(parentQuaternion).normalize();
    const cameraRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const cameraUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    const flipped = dimensionLabelFlipped(flippedRef.current, lineAxis.dot(cameraRight), lineAxis.dot(cameraUp));
    flippedRef.current = flipped;
    if (flipped) lineAxis.negate();
    const worldPosition = group.getWorldPosition(new THREE.Vector3());
    const toCamera = camera.position.clone().sub(worldPosition).normalize();
    const normal = toCamera.sub(lineAxis.clone().multiplyScalar(toCamera.dot(lineAxis)));
    const worldQuaternion = new THREE.Quaternion();
    if (normal.lengthSq() < 1e-6) {
      // The line points straight at the camera; fall back to a screen-facing label.
      worldQuaternion.copy(camera.quaternion);
    } else {
      normal.normalize();
      const up = new THREE.Vector3().crossVectors(normal, lineAxis);
      worldQuaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(lineAxis, up, normal));
    }
    group.quaternion.copy(parentQuaternion.invert().multiply(worldQuaternion));
  });
  return (
    <group ref={groupRef} position={position}>
      <SceneLabelText
        anchorX="center"
        anchorY="middle"
        renderOrder={50}
        color={colors.text}
        material-depthTest={false}
        material-depthWrite={false}
        material-toneMapped={false}
        fontSize={DIMENSION_LABEL_FONT_SIZE * scale}
        letterSpacing={0.01}
        outlineColor={colors.outline}
        outlineOpacity={0.65}
        outlineWidth={0.009 * scale}
      >
        {label}
      </SceneLabelText>
    </group>
  );
}
