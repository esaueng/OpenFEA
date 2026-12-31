import { OrbitControls, useBounds } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { type MutableRefObject, useEffect, useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import type { RotationAxis } from "../../../modelOrientation";
import type { ProjectionMode } from "../../../workspaceViewTypes";
import { amidCovered, applyViewerCameraPose, cameraForProjection, type Covered, DEFAULT_HOME_FIT_MARGIN, finishGlide, type GizmoViewRequest, glideToPose, NOTHING_COVERED, panCamera, resizeProjectionCamera, setVerticalSpan, timesTaken, uncoveredVerticalSpan, VIEWER_FIT_MARGIN, viewerCameraResetPose, type ViewerOrbitControls } from "./cameraPoses";

/** A second fit once content that mounts a frame late, such as an edge overlay, is in place. */
const VIEWER_FIT_RETRY_DELAY_MS = 120;

export function ProjectionCameraController({
  projectionMode,
  controlsRef
}: {
  projectionMode: ProjectionMode;
  controlsRef: MutableRefObject<ViewerOrbitControls | null>;
}) {
  const { camera, invalidate, set, size } = useThree();
  useEffect(() => {
    const aspect = size.width / Math.max(size.height, 1);
    const wantsOrthographic = projectionMode === "orthographic";
    const alreadyCorrect = wantsOrthographic
      ? camera instanceof THREE.OrthographicCamera
      : camera instanceof THREE.PerspectiveCamera;
    if (alreadyCorrect) {
      resizeProjectionCamera(camera, aspect);
      invalidate();
      return;
    }

    finishGlide(camera);
    const controls = controlsRef.current;
    const target = controls?.target.clone() ?? new THREE.Vector3(0, 0, 0.75);
    const nextCamera = cameraForProjection(camera, target, projectionMode, aspect);
    set({ camera: nextCamera });
    if (controls) {
      (controls as ViewerOrbitControls & { object: THREE.Camera }).object = nextCamera;
      controls.update();
    }
    invalidate();
  }, [camera, controlsRef, invalidate, projectionMode, set, size.height, size.width]);
  return null;
}

export function DemandOrbitControls({ controlsRef, onInteractionChange, reducedMotion = false }: { controlsRef: MutableRefObject<ViewerOrbitControls | null>; onInteractionChange?: (interacting: boolean) => void; reducedMotion?: boolean }) {
  const { invalidate } = useThree();
  const invalidateViewer = () => invalidate();
  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      // Damping keeps the model gliding after the pointer stops; under reduced motion the
      // view stops where the gesture does.
      enableDamping={!reducedMotion}
      dampingFactor={0.08}
      // Wheel zoom towards the cursor rather than the view centre (2026-09 review F18).
      zoomToCursor
      target={[0, 0, 0.75]}
      onChange={invalidateViewer}
      onStart={() => onInteractionChange?.(true)}
      onEnd={() => onInteractionChange?.(false)}
    />
  );
}

export function ShiftPanControls({ controlsRef, onInteractionChange, pane }: { controlsRef: MutableRefObject<ViewerOrbitControls | null>; onInteractionChange?: (interacting: boolean) => void; pane?: HTMLElement }) {
  const { camera, gl, invalidate } = useThree();
  const element = pane ?? gl.domElement;

  useEffect(() => {
    const drag = {
      active: false,
      pointerId: -1,
      x: 0,
      y: 0
    };

    function finishPan() {
      if (!drag.active) return;
      drag.active = false;
      onInteractionChange?.(false);
      const controls = controlsRef.current;
      if (controls) controls.enabled = true;
      if (drag.pointerId >= 0 && element.hasPointerCapture(drag.pointerId)) {
        element.releasePointerCapture(drag.pointerId);
      }
      drag.pointerId = -1;
    }

    function beginPan(event: PointerEvent) {
      if (!event.shiftKey || event.button !== 0) return;
      const controls = controlsRef.current;
      if (!controls) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      drag.active = true;
      drag.pointerId = event.pointerId;
      drag.x = event.clientX;
      drag.y = event.clientY;
      controls.enabled = false;
      onInteractionChange?.(true);
      element.setPointerCapture(event.pointerId);
    }

    function movePan(event: PointerEvent) {
      if (!drag.active || event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const controls = controlsRef.current;
      if (!controls) return;
      const deltaX = event.clientX - drag.x;
      const deltaY = event.clientY - drag.y;
      drag.x = event.clientX;
      drag.y = event.clientY;
      panCamera(camera, controls.target, deltaX, deltaY, element.clientHeight || 1);
      invalidate();
      controls.update();
    }

    element.addEventListener("pointerdown", beginPan, { capture: true });
    element.addEventListener("pointermove", movePan, { capture: true });
    element.addEventListener("pointerup", finishPan, { capture: true });
    element.addEventListener("pointercancel", finishPan, { capture: true });
    element.addEventListener("lostpointercapture", finishPan);
    return () => {
      element.removeEventListener("pointerdown", beginPan, { capture: true });
      element.removeEventListener("pointermove", movePan, { capture: true });
      element.removeEventListener("pointerup", finishPan, { capture: true });
      element.removeEventListener("pointercancel", finishPan, { capture: true });
      element.removeEventListener("lostpointercapture", finishPan);
      const controls = controlsRef.current;
      if (controls) controls.enabled = true;
    };
  }, [camera, controlsRef, element, invalidate, onInteractionChange]);

  return null;
}

/**
 * Frames the model when it changes (`contentFitKey`) or when asked to (the two signals), and
 * at no other time. Everything else the fit reads is taken when it runs: a new camera from
 * the projection toggle, a resized window or a step change must leave the view alone. So must
 * the pictures of a report, for which an opened project may load its part for the first time.
 * A new part is in its place at once, and to the one that is there the view glides.
 * Only a size that changes before the second fit counts: that fit then waits for the last one,
 * as a window that changes its layout has a size for one frame that no one sees. It is left out
 * when the user or another request has moved the view meanwhile.
 */
export function BoundsCameraReset({ contentFitKey, signal, viewAxis, viewAxisSignal, controlsRef, isCapturing = false, homeMargin = DEFAULT_HOME_FIT_MARGIN, covered = NOTHING_COVERED, middle, glides = false }: { contentFitKey: string; signal: number; viewAxis: RotationAxis | null; viewAxisSignal: number; controlsRef: MutableRefObject<ViewerOrbitControls | null>; isCapturing?: boolean; homeMargin?: number; /** Pixels at each edge of the view that something lies over. */ covered?: Covered; middle?: MiddleRef; glides?: boolean }) {
  const bounds = useBounds();
  const { camera, invalidate, size } = useThree();
  const latest = useRef({ bounds, camera, invalidate, size, viewAxis, isCapturing, homeMargin, covered, middle, glides });
  useLayoutEffect(() => {
    latest.current = { bounds, camera, invalidate, size, viewAxis, isCapturing, homeMargin, covered, middle, glides };
  });
  const fitted = useRef<string | null>(null);
  useEffect(() => { if (isCapturing) finishGlide(latest.current.camera); }, [isCapturing]);
  const fitAgain = useRef<(() => void) | null>(null);
  useLayoutEffect(() => fitAgain.current?.(), [size.height, size.width]);
  useEffect(() => {
    const isThere = fitted.current === contentFitKey;
    fitted.current = contentFitKey;
    if (latest.current.isCapturing) return;
    let timerId = 0;
    let frameId = 0;
    let retryFrameId = 0;
    const fit = () => {
      const { viewAxis: axis } = latest.current;
      fitCameraToBounds({ ...latest.current, controls: controlsRef.current, viewAxis: axis, margin: axis ? VIEWER_FIT_MARGIN : latest.current.homeMargin, glides: isThere && latest.current.glides });
    };
    let fittedAt: { camera: THREE.Camera; taken: number } | null = null;
    const isTaken = () => fittedAt?.camera === latest.current.camera && fittedAt.taken !== timesTaken(fittedAt.camera);
    const cancel = () => {
      window.clearTimeout(timerId);
      window.cancelAnimationFrame(frameId);
      window.cancelAnimationFrame(retryFrameId);
    };
    fitAgain.current = () => {
      cancel();
      timerId = window.setTimeout(() => {
        frameId = window.requestAnimationFrame(() => {
          retryFrameId = window.requestAnimationFrame(() => {
            fitAgain.current = null;
            if (!isTaken()) fit();
          });
        });
      }, VIEWER_FIT_RETRY_DELAY_MS);
    };
    fitAgain.current();
    fit();
    fittedAt = { camera: latest.current.camera, taken: timesTaken(latest.current.camera) };
    return () => {
      cancel();
      fitAgain.current = null;
    };
  }, [contentFitKey, controlsRef, signal, viewAxisSignal]);
  return null;
}

/** On a view that is hardly larger than what covers it, the part would vanish instead. */
const MOST_COVERED = 0.42;

/** Two opposite edges as shares of the view between them. */
function sharesOf(first: number, second: number, length: number): [number, number] {
  const total = (first + second) / Math.max(length, 1);
  const kept = total > MOST_COVERED ? MOST_COVERED / total : 1;
  return [first, second].map((pixels) => pixels / Math.max(length, 1) * kept) as [number, number];
}

type Size = { width: number; height: number };

function coveredShares({ top, right, bottom, left }: Covered, { width, height }: Size): Covered {
  const [above, below] = sharesOf(top, bottom, height);
  const [before, after] = sharesOf(left, right, width);
  return { top: above, right: after, bottom: below, left: before };
}

/** The middle of what nothing lies over, from the middle of the view to the right and down, in heights of the view. */
interface Middle { x: number; y: number }
/** Where the camera has put it. */
export type MiddleRef = MutableRefObject<Middle>;

function middleOf({ top, right, bottom, left }: Covered, { width, height }: Size): Middle {
  return { x: (left - right) / 2 * width / Math.max(height, 1), y: (top - bottom) / 2 };
}

const SLIDE_MS = 260;

/** Slides the view as cards come and go at its edges, so that what was in the middle of the free part stays there. It does not turn or zoom. */
export function KeepInMiddle({ covered, middle, controlsRef, isCapturing, reducedMotion }: { covered: Covered; middle: MiddleRef; controlsRef: MutableRefObject<ViewerOrbitControls | null>; isCapturing: boolean; reducedMotion: boolean }) {
  const { camera, invalidate, size } = useThree();
  const { width, height } = size;
  const sizeBefore = useRef(size);
  useEffect(() => {
    const isResized = sizeBefore.current.width !== width || sizeBefore.current.height !== height;
    sizeBefore.current = { width, height } as typeof size;
    const controls = controlsRef.current;
    if (isCapturing || !controls || !height) return;
    const from = middle.current;
    const to = middleOf(coveredShares(covered, { width, height }), { width, height });
    if (Math.abs(to.x - from.x) + Math.abs(to.y - from.y) < 1e-4) return;
    finishGlide(camera);
    const slideTo = (x: number, y: number) => {
      camera.updateMatrix();
      panCamera(camera, controls.target, (x - middle.current.x) * height, (y - middle.current.y) * height, height);
      middle.current = { x, y };
      controls.update();
      invalidate();
    };
    if (isResized || reducedMotion) return slideTo(to.x, to.y);
    let frame = 0;
    let start: number | null = null;
    const step = (now: number) => {
      start ??= now;
      const left = (1 - Math.min(1, (now - start) / SLIDE_MS)) ** 3;
      slideTo(to.x + (from.x - to.x) * left, to.y + (from.y - to.y) * left);
      if (left > 0) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [camera, controlsRef, covered, height, invalidate, isCapturing, middle, reducedMotion, width]);
  return null;
}

function fitCameraToBounds({
  bounds,
  camera,
  controls,
  covered: pixels = NOTHING_COVERED,
  glides,
  homeMargin,
  invalidate,
  margin,
  middle,
  size,
  viewAxis
}: {
  bounds: ReturnType<typeof useBounds>;
  camera: THREE.Camera;
  controls: ViewerOrbitControls | null;
  covered?: Covered;
  glides: boolean;
  homeMargin?: number;
  invalidate: () => void;
  margin: number;
  middle?: MiddleRef;
  size: Size;
  viewAxis: GizmoViewRequest | null;
}) {
  const { box, center, distance } = bounds.refresh().clip().getSize();
  const aspect = size.width / Math.max(size.height, 1);
  const covered = coveredShares(pixels, size);
  const pose = viewerCameraResetPose(
    box,
    center,
    distance,
    viewAxis,
    camera instanceof THREE.PerspectiveCamera ? camera.fov : undefined,
    aspect,
    homeMargin,
    covered
  );
  const span = camera instanceof THREE.OrthographicCamera ? uncoveredVerticalSpan(box, pose, aspect, margin, covered)
    : camera instanceof THREE.PerspectiveCamera ? 2 * pose.position.distanceTo(pose.target) * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) : 0;
  const placed = amidCovered(pose, span, aspect, covered);
  if (middle) middle.current = middleOf(covered, size);
  if (glides && controls) return glideToPose(camera, controls, placed, { about: center.clone(), span, onMove: invalidate });
  if (camera instanceof THREE.OrthographicCamera) setVerticalSpan(camera, span, aspect);
  applyViewerCameraPose(camera, controls, placed);
  invalidate();
}

export function GizmoCameraReset({ view, signal, controlsRef, covered, middle, glides = false }: { view: GizmoViewRequest | null; signal: number; controlsRef: MutableRefObject<ViewerOrbitControls | null>; covered?: Covered; middle?: MiddleRef; glides?: boolean }) {
  const bounds = useBounds();
  const { camera, invalidate, size } = useThree();
  const appliedSignalRef = useRef(0);
  useEffect(() => {
    if (!view || signal === 0 || appliedSignalRef.current === signal) return;
    appliedSignalRef.current = signal;
    fitCameraToBounds({
      bounds,
      camera,
      controls: controlsRef.current,
      covered,
      glides,
      invalidate,
      margin: VIEWER_FIT_MARGIN,
      middle,
      size,
      viewAxis: view
    });
  }, [bounds, camera, controlsRef, covered, glides, invalidate, middle, signal, size, view]);
  return null;
}
