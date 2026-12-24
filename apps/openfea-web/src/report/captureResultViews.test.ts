import { describe, expect, test, vi } from "vitest";
import type { ResultField } from "@openfea/schema";
import type { SolverSurfaceMesh } from "../projectFile";
import type { ResultMode, StressComponent, ViewMode } from "../workspaceViewTypes";
import { resolveResultColorScale } from "../resultColorScale";
import { createCaptureQueue } from "./captureQueue";
import { captureResultViews, peakResultField } from "./captureResultViews";

const staticFields = [
  { id: "stress", runId: "run", type: "stress", location: "node", values: [1], min: 1, max: 1, units: "MPa" },
  { id: "displacement", runId: "run", type: "displacement", location: "node", values: [1], min: 1, max: 1, units: "mm" }
] satisfies ResultField[];

const dynamicFields = [
  { id: "stress-surface-0", runId: "run", type: "stress", location: "node", surfaceMeshRef: "surface", values: [0, 1], min: 0, max: 90, units: "MPa", frameIndex: 0, timeSeconds: 0 },
  { id: "stress-surface-1", runId: "run", type: "stress", location: "node", surfaceMeshRef: "surface", values: [0, 90], min: 0, max: 90, units: "MPa", frameIndex: 1, timeSeconds: 0.05 },
  { id: "stress-face-0", runId: "run", type: "stress", location: "face", values: [999], min: 0, max: 999, units: "MPa", frameIndex: 0, timeSeconds: 0 },
  { id: "displacement-surface-0", runId: "run", type: "displacement", location: "node", surfaceMeshRef: "surface", values: [0, 3], min: 0, max: 7, units: "mm", frameIndex: 0, timeSeconds: 0 },
  { id: "displacement-surface-1", runId: "run", type: "displacement", location: "node", surfaceMeshRef: "surface", values: [0, 5], min: 0, max: 7, units: "mm", frameIndex: 1, timeSeconds: 0.05 },
  { id: "displacement-surface-2", runId: "run", type: "displacement", location: "node", surfaceMeshRef: "surface", values: [0, 7], min: 0, max: 7, units: "mm", frameIndex: 2, timeSeconds: 0.1 }
] satisfies ResultField[];

const thermalFields = [
  { id: "temperature", runId: "run", type: "temperature", location: "node", values: [20, 85], min: 20, max: 85, units: "°C" },
  { id: "heat-flux", runId: "run", type: "heat_flux", location: "face", values: [0, 12], min: 0, max: 12, units: "W/m²" }
] satisfies ResultField[];

const surfaceMesh = { id: "surface", nodes: [[0, 0, 0], [0, 100, 0]], triangles: [], coordinateSpace: "solver" } as unknown as SolverSurfaceMesh;

function pendingFrame() {
  let arrive!: () => void;
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => { arrive = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { arrived, release, wait: () => { arrive(); return pending; } };
}

describe("captureResultViews", () => {
  test.each([true, false])("uses von Mises for reports even when a larger principal measure is selected (getter: %s)", async (hasGetter) => {
    let component: StressComponent = "principal_max";
    let mode: ResultMode = "stress";
    let frameIndex = 0;
    const captures = await captureResultViews({
      getViewMode: () => "results", getResultMode: () => mode, setResultMode: (next) => { mode = next; },
      ...(hasGetter ? { getStressComponent: () => component } : {}), setStressComponent: (next) => { component = next; },
      getResultFrameIndex: () => frameIndex, setResultFrameIndex: (next) => { frameIndex = next; }, getPlaybackPlaying: () => false, setPlaybackPlaying: () => {},
      resultFields: [...dynamicFields, { ...dynamicFields[0]!, id: "principal-peak", component: "principal_max", values: [999, 1000] }],
      surfaceMesh, capture: () => `data:image/png;base64,${component}`, isCurrent: () => true, waitForAnimationFrame: async () => {}
    });
    expect(captures.stress?.fieldId).toBe("stress-surface-1");
    expect(captures.stress?.png).toBe("data:image/png;base64,von_mises");
    expect(component).toBe(hasGetter ? "principal_max" : "von_mises");
  });
  test("serializes automatic and manual capture tasks and continues after failures", async () => {
    const queue = createCaptureQueue();
    const events: string[] = [];
    let releaseFirst: (() => void) | null = null;
    const first = queue.enqueue(async () => {
      events.push("automatic-start");
      await new Promise<void>((resolve) => { releaseFirst = resolve; });
      events.push("automatic-end");
    });
    const second = queue.enqueue(async () => {
      events.push("manual-start");
      throw new Error("capture failed");
    });
    const third = queue.enqueue(() => events.push("next-start"));

    await Promise.resolve();
    expect(events).toEqual(["automatic-start"]);
    releaseFirst!();
    await first;
    await expect(second).rejects.toThrow("capture failed");
    await third;
    expect(events).toEqual(["automatic-start", "automatic-end", "manual-start", "next-start"]);
  });

  test("captures each result at its rendered peak frame, then restores viewer state", async () => {
    let mode: ResultMode = "safety_factor";
    let frameIndex = 0;
    let playing = true;
    const setResultMode = vi.fn((next: ResultMode) => { mode = next; });
    const setResultFrameIndex = vi.fn((next: number) => { frameIndex = next; });
    const setPlaybackPlaying = vi.fn((next: boolean) => { playing = next; });
    const capture = vi.fn(async () => `data:image/png;base64,${mode}-${frameIndex}`);
    const waitForAnimationFrame = vi.fn(async () => undefined);

    const result = await captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode,
      setResultMode,
      getResultFrameIndex: () => frameIndex,
      setResultFrameIndex,
      getPlaybackPlaying: () => playing,
      setPlaybackPlaying,
      resultFields: dynamicFields,
      surfaceMesh,
      capture,
      isCurrent: () => true,
      waitForAnimationFrame
    });

    expect(result).toEqual({
      stress: {
        png: "data:image/png;base64,stress-1",
        fieldId: "stress-surface-1",
        selection: "peak",
        frameIndex: 1,
        timeSeconds: 0.05
      },
      displacement: {
        png: "data:image/png;base64,displacement-2",
        fieldId: "displacement-surface-2",
        selection: "peak",
        frameIndex: 2,
        timeSeconds: 0.1
      }
    });
    expect(setResultMode.mock.calls.map(([next]) => next)).toEqual(["stress", "displacement", "safety_factor"]);
    expect(setResultFrameIndex.mock.calls.map(([next]) => next)).toEqual([1, 2, 0]);
    expect(setPlaybackPlaying.mock.calls.map(([next]) => next)).toEqual([false, true]);
    expect(waitForAnimationFrame).toHaveBeenCalledTimes(4);
  });

  test("skips absent fields and reports a stale result capture", async () => {
    let current = true;
    let mode: "stress" | "displacement" = "stress";
    let frameIndex = 4;
    await expect(captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode,
      setResultMode: (next) => { mode = next as typeof mode; },
      getResultFrameIndex: () => frameIndex,
      setResultFrameIndex: (next) => { frameIndex = next; },
      getPlaybackPlaying: () => false,
      setPlaybackPlaying: () => undefined,
      resultFields: staticFields.slice(0, 1),
      capture: () => "data:image/png;base64,stress",
      isCurrent: () => current,
      waitForAnimationFrame: async () => { current = false; }
    })).rejects.toThrow("Results changed while the report figures were being captured");
    expect(mode).toBe("stress");
    expect(frameIndex).toBe(4);
  });

  test("captures the boundary-condition view in model view and restores results view", async () => {
    let mode: ResultMode = "stress";
    const viewModes: ("model" | null)[] = [];
    const result = await captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode,
      setResultMode: (next) => { mode = next; },
      getResultFrameIndex: () => 0,
      setResultFrameIndex: () => undefined,
      getPlaybackPlaying: () => false,
      setPlaybackPlaying: () => undefined,
      resultFields: staticFields,
      capture: () => `data:image/png;base64,${viewModes.at(-1) === "model" ? "boundary" : mode}`,
      isCurrent: () => true,
      waitForAnimationFrame: async () => undefined,
      setCaptureViewMode: (next) => { viewModes.push(next); },
      captureBoundaryView: true
    });

    expect(result.boundary).toEqual({ png: "data:image/png;base64,boundary" });
    expect(viewModes).toEqual(["model", null]);
  });

  test("waits for a viewer that applies settings some frames after they are requested", async () => {
    const shown = { mode: "safety_factor" as ResultMode, frameIndex: 0, playing: true };
    const requests: Array<{ dueFrame: number; apply: () => void }> = [];
    let frame = 0;
    const later = (apply: () => void) => { requests.push({ dueFrame: frame + 5, apply }); };
    const renderFrame = async () => {
      frame += 1;
      while (requests.length && requests[0]!.dueFrame <= frame) requests.shift()!.apply();
    };
    const result = await captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => shown.mode, setResultMode: (next) => later(() => { shown.mode = next; }),
      getResultFrameIndex: () => shown.frameIndex, setResultFrameIndex: (next) => later(() => { shown.frameIndex = next; }),
      getPlaybackPlaying: () => shown.playing, setPlaybackPlaying: (next) => later(() => { shown.playing = next; }),
      resultFields: dynamicFields, surfaceMesh, isCurrent: () => true, waitForAnimationFrame: renderFrame,
      capture: () => `${shown.mode}-${shown.frameIndex}`
    });

    expect(result.stress?.png).toBe("stress-1");
    expect(result.displacement?.png).toBe("displacement-2");
    for (let count = 0; count < 5; count += 1) await renderFrame();
    expect(shown).toEqual({ mode: "safety_factor", frameIndex: 0, playing: true });
  });

  test("gives the view back when a new setting never reaches the viewer", async () => {
    const requested: ResultMode[] = [];
    await expect(captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => "safety_factor", setResultMode: (next) => { requested.push(next); },
      getResultFrameIndex: () => 0, setResultFrameIndex: () => undefined,
      getPlaybackPlaying: () => false, setPlaybackPlaying: () => undefined,
      resultFields: staticFields, isCurrent: () => true, waitForAnimationFrame: async () => undefined,
      capture: () => "unused"
    })).rejects.toThrow("The 3D view did not switch to the report figure");
    expect(requested).toEqual(["stress", "safety_factor"]);
  });

  test("records how each figure was drawn: its own color scale and applied exaggeration", async () => {
    let mode: ResultMode = "stress";
    const fields = dynamicFields.map((field) => field.type === "displacement" ? { ...field, vectors: field.values.map((value): [number, number, number] => [value, 0, 0]) } : field);
    const scaleFor = (type: ResultMode) => resolveResultColorScale({ type, automaticRange: { min: 0, max: type === "stress" ? 90 : 7 } });
    const capture = (showDeformed: boolean) => captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode, setResultMode: (next) => { mode = next; },
      getResultFrameIndex: () => 0, setResultFrameIndex: () => undefined,
      getPlaybackPlaying: () => false, setPlaybackPlaying: () => undefined,
      getFigureSettings: () => ({ showDeformed, emphasis: 2, colorScale: scaleFor(mode) }),
      resultFields: fields.filter((field) => field.frameIndex === 0), surfaceMesh, isCurrent: () => true,
      waitForAnimationFrame: async () => undefined, capture: () => mode
    });

    const deformed = await capture(true);
    expect(deformed.stress?.view?.colorScale).toEqual(scaleFor("stress"));
    expect(deformed.displacement?.view?.colorScale).toEqual(scaleFor("displacement"));
    expect(deformed.displacement?.view?.deformation).toMatchObject({ kind: "displacement" });
    expect((await capture(false)).displacement?.view?.deformation).toBeNull();
  });

  test.each([[undefined, 1], [3, 3], [9, 1]])("captures the shape that decides (%s), else the lowest, at full amplitude and returns to the one on screen", async (decidingMode, pictured) => {
    const modeShape = (modeIndex: number): ResultField => ({
      id: `mode-${modeIndex}`, runId: "run-modal", type: "mode_shape", location: "node", surfaceMeshRef: "surface",
      values: [1, 1], vectors: [[1, 0, 0], [0, 1, 0]], min: 0, max: 1, units: "normalized",
      modeIndex, frequencyHz: 100 * modeIndex, eigenvalue: 394_784, scaledResidual: 1e-8
    });
    let mode: ResultMode = "mode_shape";
    let frameIndex = 6;
    let playing = true;
    let openMode = 2;
    const result = await captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode, setResultMode: (next) => { mode = next; },
      getResultFrameIndex: () => frameIndex, setResultFrameIndex: (next) => { frameIndex = next; },
      getPlaybackPlaying: () => playing, setPlaybackPlaying: (next) => { playing = next; },
      getFigureSettings: () => ({ showDeformed: true, emphasis: 1.8, colorScale: resolveResultColorScale({ type: mode, automaticRange: { min: 0, max: 1 } }) }),
      resultFields: [modeShape(2), modeShape(3), modeShape(1)], surfaceMesh, decidingMode, openMode: { get: () => openMode, set: (next) => { openMode = next; } },
      capture: () => `${mode}-${openMode}-${frameIndex}-${playing}`, isCurrent: () => true, waitForAnimationFrame: async () => undefined
    });

    expect(result.displacement).toMatchObject({ png: `mode_shape-${pictured}-0-false`, fieldId: `mode-${pictured}`, selection: "static", view: { deformation: { kind: "mode_shape", factor: 1.8 } } });
    expect({ mode, openMode, frameIndex, playing }).toEqual({ mode: "mode_shape", openMode: 2, frameIndex: 6, playing: true });
  });

  test.each(["mode", "frame", "component", "playback"] as const)("rejects a peak figure when the user changes its %s before capture", async (changed) => {
    let mode: ResultMode = "displacement";
    let frameIndex = 0;
    let component: StressComponent = "principal_max";
    let playing = true;
    const frame = pendingFrame();
    const capture = vi.fn(() => "data:image/png;base64,wrong-view");
    const fields = structuredClone(dynamicFields);
    const pending = captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode, setResultMode: (next) => { mode = next; },
      getStressComponent: () => component, setStressComponent: (next) => { component = next; },
      getResultFrameIndex: () => frameIndex, setResultFrameIndex: (next) => { frameIndex = next; },
      getPlaybackPlaying: () => playing, setPlaybackPlaying: (next) => { playing = next; },
      resultFields: fields, surfaceMesh, capture, isCurrent: () => true,
      waitForAnimationFrame: vi.fn().mockResolvedValueOnce(undefined).mockImplementationOnce(frame.wait)
    });
    await frame.arrived;
    expect({ mode, frameIndex, component, playing }).toEqual({ mode: "stress", frameIndex: 1, component: "von_mises", playing: false });
    if (changed === "mode") mode = "velocity";
    if (changed === "frame") frameIndex = 12;
    if (changed === "component") component = "principal_min";
    if (changed === "playback") playing = true;
    const rejection = expect(pending).rejects.toThrow("Results changed while the report figures were being captured");
    frame.release();
    await rejection;
    expect(capture).not.toHaveBeenCalled();
    expect({ mode, frameIndex, component, playing }).toEqual({
      mode: changed === "mode" ? "velocity" : "displacement",
      frameIndex: changed === "frame" ? 12 : 0,
      component: changed === "component" ? "principal_min" : "principal_max",
      playing: true
    });
    expect(fields).toEqual(dynamicFields);
  });

  test("rejects a view change while the screenshot promise is pending", async () => {
    let mode: ResultMode = "displacement";
    let frameIndex = 0;
    const screenshot = pendingFrame();
    const pending = captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode, setResultMode: (next) => { mode = next; },
      getResultFrameIndex: () => frameIndex, setResultFrameIndex: (next) => { frameIndex = next; },
      getPlaybackPlaying: () => false, setPlaybackPlaying: () => undefined,
      resultFields: dynamicFields, surfaceMesh, isCurrent: () => true,
      waitForAnimationFrame: async () => undefined,
      capture: async () => { await screenshot.wait(); return "data:image/png;base64,stale"; }
    });
    await screenshot.arrived;
    frameIndex = 12;
    const rejection = expect(pending).rejects.toThrow("Results changed while the report figures were being captured");
    screenshot.release();
    await rejection;
    expect({ mode, frameIndex }).toEqual({ mode: "displacement", frameIndex: 12 });
  });

  test.each(["frame", "screenshot"] as const)("rejects playback started from paused while a peak %s is pending", async (pendingStage) => {
    let mode: ResultMode = "displacement";
    let frameIndex = 0;
    let playing = false;
    const barrier = pendingFrame();
    const capture = vi.fn(async () => {
      if (pendingStage === "screenshot") await barrier.wait();
      return "data:image/png;base64,animating-view";
    });
    const setPlaybackPlaying = vi.fn((next: boolean) => { playing = next; });
    const pending = captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode, setResultMode: (next) => { mode = next; },
      getResultFrameIndex: () => frameIndex, setResultFrameIndex: (next) => { frameIndex = next; },
      getPlaybackPlaying: () => playing, setPlaybackPlaying,
      resultFields: dynamicFields, surfaceMesh, isCurrent: () => true, capture,
      waitForAnimationFrame: pendingStage === "frame" ? barrier.wait : async () => undefined
    });
    await barrier.arrived;
    expect({ mode, frameIndex, playing }).toEqual({ mode: "stress", frameIndex: 1, playing: false });
    // The renderer can animate fractional positions without changing this
    // discrete frame index; a matching frame alone cannot prove the PNG's phase.
    playing = true;
    const rejection = expect(pending).rejects.toThrow("Results changed while the report figures were being captured");
    barrier.release();
    await rejection;
    expect({ mode, frameIndex, playing }).toEqual({ mode: "displacement", frameIndex: 0, playing: true });
    expect(setPlaybackPlaying).not.toHaveBeenCalled();
    if (pendingStage === "frame") expect(capture).not.toHaveBeenCalled();
    else expect(capture).toHaveBeenCalledOnce();
  });

  test("does not restore old selections into a replacement run even when their values match", async () => {
    let current = true;
    let mode: ResultMode = "displacement";
    let frameIndex = 0;
    let component: StressComponent = "principal_max";
    let playing = true;
    const frame = pendingFrame();
    const setResultMode = vi.fn((next: ResultMode) => { mode = next; });
    const setResultFrameIndex = vi.fn((next: number) => { frameIndex = next; });
    const setStressComponent = vi.fn((next: StressComponent) => { component = next; });
    const setPlaybackPlaying = vi.fn((next: boolean) => { playing = next; });
    const capture = vi.fn(() => "unused");
    const pending = captureResultViews({
      getViewMode: () => "results", getResultMode: () => mode, setResultMode,
      getStressComponent: () => component, setStressComponent,
      getResultFrameIndex: () => frameIndex, setResultFrameIndex,
      getPlaybackPlaying: () => playing, setPlaybackPlaying,
      resultFields: dynamicFields, surfaceMesh, capture,
      isCurrent: () => current, waitForAnimationFrame: frame.wait
    });
    await frame.arrived;
    current = false;
    // These same values now belong to the newly loaded run, not this capture.
    const replacement = { mode, frameIndex, component, playing };
    for (const setter of [setResultMode, setResultFrameIndex, setStressComponent, setPlaybackPlaying]) setter.mockClear();
    const rejection = expect(pending).rejects.toThrow("Results changed while the report figures were being captured");
    frame.release();
    await rejection;
    expect({ mode, frameIndex, component, playing }).toEqual(replacement);
    for (const setter of [setResultMode, setResultFrameIndex, setStressComponent, setPlaybackPlaying]) expect(setter).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });

  test.each(["navigation", "new run", "capture failure"] as const)("clears the boundary override after %s without changing the user's view or selections", async (change) => {
    let viewMode: ViewMode = "results";
    let captureViewMode: "model" | null = null;
    let current = true;
    let mode: ResultMode = "mode_shape";
    let frameIndex = 0;
    const frame = pendingFrame();
    const setResultMode = vi.fn((next: ResultMode) => { mode = next; });
    const setResultFrameIndex = vi.fn((next: number) => { frameIndex = next; });
    const capture = vi.fn(() => { throw new Error("capture unavailable"); });
    const pending = captureResultViews({
      getViewMode: () => viewMode, getResultMode: () => mode, setResultMode,
      getResultFrameIndex: () => frameIndex, setResultFrameIndex,
      getPlaybackPlaying: () => false, setPlaybackPlaying: () => undefined,
      resultFields: [], capture, isCurrent: () => current,
      waitForAnimationFrame: vi.fn().mockImplementationOnce(frame.wait).mockResolvedValue(undefined),
      setCaptureViewMode: (next) => { captureViewMode = next; }, captureBoundaryView: true
    });
    await frame.arrived;
    expect(captureViewMode).toBe("model");
    if (change === "navigation") viewMode = "mesh";
    if (change === "new run") current = false;
    mode = "velocity";
    frameIndex = 12;
    const rejection = expect(pending).rejects.toThrow(change === "capture failure" ? "capture unavailable" : "Results changed while the report figures were being captured");
    frame.release();
    await rejection;
    expect(captureViewMode).toBeNull();
    expect(viewMode).toBe(change === "navigation" ? "mesh" : "results");
    expect({ mode, frameIndex }).toEqual({ mode: "velocity", frameIndex: 12 });
    expect(setResultMode).not.toHaveBeenCalled();
    expect(setResultFrameIndex).not.toHaveBeenCalled();
    if (change !== "capture failure") expect(capture).not.toHaveBeenCalled();
  });

  test("restores capture-owned selections after a screenshot failure", async () => {
    let mode: ResultMode = "displacement";
    let frameIndex = 0;
    let component: StressComponent = "principal_max";
    let playing = true;
    await expect(captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode, setResultMode: (next) => { mode = next; },
      getStressComponent: () => component, setStressComponent: (next) => { component = next; },
      getResultFrameIndex: () => frameIndex, setResultFrameIndex: (next) => { frameIndex = next; },
      getPlaybackPlaying: () => playing, setPlaybackPlaying: (next) => { playing = next; },
      resultFields: dynamicFields, surfaceMesh, isCurrent: () => true,
      waitForAnimationFrame: async () => undefined,
      capture: () => { throw new Error("capture unavailable"); }
    })).rejects.toThrow("capture unavailable");
    expect({ mode, frameIndex, component, playing }).toEqual({ mode: "displacement", frameIndex: 0, component: "principal_max", playing: true });
  });

  test("clears the boundary override when the capture finds stale results", async () => {
    const viewModes: ("model" | null)[] = [];
    let framesWaited = 0;
    await expect(captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => "stress",
      setResultMode: () => undefined,
      getResultFrameIndex: () => 0,
      setResultFrameIndex: () => undefined,
      getPlaybackPlaying: () => false,
      setPlaybackPlaying: () => undefined,
      resultFields: [],
      capture: () => "data:image/png;base64,unused",
      // Stale only after the boundary capture's frame waits begin.
      isCurrent: () => framesWaited < 1,
      waitForAnimationFrame: async () => { framesWaited += 1; },
      setCaptureViewMode: (next) => { viewModes.push(next); },
      captureBoundaryView: true
    })).rejects.toThrow("Results changed while the report figures were being captured");
    expect(viewModes).toEqual(["model", null]);
  });

  test("returns static capture metadata when the result has no transient frames", async () => {
    let mode: ResultMode = "stress";
    const result = await captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode,
      setResultMode: (next) => { mode = next; },
      getResultFrameIndex: () => 0,
      setResultFrameIndex: () => undefined,
      getPlaybackPlaying: () => false,
      setPlaybackPlaying: () => undefined,
      resultFields: staticFields,
      capture: () => `data:image/png;base64,${mode}`,
      isCurrent: () => true,
      waitForAnimationFrame: async () => undefined
    });

    expect(result.stress).toMatchObject({ fieldId: "stress", selection: "static" });
    expect(result.displacement).toMatchObject({ fieldId: "displacement", selection: "static" });
  });

  test("captures thermal temperature and heat-flux figures into the report figure slots", async () => {
    let mode: ResultMode = "temperature";
    const result = await captureResultViews({
      getViewMode: () => "results",
      getResultMode: () => mode,
      setResultMode: (next) => { mode = next; },
      getResultFrameIndex: () => 0,
      setResultFrameIndex: () => undefined,
      getPlaybackPlaying: () => false,
      setPlaybackPlaying: () => undefined,
      resultFields: thermalFields,
      capture: () => `data:image/png;base64,${mode}`,
      isCurrent: () => true,
      waitForAnimationFrame: async () => undefined
    });

    expect(result.stress).toMatchObject({ fieldId: "temperature", png: "data:image/png;base64,temperature" });
    expect(result.displacement).toMatchObject({ fieldId: "heat-flux", png: "data:image/png;base64,heat_flux" });
  });
});

describe("peakResultField", () => {
  test("uses the field actually rendered on the solver surface and its active values", () => {
    expect(peakResultField(dynamicFields, "stress", "surface")?.id).toBe("stress-surface-1");
    expect(peakResultField(dynamicFields, "displacement", "surface")?.id).toBe("displacement-surface-2");
  });
});
