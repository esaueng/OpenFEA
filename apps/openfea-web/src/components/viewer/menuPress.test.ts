// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { listenForMenuPress } from "./menuPress";

const canvas = document.createElement("canvas");
const ask = vi.fn();
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  stop = listenForMenuPress(canvas, ask);
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  ask.mockReset();
});

/** False when the event went no further. */
function send(type: string, init: PointerEventInit = {}): boolean {
  const heard = vi.fn();
  const parent = document.createElement("div");
  parent.appendChild(canvas);
  parent.addEventListener(type, heard);
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerType: "mouse", button: 2, clientX: 10, clientY: 10, ...init });
  canvas.dispatchEvent(event);
  return heard.mock.calls.length > 0;
}
const touch = (type: string, init: PointerEventInit = {}) => send(type, { pointerType: "touch", button: 0, ...init });

test("a right click asks once, when the button is let go, wherever the system sends its menu event", () => {
  // Windows sends it after the button is let go.
  send("pointerdown");
  send("pointerup");
  expect(send("contextmenu")).toBe(false);
  expect(ask).toHaveBeenCalledOnce();
  // Linux and macOS send it when the button goes down.
  send("pointerdown");
  send("contextmenu");
  expect(ask).toHaveBeenCalledOnce();
  send("pointerup", { clientX: 40 });
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask.mock.lastCall![0]).toMatchObject({ clientX: 40 });
});

test("a long press asks, and the click that ends it picks nothing", () => {
  touch("pointerdown");
  vi.advanceTimersByTime(600);
  expect(ask).toHaveBeenCalledOnce();
  // Android also sends its menu event.
  touch("contextmenu");
  touch("pointerup");
  expect(touch("click")).toBe(false);
  expect(ask).toHaveBeenCalledOnce();
});

test("a tap, a drag and a second finger do not ask", () => {
  touch("pointerdown");
  vi.advanceTimersByTime(200);
  touch("pointerup");
  expect(touch("click")).toBe(true);
  touch("pointerdown");
  touch("pointermove", { clientX: 30 });
  vi.advanceTimersByTime(600);
  touch("pointerup");
  touch("pointerdown");
  touch("pointerdown", { isPrimary: false, clientX: 90 });
  vi.advanceTimersByTime(600);
  touch("pointerup");
  touch("pointerup", { isPrimary: false });
  expect(ask).not.toHaveBeenCalled();
});
