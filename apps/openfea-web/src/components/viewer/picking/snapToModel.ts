import type { DisplayFace, DisplayModel } from "@openfea/schema";
import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { modelToViewerMatrix, viewerNormalToModelSpace, viewerPointToModelSpace } from "../../../modelOrientation";
import { getSnapSuggestion } from "../../../snapping/snapController";
import type { CursorRay, SnapMeasurement, SnapResult, Vec3 } from "../../../snapping/types";
import type { StepId } from "../../../state/steps";
import { faceSnapAxesForDisplayModel } from "../model/displayModelBounds";

export function pointForPlacementSnap(point: [number, number, number], snapResult: SnapResult | null | undefined, freePlacement = false): [number, number, number] {
  if (freePlacement) return point;
  return snapResult?.rawSnapPoint ?? point;
}

export function snapResultFromEvent(event: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>, displayModel: DisplayModel, face: DisplayFace, activeStep: StepId): SnapResult | null {
  const cursorRay = cursorRayFromEvent(event);
  const result = getSnapSuggestion(cursorRay, {
    objects: [event.object],
    mode: activeStep === "supports" ? "supports" : "loads",
    ownerFace: {
      id: face.id,
      position: modelPointToViewerSpace(face.center, displayModel),
      normal: modelNormalToViewerSpace(face.normal, displayModel),
      snapAxes: faceSnapAxesForDisplayModel(displayModel, face).map((axis) => ({
        ...axis,
        direction: modelNormalToViewerSpace(axis.direction, displayModel),
        minPoint: modelPointToViewerSpace(axis.minPoint, displayModel),
        maxPoint: modelPointToViewerSpace(axis.maxPoint, displayModel)
      }))
    }
  });
  return result ? snapResultToModelSpace(result, displayModel) : null;
}

function cursorRayFromEvent(event: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>): CursorRay {
  return {
    origin: event.ray.origin.toArray() as Vec3,
    direction: event.ray.direction.toArray() as Vec3,
    cursorPoint: event.point.toArray() as Vec3,
    screenPosition: { x: event.nativeEvent.clientX, y: event.nativeEvent.clientY }
  };
}

function snapResultToModelSpace(result: SnapResult, displayModel: DisplayModel): SnapResult {
  return {
    ...result,
    snapPoint: viewerPointToModelSpace(new THREE.Vector3(...result.snapPoint), displayModel).toArray() as Vec3,
    rawSnapPoint: viewerPointToModelSpace(new THREE.Vector3(...result.rawSnapPoint), displayModel).toArray() as Vec3,
    direction: viewerNormalToModelSpace(new THREE.Vector3(...result.direction), displayModel).toArray() as Vec3,
    hovered: {
      ...result.hovered,
      position: viewerPointToModelSpace(new THREE.Vector3(...result.hovered.position), displayModel).toArray() as Vec3,
      normal: result.hovered.normal ? viewerNormalToModelSpace(new THREE.Vector3(...result.hovered.normal), displayModel).toArray() as Vec3 : undefined,
      endpoints: result.hovered.endpoints
        ? result.hovered.endpoints.map((point) => viewerPointToModelSpace(new THREE.Vector3(...point), displayModel).toArray() as Vec3) as [Vec3, Vec3]
        : undefined,
      snapAxes: result.hovered.snapAxes?.map((axis) => ({
        ...axis,
        direction: viewerNormalToModelSpace(new THREE.Vector3(...axis.direction), displayModel).toArray() as Vec3,
        minPoint: viewerPointToModelSpace(new THREE.Vector3(...axis.minPoint), displayModel).toArray() as Vec3,
        maxPoint: viewerPointToModelSpace(new THREE.Vector3(...axis.maxPoint), displayModel).toArray() as Vec3
      }))
    },
    measurements: result.measurements?.map((measurement) => snapMeasurementToModelSpace(measurement, displayModel))
  };
}

function snapMeasurementToModelSpace(measurement: SnapMeasurement, displayModel: DisplayModel): SnapMeasurement {
  return {
    ...measurement,
    start: viewerPointToModelSpace(new THREE.Vector3(...measurement.start), displayModel).toArray() as Vec3,
    end: viewerPointToModelSpace(new THREE.Vector3(...measurement.end), displayModel).toArray() as Vec3
  };
}

function modelPointToViewerSpace(point: [number, number, number], displayModel: DisplayModel): Vec3 {
  return new THREE.Vector3(...point).applyMatrix4(modelToViewerMatrix(displayModel)).toArray() as Vec3;
}

function modelNormalToViewerSpace(normal: [number, number, number], displayModel: DisplayModel): Vec3 {
  return new THREE.Vector3(...normal).transformDirection(modelToViewerMatrix(displayModel)).normalize().toArray() as Vec3;
}
