import { describe, expect, test, vi } from "vitest";
import { preparePlaybackFrames, type PlaybackFrameCacheInput } from "../resultPlaybackCache";
import { createPlaybackController, playbackCacheLabel } from "./playbackController";
import { resultSessionReducer } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { dynamicResults, runtimeFor, sampleWorkspace, settled } from "./testSupport";
import { createWorkspaceStore, patchSlice, studyOf } from "./workspaceState";

/** A display that draws only when told how much time has passed. */
function fakeClock() {
  let now = 0;
  let pending: ((timestamp: number) => void) | null = null;
  return {
    request: (callback: (timestamp: number) => void) => { pending = callback; return 1; },
    cancel: () => { pending = null; },
    isRunning: () => pending !== null,
    advance(milliseconds: number, stepMs = 20) {
      for (let elapsed = 0; elapsed < milliseconds; elapsed += stepMs) {
        now += stepMs;
        const callback = pending;
        pending = null;
        callback?.(now);
      }
    }
  };
}

async function workspace(prepare: (input: PlaybackFrameCacheInput) => Promise<ReturnType<typeof preparePlaybackFrames>> = async (input) => preparePlaybackFrames(input)) {
  const opened = await sampleWorkspace("dynamic_structural", { navigation: { activeStep: "results" } });
  const study = studyOf(opened)!;
  const signature = runInputsSignature(opened.document.project!, study, opened.document.displayModel);
  const runtime = runtimeFor({ ...opened, results: resultSessionReducer({}, { type: "completed", studyId: study.id, runId: "run-1", bundle: dynamicResults("run-1"), inputsSignature: signature, currentSignature: signature, elapsedMs: null }) });
  const preparePlaybackFramesInWorker = vi.fn(prepare);
  const clock = fakeClock();
  const playback = createPlaybackController(runtime, { preparePlaybackFrames: preparePlaybackFramesInWorker as never }, clock);
  const stop = playback.start();
  await settled();
  return { ...runtime, clock, playback, stop, prepare: preparePlaybackFramesInWorker, state: () => runtime.store.getState() };
}

describe("playback", () => {
  test("the viewer gets every frame while the store hears about it four times a second", async () => {
    const { clock, playback, state, store } = await workspace();
    const drawn = vi.fn();
    playback.frames.subscribe(drawn);
    const positions: number[] = [];
    const stopListening = store.subscribe(() => positions.push(state().playback.framePosition));
    playback.setFps(30);
    playback.toggle();
    positions.length = 0;
    // The hold at the first frame, then motion.
    clock.advance(500 + 1000);
    expect(drawn.mock.calls.length).toBeGreaterThan(20);
    expect(positions.length).toBeLessThanOrEqual(6);
    expect(Math.max(...positions)).toBeGreaterThan(0);
    stopListening();
  });

  test("starting playback shows the deformed shape", async () => {
    const { playback, state } = await workspace();
    expect(state().viewer.showDeformed).toBe(false);
    playback.toggle();
    expect(state()).toMatchObject({ viewer: { showDeformed: true }, playback: { playing: true } });
    playback.toggle();
    expect(state()).toMatchObject({ viewer: { showDeformed: true }, playback: { playing: false } });
  });

  test("no frame is drawn while the view is being orbited, and the current one is drawn on release", async () => {
    const { clock, playback } = await workspace();
    playback.toggle();
    clock.advance(600);
    const drawn = vi.fn();
    playback.frames.subscribe(drawn);
    playback.setViewerInteracting(true);
    clock.advance(400);
    expect(drawn).not.toHaveBeenCalled();
    playback.setViewerInteracting(false);
    expect(drawn).toHaveBeenCalledOnce();
  });

  test("how frames are played and drawn does not prepare them again; another measure does", async () => {
    // Deformation used to count too, so the first press of Play threw away the frames just prepared for it.
    const { playback, prepare, store } = await workspace();
    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare.mock.calls[0]?.[0]).toMatchObject({ playbackFps: 30, frameIndexes: [0, 1, 2, 3, 4] });
    playback.setFps(24);
    playback.setReverseLoop(true);
    playback.toggle();
    playback.toggle();
    store.update((state) => patchSlice(state, "viewer", { stressExaggeration: 3, colorScaleSettings: { any: { rangeMode: "auto", bands: "discrete" } as never } }));
    expect(prepare).toHaveBeenCalledOnce();
    expect(store.getState().playback.cache.status).toBe("ready");
    store.update((state) => patchSlice(state, "viewer", { resultMode: "displacement" }));
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  test("a reverse loop turns around at the last frame", async () => {
    const { clock, playback, state } = await workspace();
    playback.setReverseLoop(true);
    playback.setFps(10);
    playback.showFrame(4);
    playback.toggle();
    clock.advance(500 + 300);
    expect(state().playback.framePosition).toBeLessThan(4);
    expect(state().playback.framePosition).toBeGreaterThan(1);
  });

  test("a failed preparation falls back to live playback in plain words", async () => {
    const { state, playback, clock } = await workspace(async () => { throw new Error("DataCloneError: ArrayBuffer at index 0 is already detached"); });
    expect(playbackCacheLabel(state().playback.cache)).toBe("Using live playback for this browser");
    playback.toggle();
    clock.advance(1500);
    expect(state().playback.framePosition).toBeGreaterThan(0);
  });

  test("a frame chosen on the timeline is where playback goes on from", async () => {
    const { clock, playback, state } = await workspace();
    playback.showFrame(2);
    expect(state().playback).toMatchObject({ frameIndex: 2, framePosition: 2 });
    playback.toggle();
    clock.advance(20);
    expect(state().playback.framePosition).toBeGreaterThanOrEqual(2);
  });

  test("the loop ends with playback and with the workspace", async () => {
    const { clock, playback, stop, store } = await workspace();
    playback.toggle();
    expect(clock.isRunning()).toBe(true);
    store.update((state) => patchSlice(state, "navigation", { activeStep: "loads" }));
    expect(clock.isRunning()).toBe(false);
    store.update((state) => patchSlice(state, "navigation", { activeStep: "results" }));
    playback.toggle();
    stop();
    expect(clock.isRunning()).toBe(false);
  });

  test("results with a single state have no timeline", async () => {
    const store = createWorkspaceStore(await sampleWorkspace());
    const playback = createPlaybackController({ ...runtimeFor(store.getState()), store }, { preparePlaybackFrames: vi.fn() as never }, fakeClock());
    const stop = playback.start();
    playback.setPlaying(true);
    expect(store.getState().playback.playing).toBe(false);
    stop();
  });
});
