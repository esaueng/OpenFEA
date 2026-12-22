import type { DisplayFace, DisplayModel, ResultRenderBounds } from "@openfea/schema";
import * as THREE from "three";
import { COLUMN_DISPLAY_SIZE } from "../../../blockSampleGeometry";
import { BRACKET_DISPLAY } from "../../../bracketDisplayGeometry";
import { dimensionValuesForDisplayModel } from "../../../modelDimensions";
import type { SampleModelKind } from "../../../modelSelection";
import type { FaceSnapAxis, Vec3 } from "../../../snapping/types";
import { clampNumber } from "../legend/legendMath";
import { BEAM_DEPTH, BEAM_HEIGHT, CANTILEVER_CENTER_Y, CANTILEVER_SIZE } from "./sampleGeometry";

export function modelKindForDisplayModel(displayModel: DisplayModel): SampleModelKind {
  if (displayModel.bodyCount === 0 || displayModel.id.includes("blank")) return "blank";
  if (displayModel.id.includes("uploaded")) return "uploaded";
  if (displayModel.id.includes("plate")) return "plate";
  if (displayModel.id.includes("cantilever")) return "cantilever";
  if (displayModel.id.includes("column")) return "column";
  return "bracket";
}

export function dimensionBoundsForDisplayModel(displayModel: DisplayModel) {
  const kind = modelKindForDisplayModel(displayModel);
  if (kind === "blank") return null;
  if (kind === "plate") {
    return new THREE.Box3(new THREE.Vector3(-1.9, 0, -0.3), new THREE.Vector3(1.78, 0.8, 0.3));
  }
  if (kind === "cantilever") {
    return new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(0, CANTILEVER_CENTER_Y, 0), new THREE.Vector3(...CANTILEVER_SIZE));
  }
  if (kind === "column") {
    return new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(0, COLUMN_DISPLAY_SIZE[1] / 2, 0), new THREE.Vector3(...COLUMN_DISPLAY_SIZE));
  }
  if (kind === "uploaded") {
    const dimensions = displayModel.dimensions;
    if (!dimensions) return new THREE.Box3(new THREE.Vector3(-1.2, -1.2, -1.2), new THREE.Vector3(1.2, 1.2, 1.2));
    const maxDimension = Math.max(dimensions.x, dimensions.y, dimensions.z, 0.001);
    const halfSize = new THREE.Vector3(
      (dimensions.x / maxDimension) * 1.2,
      (dimensions.y / maxDimension) * 1.2,
      (dimensions.z / maxDimension) * 1.2
    );
    return new THREE.Box3(halfSize.clone().multiplyScalar(-1), halfSize);
  }
  const { outerX, endX, bottomY, topY, halfWidth } = BRACKET_DISPLAY;
  return new THREE.Box3(new THREE.Vector3(outerX, bottomY, -halfWidth), new THREE.Vector3(endX, topY, halfWidth));
}

// Boundary-marker glyph sizes (arrows, support bursts, labels) were tuned on
// the bracket sample's bounds. Uploaded models normalize to a smaller world
// footprint — and slender parts have far less visual mass than the bracket —
// so scale the glyphs by the model's mean extent to keep them proportionate.
const MARKER_REFERENCE_MEAN_EXTENT = 2.55;
const MARKER_SCALE_MIN = 0.3;
const MARKER_SCALE_MAX = 1.5;

export function boundaryMarkerScale(bounds: THREE.Box3 | null): number {
  if (!bounds || bounds.isEmpty()) return 1;
  const size = bounds.getSize(new THREE.Vector3());
  const meanExtent = (size.x + size.y + size.z) / 3;
  if (!Number.isFinite(meanExtent) || meanExtent <= 0) return 1;
  return clampNumber(meanExtent / MARKER_REFERENCE_MEAN_EXTENT, MARKER_SCALE_MIN, MARKER_SCALE_MAX);
}

export function solverSurfaceDisplayBoundsForDisplayModel(displayModel: DisplayModel, uploadedPreviewBounds: THREE.Box3 | null) {
  const kind = modelKindForDisplayModel(displayModel);
  if (kind === "uploaded" && uploadedPreviewBounds) return uploadedPreviewBounds;
  if (kind === "plate") {
    // A payload-mass sample contains two visible bodies, but the solver surface
    // represents only the structural beam. Fit to the beam body so the Core
    // result keeps the exact source-model proportions.
    return new THREE.Box3(
      new THREE.Vector3(-1.9, 0, -BEAM_DEPTH / 2),
      new THREE.Vector3(1.9, BEAM_HEIGHT, BEAM_DEPTH / 2)
    );
  }
  return dimensionBoundsForDisplayModel(displayModel);
}

export function boxToLabelBounds(bounds: THREE.Box3) {
  return {
    min: bounds.min.toArray() as [number, number, number],
    max: bounds.max.toArray() as [number, number, number]
  };
}

export function resultRenderBoundsForBox(bounds: THREE.Box3): ResultRenderBounds {
  return {
    min: bounds.min.toArray() as [number, number, number],
    max: bounds.max.toArray() as [number, number, number],
    coordinateSpace: "display_model"
  };
}

export function faceSnapAxesForDisplayModel(displayModel: DisplayModel, face: DisplayFace): FaceSnapAxis[] {
  const bounds = dimensionBoundsForDisplayModel(displayModel);
  const dimensions = dimensionValuesForDisplayModel(displayModel);
  if (!bounds || !dimensions) return [];
  const normalAxis = dominantAxis(face.normal);
  return ([0, 1, 2] as const)
    .filter((axisIndex) => axisIndex !== normalAxis)
    .flatMap((axisIndex) => faceSnapAxisForBounds(bounds, dimensions, face.center, axisIndex));
}

function faceSnapAxisForBounds(
  bounds: THREE.Box3,
  dimensions: NonNullable<ReturnType<typeof dimensionValuesForDisplayModel>>,
  center: [number, number, number],
  axisIndex: 0 | 1 | 2
): FaceSnapAxis[] {
  const minValue = bounds.min.getComponent(axisIndex);
  const maxValue = bounds.max.getComponent(axisIndex);
  const spanWorld = maxValue - minValue;
  const spanUnits = dimensionValueForDisplayAxis(dimensions, axisIndex);
  if (!Number.isFinite(spanWorld) || !Number.isFinite(spanUnits) || spanWorld <= 0 || spanUnits <= 0) return [];
  const minPoint = [...center] as Vec3;
  const maxPoint = [...center] as Vec3;
  minPoint[axisIndex] = minValue;
  maxPoint[axisIndex] = maxValue;
  const direction = [0, 0, 0] as Vec3;
  direction[axisIndex] = 1;
  return [{
    direction,
    minPoint,
    maxPoint,
    unitsPerWorld: spanUnits / spanWorld,
    units: dimensions.units,
    unitStep: dimensions.units === "in" ? 0.05 : 1
  }];
}

function dimensionValueForDisplayAxis(dimensions: NonNullable<ReturnType<typeof dimensionValuesForDisplayModel>>, axisIndex: 0 | 1 | 2) {
  if (axisIndex === 0) return dimensions.x;
  if (axisIndex === 2) return dimensions.y;
  return dimensions.z;
}

function dominantAxis(vector: [number, number, number]) {
  const values = vector.map(Math.abs);
  if ((values[0] ?? 0) >= (values[1] ?? 0) && (values[0] ?? 0) >= (values[2] ?? 0)) return 0;
  if ((values[1] ?? 0) >= (values[2] ?? 0)) return 1;
  return 2;
}
