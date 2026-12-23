import { packResultFieldsForPlayback, playbackFieldsForResultMode, playbackMemoryBudgetBytes, type PackedPreparedPlaybackCache } from "../resultPlaybackCache";
import { advancePlaybackTimeline, frameIndexForPlaybackOrdinal, PLAYBACK_ENDPOINT_HOLD_MS, playbackOrdinalForSolverFramePosition, solverFramePositionForPlaybackOrdinal, type PlaybackDirection } from "../resultPlaybackTimeline";
import type { ResultPlaybackFrameController, ResultPlaybackFrameSnapshot } from "../workspaceViewTypes";
import type { WorkspaceRuntime } from "./runtime";
import type { WorkspaceServices } from "./services";
import { withPlainView } from "./navigation";
import { shallowEqual, watch } from "./store";
import { patchSlice, WORKSPACE_LOG_LIMIT, type PlaybackState } from "./workspaceState";

/** How often the timeline readout moves during playback. The viewer itself is fed every frame. */
const UI_COMMIT_INTERVAL_MS = 250;
const CACHE_PREPARATION_FPS = 30;
const ENDPOINT_EPSILON = 0.0001;

export type PlaybackController = ReturnType<typeof createPlaybackController>;

export interface AnimationClock {
  request: (callback: (timestamp: number) => void) => number;
  cancel: (handle: number) => void;
}

const browserClock: AnimationClock = {
  request: (callback) => window.requestAnimationFrame(callback),
  cancel: (handle) => window.cancelAnimationFrame(handle)
};

/**
 * Transient and mode-shape animation. The loop runs outside React: it hands
 * prepared frames straight to the viewer and updates the store a few times a
 * second for the timeline.
 */
export function createPlaybackController(runtime: WorkspaceRuntime, services: Pick<WorkspaceServices, "preparePlaybackFrames">, clock: AnimationClock = browserClock) {
  const { store, select } = runtime;
  const frames = createFrameChannel();
  let position = { framePosition: 0, ordinalPosition: 0 };
  let direction: PlaybackDirection = 1;
  let endpointHoldRemainingMs = 0;
  let viewerInteracting = false;

  const patchPlayback = (patch: Partial<PlaybackState>) => store.update((state) => (
    Object.entries(patch).every(([key, value]) => Object.is(state.playback[key as keyof PlaybackState], value)) ? state : patchSlice(state, "playback", patch)
  ));

  function restartFrom(ordinalPosition: number): void {
    const { reverseLoop } = store.getState().playback;
    const lastOrdinal = select.frameIndexes(store.getState()).length - 1;
    const atEnd = ordinalPosition >= lastOrdinal - ENDPOINT_EPSILON;
    direction = reverseLoop && lastOrdinal >= 1 && atEnd ? -1 : 1;
    endpointHoldRemainingMs = lastOrdinal >= 1 && (atEnd || ordinalPosition <= ENDPOINT_EPSILON) ? PLAYBACK_ENDPOINT_HOLD_MS : 0;
  }

  function showInViewer(framePosition: number): void {
    const { cache } = store.getState().playback;
    if (cache.status === "ready" && cache.cache.packed) frames.setPackedFrame(cache.cache.packed, framePosition);
  }

  function commitPosition(): void {
    patchPlayback({ ...position, frameIndex: frameIndexForPlaybackOrdinal(select.frameIndexes(store.getState()), position.ordinalPosition) });
  }

  function runLoop(fps: number): () => void {
    const frameDurationMs = 1000 / Math.max(1, Math.min(30, fps));
    let handle = 0;
    let lastTimestamp: number | null = null;
    let lastViewerTimestamp = 0;
    let lastCommittedTimestamp = 0;
    const advance = (timestamp: number) => {
      const state = store.getState();
      const frameIndexes = select.frameIndexes(state);
      if (lastTimestamp !== null && frameIndexes.length > 1) {
        const next = advancePlaybackTimeline({
          frameCount: frameIndexes.length,
          frameDurationMs,
          elapsedMs: timestamp - lastTimestamp,
          mode: state.playback.reverseLoop ? "reverse" : "restart",
          state: { ordinalPosition: position.ordinalPosition, direction, endpointHoldRemainingMs }
        });
        direction = next.direction;
        endpointHoldRemainingMs = next.endpointHoldRemainingMs;
        position = { ordinalPosition: next.ordinalPosition, framePosition: solverFramePositionForPlaybackOrdinal(frameIndexes, next.ordinalPosition) };
        // Orbiting has priority: time keeps running, but no frame is drawn
        // until the pointer is released.
        if (!viewerInteracting && timestamp - lastViewerTimestamp >= frameDurationMs) {
          lastViewerTimestamp = timestamp;
          showInViewer(position.framePosition);
        }
        if (!viewerInteracting && timestamp - lastCommittedTimestamp >= UI_COMMIT_INTERVAL_MS) {
          lastCommittedTimestamp = timestamp;
          commitPosition();
        }
      }
      lastTimestamp = timestamp;
      handle = clock.request(advance);
    };
    handle = clock.request(advance);
    return () => clock.cancel(handle);
  }

  /** How smooth it will play goes to the log, once. */
  function settleCache(cache: PlaybackState["cache"]): void {
    const message = playbackCacheLabel(cache);
    store.update((state) => {
      const { logs } = state.messages;
      const settled = patchSlice(state, "playback", { cache });
      return logs.some((line) => line.message === message) ? settled : patchSlice(settled, "messages", { logs: [{ message, at: Date.now() }, ...logs].slice(0, WORKSPACE_LOG_LIMIT) });
    });
  }

  function prepareFrames(cacheKey: string): () => void {
    const state = store.getState();
    let cancelled = false;
    const fields = playbackFieldsForResultMode(select.resultFieldsForUi(state), state.viewer.resultMode, state.viewer.stressComponent);
    const packedFields = packResultFieldsForPlayback(fields);
    const deviceMemoryGb = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    patchPlayback({ cache: { status: "preparing", cacheKey } });
    void services.preparePlaybackFrames({
      ...(packedFields ? { packedFields } : { fields }),
      frameIndexes: select.frameIndexes(state),
      playbackFps: CACHE_PREPARATION_FPS,
      budgetBytes: playbackMemoryBudgetBytes(deviceMemoryGb),
      cacheKey
    }).then((cache) => {
      if (cancelled || cache.cacheKey !== cacheKey) return;
      settleCache(cache.mode === "fallback" || !cache.frames.length
        ? { status: "fallback", cacheKey, message: "Using live playback for this result size" }
        : { status: "ready", cacheKey, cache });
    }).catch(() => {
      if (!cancelled) settleCache({ status: "error", cacheKey, message: "Using live playback for this browser" });
    });
    return () => {
      cancelled = true;
    };
  }

  return {
    /** Prepared frames for the viewer, which draws them without a React render. */
    frames: frames as ResultPlaybackFrameController,

    toggle(): void {
      const { playing } = store.getState().playback;
      if (playing) return patchPlayback({ playing: false });
      restartFrom(position.ordinalPosition);
      // Undeformed, most animations would not visibly move.
      store.update((state) => patchSlice(patchSlice(withPlainView(state, null), "viewer", { showDeformed: true }), "playback", { ...position, playing: true }));
    },

    pause(): void {
      patchPlayback({ playing: false });
    },

    setPlaying(playing: boolean): void {
      patchPlayback({ playing: playing && select.positions(store.getState()) !== null });
    },

    showFrame(frameIndex: number): void {
      const ordinalPosition = playbackOrdinalForSolverFramePosition(select.frameIndexes(store.getState()), frameIndex);
      position = { framePosition: frameIndex, ordinalPosition };
      restartFrom(ordinalPosition);
      patchPlayback({ ...position, frameIndex });
    },

    setFps(fps: number): void {
      patchPlayback({ fps });
    },

    setReverseLoop(reverseLoop: boolean): void {
      patchPlayback({ reverseLoop });
    },

    setViewerInteracting(interacting: boolean): void {
      if (viewerInteracting === interacting) return;
      viewerInteracting = interacting;
      if (interacting || !store.getState().playback.playing) return;
      showInViewer(position.framePosition);
      commitPosition();
    },

    start(): () => void {
      const stops = [
        watch(store, select.playbackCacheKey, () => frames.clear()),
        // Keep the shown frame valid when the results, and so the frame list, change.
        watch(store, select.frameIndexes, (frameIndexes) => {
          if (!frameIndexes.length) return;
          const { frameIndex } = store.getState().playback;
          const shown = frameIndexes.includes(frameIndex) ? frameIndex : frameIndexes[0] ?? 0;
          position = { framePosition: shown, ordinalPosition: playbackOrdinalForSolverFramePosition(frameIndexes, shown) };
          restartFrom(position.ordinalPosition);
          patchPlayback({ ...position, frameIndex: shown, ...(frameIndexes.length < 2 ? { playing: false } : {}) });
        }, shallowEqual),
        watch(store, (state) => state.playback.reverseLoop, () => restartFrom(position.ordinalPosition)),
        // A paused position set elsewhere (a finished run, a restored project) is where playback starts.
        watch(store, (state) => (state.playback.playing ? null : state.playback.frameIndex), (frameIndex) => {
          if (frameIndex === null || Math.round(position.framePosition) === frameIndex) return;
          position = { framePosition: frameIndex, ordinalPosition: playbackOrdinalForSolverFramePosition(select.frameIndexes(store.getState()), frameIndex) };
        }),
        watch(
          store,
          (state) => (select.positions(state) ? select.playbackCacheKey(state) : null),
          (cacheKey) => {
            if (cacheKey !== null) return prepareFrames(cacheKey);
            patchPlayback({ cache: { status: "idle" } });
          }
        ),
        watch(
          store,
          (state) => (state.playback.playing && select.positions(state) ? state.playback.fps : null),
          (fps) => (fps === null ? undefined : runLoop(fps))
        ),
        // While paused, the viewer shows the frame the timeline shows.
        watch(
          store,
          (state) => (state.playback.playing ? null : { cache: state.playback.cache, framePosition: select.visualFramePosition(state) }),
          (paused) => {
            if (paused) showInViewer(paused.framePosition);
          },
          shallowEqual
        )
      ];
      return () => stops.reverse().forEach((stop) => stop());
    }
  };
}

function createFrameChannel(): ResultPlaybackFrameController & { setPackedFrame: (cache: PackedPreparedPlaybackCache, framePosition: number) => void; clear: () => void } {
  let snapshot: ResultPlaybackFrameSnapshot | null = null;
  const listeners = new Set<(snapshot: ResultPlaybackFrameSnapshot) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    setPackedFrame(cache, framePosition) {
      const next = { cache, framePosition };
      snapshot = next;
      for (const listener of listeners) listener(next);
    },
    clear() {
      snapshot = null;
    }
  };
}

/** The line of the log that says how smooth playback can be. */
export function playbackCacheLabel(cache: PlaybackState["cache"]): string {
  switch (cache.status) {
    case "idle": return "";
    case "preparing": return "Preparing smooth playback";
    case "fallback":
    case "error":
      return cache.message;
    case "ready":
      if (cache.cache.mode === "full") return `Smooth playback ready · ${cache.cache.frameCount} interpolated frames`;
      if (cache.cache.mode === "reducedFps") return `Smooth playback ready · ${cache.cache.presentationFps} fps cache`;
      return "Playback cached at solver frames";
  }
}
