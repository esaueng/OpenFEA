import { useThree } from "@react-three/fiber";
import { useEffect } from "react";

const LONG_PRESS_MS = 500;
/** How far a resting finger may slip, in CSS pixels. */
const SLIP_PX = 8;

/**
 * Asks for the card of a face with a right click, or with a long press where there is no
 * right button. The right button also moves the view, so it counts when it is let go, and
 * the scene drops a press that has travelled.
 */
export function listenForMenuPress(view: HTMLElement, ask: (event: MouseEvent) => void): () => void {
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  let down: PointerEvent | null = null;
  let asked = false;
  let answered = false;
  let timer: number | undefined;
  const stop = () => window.clearTimeout(timer);

  view.addEventListener("pointerdown", (event) => {
    stop();
    // A second finger turns the press into a gesture.
    const alone = event.isPrimary;
    down = event;
    asked = answered = false;
    if (event.pointerType === "touch" && alone) timer = window.setTimeout(() => {
      answered = true;
      ask(event);
    }, LONG_PRESS_MS);
  }, options);
  view.addEventListener("pointermove", (event) => {
    if (down && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > SLIP_PX) stop();
  }, options);
  view.addEventListener("pointercancel", () => {
    stop();
    down = null;
  }, options);
  view.addEventListener("pointerup", (event) => {
    stop();
    down = null;
    if (asked) ask(event);
    asked = false;
  }, options);
  // Some systems send it when the button goes down, others when it is let go.
  view.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!down) ask(event);
    else if (down.pointerType !== "touch") asked = true;
  }, options);
  view.addEventListener("click", (event) => {
    if (answered) event.stopPropagation();
  }, options);
  return () => {
    stop();
    listeners.abort();
  };
}

export function MenuPress() {
  const { gl, get } = useThree();
  useEffect(() => listenForMenuPress(gl.domElement, (event) => get().events.handlers?.onContextMenu(event as PointerEvent)), [get, gl]);
  return null;
}
