import { afterEach, expect, test, vi } from "vitest";
import { mountScene, type TestScene } from "./sceneTestHarness";
import { isViewerRendererStatsEnabled, SceneFirstFrameSignal } from "./viewerRuntime";

let scene: TestScene | undefined;
afterEach(async () => {
  await scene?.unmount();
  scene = undefined;
  vi.unstubAllGlobals();
});

test("the loading overlay is told once, and only after a frame was drawn", async () => {
  const onPainted = vi.fn();
  scene = await mountScene(<SceneFirstFrameSignal onPainted={onPainted} />);
  const render = vi.spyOn(scene.state.gl, "render");
  onPainted.mockImplementation(() => expect(render).toHaveBeenCalled());
  expect(onPainted).not.toHaveBeenCalled();

  await scene.frame();
  await scene.frame();
  expect(onPainted).toHaveBeenCalledTimes(1);
});

test("renderer statistics are off unless asked for", () => {
  const stub = (search: string, stored: string | null) => vi.stubGlobal("window", { location: { search }, localStorage: { getItem: () => stored } });
  stub("", null);
  expect(isViewerRendererStatsEnabled()).toBe(false);
  stub("?openfeaPerf=1", null);
  expect(isViewerRendererStatsEnabled()).toBe(true);
  stub("", "1");
  expect(isViewerRendererStatsEnabled()).toBe(true);
});
