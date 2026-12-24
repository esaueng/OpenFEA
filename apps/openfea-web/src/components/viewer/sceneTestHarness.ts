import { createRoot, events, extend, type RootState } from "@react-three/fiber";
import { act, type ReactNode } from "react";
import * as THREE from "three";
import { installThreeConsoleFilter } from "../threeConsoleFilter";

installThreeConsoleFilter();
extend(THREE as unknown as Parameters<typeof extend>[0]);
// The parts of the browser the scene uses, without a document.
(globalThis as { window?: unknown }).window ??= {
  navigator: globalThis.navigator,
  location: { search: "" },
  atob: globalThis.atob,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  requestAnimationFrame: (callback: FrameRequestCallback) => globalThis.setTimeout(() => callback(performance.now()), 0),
  cancelAnimationFrame: globalThis.clearTimeout,
  addEventListener: () => {},
  removeEventListener: () => {}
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Mounts scene components in Node: real React effects and frames, no WebGL. */
export interface TestScene {
  readonly state: RootState;
  render(element: ReactNode): Promise<void>;
  /** Runs one frame, with every `useFrame` callback. */
  frame(): Promise<void>;
  /** Clicks where the camera sees a point of the scene, with button 2 for a right click. */
  click(point: THREE.Vector3, modifiers?: { ctrlKey?: boolean; button?: 2; pointerType?: "mouse" | "touch" }): Promise<void>;
  /** Moves the pointer there, and returns the cursor it then has. */
  pointAt(point: THREE.Vector3): Promise<string>;
  unmount(): Promise<void>;
}

export async function mountScene(element: ReactNode, size = { width: 1200, height: 800 }): Promise<TestScene> {
  const stubElement = () => {
    const target = new EventTarget();
    return Object.assign(target, {
      ...size,
      style: {},
      clientWidth: size.width,
      clientHeight: size.height,
      closest: () => null,
      getBoundingClientRect: () => ({ left: 0, top: 0, ...size }),
      getRootNode: () => target,
      ownerDocument: target,
      hasPointerCapture: () => false,
      setPointerCapture: () => {},
      releasePointerCapture: () => {}
    }) as unknown as HTMLCanvasElement;
  };
  const canvas = stubElement();
  // Fiber listens on the element around the canvas.
  const container = stubElement();
  const renderer = {
    domElement: canvas,
    autoClear: true,
    render: () => {},
    clear: () => {},
    clearDepth: () => {},
    setSize: () => {},
    setPixelRatio: () => {},
    dispose: () => {},
    shadowMap: { enabled: false, type: THREE.PCFShadowMap },
    info: { render: {}, memory: {} },
    xr: { addEventListener: () => {}, removeEventListener: () => {} }
  } as unknown as THREE.WebGLRenderer;

  // Fiber resolves its own copy of three.js in Node, so the camera is made from ours: the
  // viewer tells projections apart with instanceof.
  const camera = new THREE.PerspectiveCamera(45, size.width / size.height, 0.1, 1000);
  camera.position.set(4.8, 4.8, 4.8);
  const root = createRoot(canvas);
  await root.configure({ gl: renderer, camera, size: { ...size, top: 0, left: 0 }, frameloop: "never", dpr: 1, events });
  let state!: RootState;
  let time = 0;
  const render = async (next: ReactNode) => {
    await act(async () => {
      state = root.render(next).getState();
    });
  };
  await render(element);
  state.events.connect?.(container);
  const send = (types: string[], point: THREE.Vector3, modifiers = {}) => act(async () => {
    state.camera.updateMatrixWorld();
    const { x, y } = point.clone().project(state.camera);
    const at = { offsetX: ((x + 1) / 2) * size.width, offsetY: ((1 - y) / 2) * size.height };
    for (const type of types) {
      const event = Object.assign(new Event(type, { cancelable: true }), at, { clientX: at.offsetX, clientY: at.offsetY, isPrimary: true, ...modifiers });
      canvas.dispatchEvent(event);
      if (!event.cancelBubble) container.dispatchEvent(event);
    }
  });
  return {
    get state() { return state; },
    render,
    frame: () => act(async () => state.advance((time += 16))),
    click: (point, modifiers) => send(["pointerdown", "pointerup", modifiers?.button === 2 ? "contextmenu" : "click"], point, modifiers),
    pointAt: async (point) => {
      await send(["pointermove"], point);
      return canvas.style.cursor;
    },
    unmount: () => act(async () => root.unmount())
  };
}
