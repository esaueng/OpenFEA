import { useThree } from "@react-three/fiber";
import { type RefObject, useEffect, useRef } from "react";
import * as THREE from "three";
import { type ScreenPull, screenPull, stretchOf } from "../../arrowPull";
import type { ScreenPoint } from "../../calloutLabelLayout";
import { COARSE_POINTER_QUERY, matchesMedia } from "../../hooks/useMediaQuery";
import { isHidden } from "./annotations/sceneLabels";
import type { ViewerOrbitControls } from "./camera/cameraPoses";

export interface ArrowPull {
  onStart: () => void;
  /** How many times its length the arrow is pulled to, in fine steps while Shift is held. */
  onPull: (stretch: number, fine: boolean) => void;
  /** Lets go of it, or takes the pull back. */
  onEnd: (keep: boolean) => void;
}

/** Both ends of an arrow. */
export interface PullEnds { fixed: THREE.Vector3; free: THREE.Vector3 }

/** What the handle at the free end of an arrow carries as `userData`, in its own coordinates. */
export interface PullHandleData { openfeaPull: PullEnds & { radius: number } }

/** How near to its middle a press takes hold of a handle that looks smaller than this, in pixels. */
const REACH = { mouse: 14, finger: 24 };

/** Pulls the handle of the open load. A press anywhere else is left to the camera and to picking. */
export function PullControls({ controlsRef, pull, onInteractionChange }: { controlsRef: RefObject<ViewerOrbitControls | null>; pull: ArrowPull; onInteractionChange: (interacting: boolean) => void }) {
  const camera = useThree((state) => state.camera);
  const scene = useThree((state) => state.scene);
  const element = useThree((state) => state.gl.domElement);
  // Registered once, so that these listeners stay before those that move the camera.
  const latest = useRef({ camera, pull, onInteractionChange });
  useEffect(() => { latest.current = { camera, pull, onInteractionChange }; });

  useEffect(() => {
    let drag: { pointerId: number; from: ScreenPoint; by: ScreenPull; moved: ScreenPoint } | null = null;
    /** The click that follows a pull picks nothing. */
    let swallowsClick = false;
    let isOver = false;
    const ray = new THREE.Raycaster();

    function handleUnder(event: PointerEvent): ScreenPull | null {
      let handle: THREE.Object3D | null = null;
      scene.traverseVisible((object) => {
        if (object.userData.openfeaPull) handle = object;
      });
      if (!handle) return null;
      const { userData, matrixWorld } = handle as THREE.Object3D;
      const { fixed, free, radius } = (userData as PullHandleData).openfeaPull;
      const frame = element.getBoundingClientRect();
      const { camera: eye } = latest.current;
      const [fixedInScene, freeInScene] = [fixed, free].map((end) => end.clone().applyMatrix4(matrixWorld)) as [THREE.Vector3, THREE.Vector3];
      const [fixedAt, freeAt] = [fixedInScene, freeInScene].map((point) => {
        const seen = point.clone().project(eye);
        return { x: frame.left + (seen.x + 1) / 2 * frame.width, y: frame.top + (1 - seen.y) / 2 * frame.height, inSight: Math.abs(seen.z) <= 1 };
      }) as [ScreenPoint, ScreenPoint & { inSight: boolean }];
      const reach = event.pointerType === "touch" || (!event.pointerType && matchesMedia(COARSE_POINTER_QUERY)) ? REACH.finger : REACH.mouse;
      ray.setFromCamera(new THREE.Vector2((event.clientX - frame.left) / frame.width * 2 - 1, 1 - (event.clientY - frame.top) / frame.height * 2), eye);
      const isOnHandle = ray.ray.distanceToPoint(freeInScene) <= radius * matrixWorld.getMaxScaleOnAxis();
      if (!freeAt.inSight || (!isOnHandle && Math.hypot(event.clientX - freeAt.x, event.clientY - freeAt.y) > reach)) return null;
      const from = eye instanceof THREE.OrthographicCamera ? eye.getWorldDirection(new THREE.Vector3()).multiplyScalar(-eye.position.distanceTo(freeInScene)).add(freeInScene) : eye.position;
      return isHidden(freeInScene, from, scene) ? null : screenPull(fixedAt, freeAt);
    }

    function end(keep: boolean): void {
      if (!drag) return;
      const { pointerId } = drag;
      drag = null;
      window.removeEventListener("keydown", keyed, { capture: true });
      window.removeEventListener("keyup", keyed, { capture: true });
      if (controlsRef.current) controlsRef.current.enabled = true;
      if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
      element.style.cursor = "";
      latest.current.pull.onEnd(keep);
      latest.current.onInteractionChange(false);
    }

    const show = (fine: boolean) => drag && latest.current.pull.onPull(stretchOf(drag.by, drag.moved), fine);

    /** Escape takes the pull back, and Shift counts from the moment it is pressed. */
    function keyed(event: KeyboardEvent): void {
      if (event.key === "Shift") show(event.type === "keydown");
      if (event.key !== "Escape" || event.type !== "keydown") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      end(false);
    }

    function pressed(event: PointerEvent): void {
      swallowsClick = false;
      if (drag) return event.stopImmediatePropagation();
      const by = event.button === 0 ? handleUnder(event) : null;
      if (!by) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      drag = { pointerId: event.pointerId, from: { x: event.clientX, y: event.clientY }, by, moved: { x: 0, y: 0 } };
      swallowsClick = true;
      if (controlsRef.current) controlsRef.current.enabled = false;
      element.setPointerCapture(event.pointerId);
      element.style.cursor = "grabbing";
      window.addEventListener("keydown", keyed, { capture: true });
      window.addEventListener("keyup", keyed, { capture: true });
      latest.current.onInteractionChange(true);
      latest.current.pull.onStart();
    }

    function moved(event: PointerEvent): void {
      if (drag) {
        event.stopImmediatePropagation();
        if (event.pointerId !== drag.pointerId) return;
        drag.moved = { x: event.clientX - drag.from.x, y: event.clientY - drag.from.y };
        return void show(event.shiftKey);
      }
      if (event.buttons) return;
      const wasOver = isOver;
      isOver = handleUnder(event) !== null;
      if (isOver) {
        event.stopImmediatePropagation();
        element.style.cursor = "grab";
      } else if (wasOver) element.style.cursor = "";
    }

    function released(event: PointerEvent): void {
      if (!drag) return;
      event.stopImmediatePropagation();
      if (event.pointerId === drag.pointerId) end(event.type === "pointerup");
    }

    const lost = (event: PointerEvent) => { if (event.pointerId === drag?.pointerId) end(false); };

    function clicked(event: MouseEvent): void {
      if (swallowsClick) event.stopImmediatePropagation();
      swallowsClick = false;
    }

    const capture = { capture: true };
    element.addEventListener("pointerdown", pressed, capture);
    element.addEventListener("pointermove", moved, capture);
    element.addEventListener("pointerup", released, capture);
    element.addEventListener("pointercancel", released, capture);
    element.addEventListener("lostpointercapture", lost);
    element.addEventListener("click", clicked, capture);
    return () => {
      end(false);
      element.removeEventListener("pointerdown", pressed, capture);
      element.removeEventListener("pointermove", moved, capture);
      element.removeEventListener("pointerup", released, capture);
      element.removeEventListener("pointercancel", released, capture);
      element.removeEventListener("lostpointercapture", lost);
      element.removeEventListener("click", clicked, capture);
    };
  }, [controlsRef, element, scene]);

  return null;
}
