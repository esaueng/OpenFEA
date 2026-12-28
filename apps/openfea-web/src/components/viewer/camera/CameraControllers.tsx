import { OrbitControls, useBounds } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { type MutableRefObject, useEffect, useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import type { RotationAxis } from "../../../modelOrientation";
import type { ProjectionMode } from "../../../workspaceViewTypes";
import { applyViewerCameraPose, cameraForProjection, DEFAULT_HOME_FIT_MARGIN, fitOrthographicCamera, type GizmoViewRequest, panCamera, resizeProjectionCamera, VIEWER_FIT_MARGIN, VIEWER_ISOMETRIC_GIZMO_VIEW, viewerCameraResetPose, type ViewerOrbitControls } from "./cameraPoses";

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
 */
export function BoundsCameraReset({ contentFitKey, signal, viewAxis, viewAxisSignal, controlsRef, isCapturing = false, homeMargin = DEFAULT_HOME_FIT_MARGIN }: { contentFitKey: string; signal: number; viewAxis: RotationAxis | null; viewAxisSignal: number; controlsRef: MutableRefObject<ViewerOrbitControls | null>; isCapturing?: boolean; homeMargin?: number }) {
  const bounds = useBounds();
  const { camera, invalidate, size } = useThree();
  const latest = useRef({ bounds, camera, invalidate, size, viewAxis, isCapturing, homeMargin });
  useLayoutEffect(() => {
    latest.current = { bounds, camera, invalidate, size, viewAxis, isCapturing, homeMargin };
  });
  useEffect(() => {
    if (latest.current.isCapturing) return;
    let cancelled = false;
    let frameId = 0;
    let retryFrameId = 0;
    const fit = () => {
      if (cancelled) return;
      const { viewAxis: axis } = latest.current;
      fitCameraToBounds({ ...latest.current, controls: controlsRef.current, viewAxis: axis, margin: axis ? VIEWER_FIT_MARGIN : latest.current.homeMargin });
    };
    const retryTimerId = window.setTimeout(() => {
      frameId = window.requestAnimationFrame(() => {
        retryFrameId = window.requestAnimationFrame(fit);
      });
    }, VIEWER_FIT_RETRY_DELAY_MS);
    fit();
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimerId);
      if (frameId) window.cancelAnimationFrame(frameId);
      if (retryFrameId) window.cancelAnimationFrame(retryFrameId);
    };
  }, [contentFitKey, controlsRef, signal, viewAxisSignal]);
  return null;
}

function fitCameraToBounds({
  bounds,
  camera,
  controls,
  homeMargin,
  invalidate,
  margin,
  size,
  viewAxis
}: {
  bounds: ReturnType<typeof useBounds>;
  camera: THREE.Camera;
  controls: ViewerOrbitControls | null;
  homeMargin?: number;
  invalidate: () => void;
  margin: number;
  size: { width: number; height: number };
  viewAxis: Exclude<GizmoViewRequest, "iso"> | null;
}) {
  const { box, center, distance } = bounds.refresh().clip().getSize();
  const pose = viewerCameraResetPose(
    box,
    center,
    distance,
    viewAxis,
    camera instanceof THREE.PerspectiveCamera ? camera.fov : undefined,
    size.width / size.height,
    homeMargin
  );
  applyViewerCameraPose(camera, controls, pose);
  if (camera instanceof THREE.OrthographicCamera) {
    fitOrthographicCamera(camera, box, pose.target, pose.position.clone().sub(pose.target), pose.up, size.width / Math.max(size.height, 1), margin);
  }
  invalidate();
}

export function GizmoCameraReset({ view, signal, controlsRef }: { view: GizmoViewRequest | null; signal: number; controlsRef: MutableRefObject<ViewerOrbitControls | null> }) {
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
      invalidate,
      margin: VIEWER_FIT_MARGIN,
      size,
      viewAxis: view === VIEWER_ISOMETRIC_GIZMO_VIEW ? null : view
    });
  }, [bounds, camera, controlsRef, invalidate, signal, size, view]);
  return null;
}
