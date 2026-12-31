import { OrbitControls } from "@react-three/drei";
import type { ElementRef } from "react";
import type { DisplayModel } from "@openfea/schema";
import * as THREE from "three";
import type { RotationAxis } from "../../../modelOrientation";
import { modelKindForDisplayModel } from "../model/displayModelBounds";
import type { ProjectionMode } from "../../../workspaceViewTypes";

const WORLD_UP = new THREE.Vector3(0, 0, 1);
export const DEFAULT_CAMERA_FOV = 42;
export const CAMERA_EPSILON = 1e-9;
export const ISO_CAMERA_DIRECTION = new THREE.Vector3(1, 1, 1).normalize();
export const ISO_CAMERA_UP = WORLD_UP.clone().projectOnPlane(ISO_CAMERA_DIRECTION).normalize();
export type ViewerOrbitControls = ElementRef<typeof OrbitControls>;
export type ViewDirection = readonly [number, number, number];
/** An axis to look along, or where to look from. What is up on the screen is needed only from straight above and below. */
export type GizmoViewRequest = RotationAxis | { direction: ViewDirection; up?: ViewDirection };
export const VIEWER_FIT_MARGIN = 1.28;
export const DEFAULT_HOME_FIT_MARGIN = 1.46;
/** Where cards lie over the edges, which the fit leaves out. The arrow of a load still has its place over the part. */
export const LEAN_HOME_FIT_MARGIN = 1.1;

/** The shares of the view that something lies over, from each edge. */
export interface Covered { top: number; right: number; bottom: number; left: number }
export const NOTHING_COVERED: Covered = { top: 0, right: 0, bottom: 0, left: 0 };
/** What is left of the height and of the width. */
const uncovered = ({ top, right, bottom, left }: Covered) => ({ height: 1 - top - bottom, width: 1 - left - right });

function boxFitKey(bounds: THREE.Box3) {
  return [
    bounds.min.x,
    bounds.min.y,
    bounds.min.z,
    bounds.max.x,
    bounds.max.y,
    bounds.max.z
  ].map((value) => Number.isFinite(value) ? value.toPrecision(8) : String(value)).join(",");
}

/**
 * Identity of the shape on screen, which is what the camera frames. Workflow step, view mode,
 * run and result field are absent on purpose: results are drawn in the model's own footprint,
 * so moving between them must not move the camera.
 */
export function viewerContentFitKey(displayModel: DisplayModel, uploadedPreviewBounds: THREE.Box3 | null): string {
  return [
    displayModel.id,
    modelKindForDisplayModel(displayModel),
    displayModel.nativeCad?.filename ?? displayModel.visualMesh?.filename ?? "builtin",
    uploadedPreviewBounds ? boxFitKey(uploadedPreviewBounds) : "no-uploaded-bounds"
  ].join("|");
}

export function cameraVerticalSpanAtTarget(camera: THREE.Camera, target: THREE.Vector3): number {
  if (camera instanceof THREE.PerspectiveCamera) {
    const distance = Math.max(camera.position.distanceTo(target), CAMERA_EPSILON);
    return 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.max(camera.zoom, CAMERA_EPSILON);
  }
  if (camera instanceof THREE.OrthographicCamera) {
    return Math.abs(camera.top - camera.bottom) / Math.max(camera.zoom, CAMERA_EPSILON);
  }
  return Math.max(camera.position.distanceTo(target) * 2, CAMERA_EPSILON);
}

export function cameraForProjection(
  camera: THREE.Camera,
  target: THREE.Vector3,
  projectionMode: ProjectionMode,
  aspect: number
): THREE.PerspectiveCamera | THREE.OrthographicCamera {
  const safeAspect = Math.max(aspect, CAMERA_EPSILON);
  const verticalSpan = Math.max(cameraVerticalSpanAtTarget(camera, target), CAMERA_EPSILON);
  const near = camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera ? camera.near : 0.1;
  const far = camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera ? camera.far : 2000;
  const viewDirection = camera.position.clone().sub(target);
  if (viewDirection.lengthSq() <= CAMERA_EPSILON * CAMERA_EPSILON) viewDirection.copy(ISO_CAMERA_DIRECTION);
  viewDirection.normalize();

  const next = projectionMode === "orthographic"
    ? new THREE.OrthographicCamera(-verticalSpan * safeAspect / 2, verticalSpan * safeAspect / 2, verticalSpan / 2, -verticalSpan / 2, near, far)
    : new THREE.PerspectiveCamera(DEFAULT_CAMERA_FOV, safeAspect, near, far);
  if (next instanceof THREE.OrthographicCamera) {
    // React Three Fiber otherwise replaces a custom orthographic frustum with
    // canvas-pixel extents whenever DPR changes (including interaction DPR).
    // ProjectionCameraController owns this frustum and resizes it explicitly.
    (next as THREE.OrthographicCamera & { manual?: boolean }).manual = true;
  }
  const distance = projectionMode === "perspective"
    ? verticalSpan / (2 * Math.tan(THREE.MathUtils.degToRad(DEFAULT_CAMERA_FOV) / 2))
    : camera.position.distanceTo(target);
  next.position.copy(target).addScaledVector(viewDirection, Math.max(distance, CAMERA_EPSILON));
  next.up.copy(camera.up);
  next.layers.mask = camera.layers.mask;
  next.lookAt(target);
  // It takes the place of the other one, also for what is still about to move that one.
  takes.set(next, takesOf(camera));
  next.updateProjectionMatrix();
  next.updateMatrixWorld();
  return next;
}

export function resizeProjectionCamera(camera: THREE.Camera, aspect: number): void {
  const safeAspect = Math.max(aspect, CAMERA_EPSILON);
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.aspect = safeAspect;
    camera.updateProjectionMatrix();
    return;
  }
  if (camera instanceof THREE.OrthographicCamera) {
    const verticalSpan = Math.max(Math.abs(camera.top - camera.bottom), CAMERA_EPSILON);
    camera.left = -verticalSpan * safeAspect / 2;
    camera.right = verticalSpan * safeAspect / 2;
    camera.updateProjectionMatrix();
  }
}

export function panCamera(camera: THREE.Camera, target: THREE.Vector3, deltaX: number, deltaY: number, viewportHeight: number) {
  const perspectiveCamera = camera as THREE.PerspectiveCamera;
  const orthographicCamera = camera as THREE.OrthographicCamera;
  const distance = camera.position.distanceTo(target);
  const targetDistance = perspectiveCamera.isPerspectiveCamera
    ? distance * Math.tan((perspectiveCamera.fov / 2) * THREE.MathUtils.DEG2RAD) / Math.max(perspectiveCamera.zoom, CAMERA_EPSILON)
    : orthographicCamera.isOrthographicCamera
      ? Math.abs(orthographicCamera.top - orthographicCamera.bottom) / (2 * Math.max(orthographicCamera.zoom, CAMERA_EPSILON))
      : distance;
  const scale = (2 * targetDistance) / Math.max(viewportHeight, 1);
  const panOffset = new THREE.Vector3();
  const xAxis = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0).multiplyScalar(-deltaX * scale);
  const yAxis = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1).multiplyScalar(deltaY * scale);
  panOffset.add(xAxis).add(yAxis);
  camera.position.add(panOffset);
  target.add(panOffset);
}

export type ViewerCameraResetPose = {
  position: THREE.Vector3;
  target: THREE.Vector3;
  up: THREE.Vector3;
};

export function viewerCameraResetPose(
  box: THREE.Box3,
  center: THREE.Vector3,
  fallbackDistance: number,
  viewRequest: GizmoViewRequest | null,
  fov: number | undefined,
  aspect: number,
  homeMargin = DEFAULT_HOME_FIT_MARGIN,
  covered: Covered = NOTHING_COVERED
): ViewerCameraResetPose {
  const view = cameraViewForRequest(viewRequest);
  const left = uncovered(covered);
  const target = viewRequest || left.height < 1 || left.width < 1 ? center.clone() : defaultHomeViewTarget(box, view.direction, view.up);
  const fitMargin = viewRequest ? VIEWER_FIT_MARGIN : homeMargin;
  const fitDistance = fov
    ? cameraDistanceForBounds(box, view.direction, view.up, uncoveredFov(fov, left.height), aspect * left.width / left.height, fitMargin)
    : fallbackDistance;
  return {
    position: target.clone().addScaledVector(view.direction, fitDistance),
    target,
    up: view.up.clone()
  };
}

/** The angle that this share of the height of the view has. */
function uncoveredFov(fovDegrees: number, share: number): number {
  return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fovDegrees) / 2) * share));
}

/** The pose with the part in the middle of what nothing lies over. The view is `verticalSpan` high at the part. */
export function amidCovered(pose: ViewerCameraResetPose, verticalSpan: number, aspect: number, { top, right, bottom, left }: Covered): ViewerCameraResetPose {
  const across = pose.up.clone().cross(pose.position.clone().sub(pose.target)).normalize();
  const shift = pose.up.clone().multiplyScalar(verticalSpan * (top - bottom) / 2).addScaledVector(across, verticalSpan * aspect * (right - left) / 2);
  return { ...pose, position: pose.position.clone().add(shift), target: pose.target.clone().add(shift) };
}

function cameraViewForRequest(viewRequest: GizmoViewRequest | null): { direction: THREE.Vector3; up: THREE.Vector3 } {
  if (!viewRequest) return { direction: ISO_CAMERA_DIRECTION, up: ISO_CAMERA_UP };
  if (typeof viewRequest === "string") return cameraViewForAxis(viewRequest);
  const direction = new THREE.Vector3(...viewRequest.direction).normalize();
  const up = viewRequest.up ? new THREE.Vector3(...viewRequest.up) : WORLD_UP.clone();
  return { direction, up: up.projectOnPlane(direction).normalize() };
}

/**
 * Where the camera stands around its target. It always stands upright: the controls turn the view about
 * the `up` of the camera, so with any other one a drag would tilt the horizon.
 */
interface Standpoint { azimuth: number; polar: number }

/** Straight above and below, the azimuth would be lost. This is as near as it gets, in radians. */
const AT_POLE = 1e-5;

/** The `up` counts only straight above and below, where it tells from which side the camera came there. */
function standpointOf(direction: THREE.Vector3, up: THREE.Vector3): Standpoint {
  const { x, y, z } = direction.clone().normalize();
  const fromPole = Math.atan2(Math.hypot(x, y), Math.abs(z));
  const side = fromPole > AT_POLE / 2 ? { x, y } : up.clone().multiplyScalar(z > 0 ? -1 : 1);
  const kept = Math.max(fromPole, AT_POLE);
  return { azimuth: Math.atan2(side.y, side.x), polar: z > 0 ? kept : Math.PI - kept };
}

/** By the short way round. The view stays upright, where a turn straight to the other orientation would roll it. */
function standpointBetween(from: Standpoint, to: Standpoint, progress: number): Standpoint {
  const round = THREE.MathUtils.euclideanModulo(to.azimuth - from.azimuth + Math.PI, 2 * Math.PI) - Math.PI;
  return { azimuth: from.azimuth + round * progress, polar: THREE.MathUtils.lerp(from.polar, to.polar, progress) };
}

const directionFrom = ({ azimuth, polar }: Standpoint) => (
  new THREE.Vector3(Math.sin(polar) * Math.cos(azimuth), Math.sin(polar) * Math.sin(azimuth), Math.cos(polar))
);

const orientationFrom = (standpoint: Standpoint) => (
  new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(directionFrom(standpoint), new THREE.Vector3(), WORLD_UP))
);

/** What stays up on the screen when the camera comes to look from this direction. Its own `up` does not say where that or the view is near a pole. */
export function upOnScreen(camera: THREE.Camera, direction: THREE.Vector3): THREE.Vector3 {
  const steepest = Math.max(...[direction, camera.getWorldDirection(new THREE.Vector3())].map((look) => Math.abs(look.dot(camera.up))));
  return steepest < 0.9 ? camera.up : new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
}

function place(camera: THREE.Camera, controls: ViewerOrbitControls | null, target: THREE.Vector3, standpoint: Standpoint, distance: number) {
  // What is left of a turn that still runs out would be added to the new pose.
  if (controls) updateAtOnce(controls);
  camera.position.copy(target).addScaledVector(directionFrom(standpoint), distance);
  camera.up.copy(WORLD_UP);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  if (camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera) camera.updateProjectionMatrix();
  if (controls) {
    controls.target.copy(target);
    updateAtOnce(controls);
  }
}

export function applyViewerCameraPose(camera: THREE.Camera, controls: ViewerOrbitControls | null, { position, target, up }: ViewerCameraResetPose) {
  takeCamera(camera);
  place(camera, controls, target, standpointOf(position.clone().sub(target), up), position.distanceTo(target));
}

interface Glide { pose: ViewerCameraResetPose; span: number; stop: () => void; finish: () => void }
const glides = new WeakMap<THREE.Camera, Glide>();
const takes = new WeakMap<THREE.Camera, { times: number }>();
function takesOf(camera: THREE.Camera): { times: number } {
  const found = takes.get(camera) ?? { times: 0 };
  takes.set(camera, found);
  return found;
}

/** Tells whether something else has moved the camera or taken hold of it since, so that of two movements the later one goes on. */
export const timesTaken = (camera: THREE.Camera): number => takesOf(camera).times;
/** Ends what moves the camera, as when the user takes hold of the view. It stays where it is. */
export function takeCamera(camera: THREE.Camera): number {
  glides.get(camera)?.stop();
  return takesOf(camera).times += 1;
}
/** The view is at once where it was going to. */
export const finishGlide = (camera: THREE.Camera): void => glides.get(camera)?.finish();

/** For a view from the same side, and what half a turn takes longer. */
const GLIDE_MS = { least: 300, halfTurn: 300 };

/** Takes the view to a pose instead of jumping there. */
export function glideToPose(camera: THREE.Camera, controls: ViewerOrbitControls, pose: ViewerCameraResetPose, { about, span, onMove }: {
  /** What the view turns about: on the screen this point goes straight to its new place. */
  about: THREE.Vector3;
  /** The height of the view at the target when it is there. */
  span: number;
  onMove: () => void;
}): void {
  const running = glides.get(camera);
  const isOnItsWay = running && Math.abs(running.span - span) < 1e-6 * span
    && running.pose.position.distanceTo(pose.position) + running.pose.target.distanceTo(pose.target) < 1e-6 * pose.position.distanceTo(pose.target);
  if (isOnItsWay) return;
  takeCamera(camera);
  updateAtOnce(controls);
  const seen = (position: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3) => {
    const standpoint = standpointOf(position.clone().sub(target), up);
    const orientation = orientationFrom(standpoint);
    return { standpoint, orientation, distance: Math.max(position.distanceTo(target), CAMERA_EPSILON), aside: target.clone().sub(about).applyQuaternion(orientation.clone().invert()) };
  };
  const from = seen(camera.position, controls.target, new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion));
  const to = seen(pose.position, pose.target, pose.up);
  const spanBefore = cameraVerticalSpanAtTarget(camera, controls.target);
  const between = (before: number, after: number, progress: number) => before * (after / before) ** progress;
  // Aside on the screen, which is in heights of the view: those change on the way as well.
  const [asideBefore, asideAfter] = [from.aside.clone().divideScalar(spanBefore), to.aside.clone().divideScalar(span)];
  const moveTo = (progress: number) => {
    const standpoint = standpointBetween(from.standpoint, to.standpoint, progress);
    const spanNow = between(spanBefore, span, progress);
    if (camera instanceof THREE.OrthographicCamera) setVerticalSpan(camera, spanNow, (camera.right - camera.left) / (camera.top - camera.bottom));
    const aside = asideBefore.clone().lerp(asideAfter, progress).multiplyScalar(spanNow);
    place(camera, controls, aside.applyQuaternion(orientationFrom(standpoint)).add(about), standpoint, between(from.distance, to.distance, progress));
    onMove();
  };
  const duration = GLIDE_MS.least + GLIDE_MS.halfTurn * from.orientation.angleTo(to.orientation) / Math.PI;
  let start: number | null = null;
  let frame = 0;
  const stop = () => {
    window.cancelAnimationFrame(frame);
    glides.delete(camera);
  };
  const step = (now: number) => {
    start ??= now;
    const progress = Math.min(1, (now - start) / duration);
    if (progress === 1) stop();
    else frame = window.requestAnimationFrame(step);
    moveTo(THREE.MathUtils.smootherstep(progress, 0, 1));
  };
  glides.set(camera, { pose, span, stop, finish: () => { stop(); moveTo(1); } });
  frame = window.requestAnimationFrame(step);
}

function updateAtOnce(controls: ViewerOrbitControls): void {
  const previousDamping = controls.enableDamping;
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = previousDamping;
}

/** Turns the view as a drag of as many pixels over a view of this height does. Unlike such a drag it does not run on. */
export function turnByDrag(controls: ViewerOrbitControls, deltaX: number, deltaY: number, viewportHeight: number): void {
  takeCamera(controls.object);
  const previousDamping = controls.enableDamping;
  const angle = 2 * Math.PI / Math.max(viewportHeight, 1);
  controls.enableDamping = false;
  controls.setAzimuthalAngle(controls.getAzimuthalAngle() - deltaX * angle);
  controls.setPolarAngle(THREE.MathUtils.clamp(controls.getPolarAngle() - deltaY * angle, 0, Math.PI));
  controls.enableDamping = previousDamping;
}

export function cameraViewForAxis(axis: RotationAxis): { direction: THREE.Vector3; up: THREE.Vector3 } {
  if (axis === "x") return { direction: new THREE.Vector3(1, 0, 0), up: WORLD_UP };
  if (axis === "y") return { direction: new THREE.Vector3(0, 1, 0), up: WORLD_UP };
  return { direction: new THREE.Vector3(0, 0, 1), up: new THREE.Vector3(-1, 0, 0) };
}

export function defaultHomeViewTarget(bounds: THREE.Box3, direction: THREE.Vector3, up: THREE.Vector3) {
  const center = bounds.getCenter(new THREE.Vector3());
  const viewDirection = direction.clone().normalize();
  const right = new THREE.Vector3().crossVectors(viewDirection, up).normalize();
  const viewUp = new THREE.Vector3().crossVectors(right, viewDirection).normalize();
  const projectedHalfHeight = projectedBoundsHalfHeight(bounds, center, viewUp);
  return center.addScaledVector(viewUp, -projectedHalfHeight * 0.18);
}

function projectedBoundsHalfHeight(bounds: THREE.Box3, center: THREE.Vector3, viewUp: THREE.Vector3) {
  let halfHeight = 0;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        halfHeight = Math.max(halfHeight, Math.abs(new THREE.Vector3(x, y, z).sub(center).dot(viewUp)));
      }
    }
  }
  return halfHeight;
}

export function orthographicVerticalSpanForBounds(
  bounds: THREE.Box3,
  target: THREE.Vector3,
  direction: THREE.Vector3,
  up: THREE.Vector3,
  aspect: number,
  margin: number
): number {
  const safeAspect = Math.max(aspect, CAMERA_EPSILON);
  const viewDirection = direction.clone().normalize();
  const right = new THREE.Vector3().crossVectors(viewDirection, up);
  if (right.lengthSq() <= CAMERA_EPSILON * CAMERA_EPSILON) {
    right.crossVectors(viewDirection, Math.abs(viewDirection.z) < 0.9 ? WORLD_UP : new THREE.Vector3(0, 1, 0));
  }
  right.normalize();
  const viewUp = new THREE.Vector3().crossVectors(right, viewDirection).normalize();
  let halfWidth = 0;
  let halfHeight = 0;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const offset = new THREE.Vector3(x, y, z).sub(target);
        halfWidth = Math.max(halfWidth, Math.abs(offset.dot(right)));
        halfHeight = Math.max(halfHeight, Math.abs(offset.dot(viewUp)));
      }
    }
  }
  return 2 * Math.max(halfHeight, halfWidth / safeAspect, CAMERA_EPSILON) * Math.max(margin, CAMERA_EPSILON);
}

/** The height of an orthographic view in which the part fits into what nothing lies over. */
export function uncoveredVerticalSpan(bounds: THREE.Box3, { position, target, up }: ViewerCameraResetPose, aspect: number, margin: number, covered: Covered): number {
  const left = uncovered(covered);
  return orthographicVerticalSpanForBounds(bounds, target, position.clone().sub(target), up, Math.max(aspect, CAMERA_EPSILON) * left.width / left.height, margin) / left.height;
}

export function fitOrthographicCamera(
  camera: THREE.OrthographicCamera,
  bounds: THREE.Box3,
  target: THREE.Vector3,
  direction: THREE.Vector3,
  up: THREE.Vector3,
  aspect: number,
  margin: number,
  covered: Covered = NOTHING_COVERED
): void {
  setVerticalSpan(camera, uncoveredVerticalSpan(bounds, { position: target.clone().add(direction), target, up }, aspect, margin, covered), aspect);
}

export function setVerticalSpan(camera: THREE.OrthographicCamera, verticalSpan: number, aspect: number): void {
  const safeAspect = Math.max(aspect, CAMERA_EPSILON);
  camera.left = -verticalSpan * safeAspect / 2;
  camera.right = verticalSpan * safeAspect / 2;
  camera.top = verticalSpan / 2;
  camera.bottom = -verticalSpan / 2;
  camera.zoom = 1;
  camera.updateProjectionMatrix();
}

export function cameraDistanceForBounds(
  bounds: THREE.Box3,
  direction: THREE.Vector3,
  up: THREE.Vector3,
  fovDegrees: number,
  aspect: number,
  margin: number
) {
  const center = bounds.getCenter(new THREE.Vector3());
  const viewDirection = direction.clone().normalize();
  const right = new THREE.Vector3().crossVectors(viewDirection, up).normalize();
  const viewUp = new THREE.Vector3().crossVectors(right, viewDirection).normalize();
  const corners = [
    new THREE.Vector3(bounds.min.x, bounds.min.y, bounds.min.z),
    new THREE.Vector3(bounds.min.x, bounds.min.y, bounds.max.z),
    new THREE.Vector3(bounds.min.x, bounds.max.y, bounds.min.z),
    new THREE.Vector3(bounds.min.x, bounds.max.y, bounds.max.z),
    new THREE.Vector3(bounds.max.x, bounds.min.y, bounds.min.z),
    new THREE.Vector3(bounds.max.x, bounds.min.y, bounds.max.z),
    new THREE.Vector3(bounds.max.x, bounds.max.y, bounds.min.z),
    new THREE.Vector3(bounds.max.x, bounds.max.y, bounds.max.z)
  ];
  const halfExtents = corners.reduce(
    (extents, corner) => {
      const offset = corner.clone().sub(center);
      extents.x = Math.max(extents.x, Math.abs(offset.dot(right)));
      extents.y = Math.max(extents.y, Math.abs(offset.dot(viewUp)));
      return extents;
    },
    new THREE.Vector2(0, 0)
  );
  const verticalFov = THREE.MathUtils.degToRad(fovDegrees);
  const verticalTan = Math.tan(verticalFov / 2);
  const horizontalTan = verticalTan * aspect;
  const fitDistance = corners.reduce((distance, corner) => {
    const offset = corner.clone().sub(center);
    const depthTowardCamera = offset.dot(viewDirection);
    const fitHeightDistance = Math.abs(offset.dot(viewUp)) / verticalTan;
    const fitWidthDistance = Math.abs(offset.dot(right)) / horizontalTan;
    return Math.max(distance, depthTowardCamera + Math.max(fitHeightDistance, fitWidthDistance));
  }, Math.max(halfExtents.y / verticalTan, halfExtents.x / horizontalTan));
  return fitDistance * margin;
}

/** `apply` says whether the turn goes on: something else may have moved the camera since. */
export interface OrbitTurn { apply: (camera: THREE.Camera, controls: ViewerOrbitControls, progress: number) => boolean }

const TURN_STEP = Math.PI / 9;
const TURN_DIRECTIONS = [-3, -2, -1, 0, 1, 2, 3].flatMap((up) => Array.from({ length: 18 }, (_, round) => (
  new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2 - up * TURN_STEP, round * TURN_STEP).applyEuler(new THREE.Euler(Math.PI / 2, 0, 0))
)));

/** The smallest turn about the target after which something is seen, and a little further so that it is not seen edge-on. */
export function orbitTurn(camera: THREE.Camera, target: THREE.Vector3, isSeenFrom: (eye: THREE.Vector3) => boolean): OrbitTurn {
  const distance = camera.position.distanceTo(target);
  const now = camera.position.clone().sub(target).normalize();
  const eye = (direction: THREE.Vector3) => target.clone().addScaledVector(direction, distance);
  const seen = [...TURN_DIRECTIONS].sort((a, b) => b.dot(now) - a.dot(now)).find((direction) => isSeenFrom(eye(direction))) ?? now;
  const beyond = seen.clone().applyAxisAngle(now.clone().cross(seen).normalize(), TURN_STEP);
  const end = Math.abs(beyond.z) < 0.95 && isSeenFrom(eye(beyond)) ? beyond : seen;
  const [from, to] = [now, end].map((direction) => standpointOf(direction, new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion))) as [Standpoint, Standpoint];
  const taken = takeCamera(camera);
  return {
    apply(turned, controls, progress) {
      if (timesTaken(turned) !== taken) return false;
      place(turned, controls, target, standpointBetween(from, to, THREE.MathUtils.smoothstep(progress, 0, 1)), distance);
      return progress < 1;
    }
  };
}
