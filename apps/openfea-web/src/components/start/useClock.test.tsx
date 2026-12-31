// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useClock } from "./useClock";

let frames: FrameRequestCallback[] = [];
let now = 0;
const draw = (ms: number) => act(() => {
  now += ms;
  for (const frame of frames.splice(0)) frame(now);
});

beforeEach(() => {
  frames = [];
  now = 1000;
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("goes on while it is on, from where it stood, and starts anew with another run", () => {
  const { result, rerender } = renderHook(({ isOn, run }) => useClock(isOn, run), { initialProps: { isOn: true, run: 1 } });
  draw(16);
  draw(20);
  draw(20);
  expect(result.current).toBeCloseTo(0.04);
  rerender({ isOn: false, run: 1 });
  expect(frames).toHaveLength(0);
  expect(result.current).toBeCloseTo(0.04);
  rerender({ isOn: true, run: 1 });
  draw(5_000);
  draw(20);
  expect(result.current).toBeCloseTo(0.06);
  // A window that was in the background does not leap ahead.
  draw(60_000);
  expect(result.current).toBeCloseTo(0.11);
  rerender({ isOn: true, run: 2 });
  expect(result.current).toBe(0);
});
