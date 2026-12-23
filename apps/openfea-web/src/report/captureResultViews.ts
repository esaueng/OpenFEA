import type { ResultField } from "@openfea/schema";
import type { SolverSurfaceMesh } from "../projectFile";
import type { ResolvedResultColorScale } from "../resultColorScale";
import { resolvedDeformation, type DeformationScaleMode, type ResolvedDeformation } from "../resultDeformation";
import type { ResultData } from "../state/resultSession";
import type { ResultMode, StressComponent, ViewMode } from "../workspaceViewTypes";

export interface ResultViewCaptures {
  /** Only in projects saved while report images were stored with the run. */
  revision?: number;
  stress?: CapturedResultView;
  displacement?: CapturedResultView;
  boundary?: CapturedBoundaryView;
}

export interface CapturedResultView {
  png: string;
  fieldId: string;
  selection: "peak" | "static";
  frameIndex?: number;
  timeSeconds?: number;
  /** How the image was drawn, so its caption and legend describe this image. */
  view?: CapturedFigureView;
}

export interface CapturedFigureView {
  showDeformed: boolean;
  /** The exaggeration applied; null when undeformed or when it could not be resolved. */
  deformation: ResolvedDeformation | null;
  /** The scale the colors were taken from, in the units on screen. */
  colorScale: ResolvedResultColorScale;
  /** The name of the limit the scale ends at. */
  limitName?: string;
}

export interface CapturedBoundaryView {
  png: string;
  /** Only in projects saved while report images were stored with the run. */
  revision?: number;
}

/** What the viewer is drawing with right now. */
export interface FigureSettings {
  showDeformed: boolean;
  /** A multiplier on the automatic exaggeration, and the amplitude of a mode shape. */
  emphasis: number;
  deformationScaleMode?: DeformationScaleMode;
  colorScale: ResolvedResultColorScale;
  limitName?: string;
}

export interface CaptureQueue {
  enqueue: <T>(task: () => T | Promise<T>) => Promise<T>;
}

export function createCaptureQueue(): CaptureQueue {
  let tail: Promise<void> = Promise.resolve();
  return {
    enqueue: <T>(task: () => T | Promise<T>) => {
      const result = tail.then(task, task);
      tail = result.then(() => undefined, () => undefined);
      return result;
    }
  };
}

export interface CaptureResultViewsOptions {
  getViewMode: () => ViewMode;
  getResultMode: () => ResultMode;
  setResultMode: (mode: ResultMode) => void;
  getStressComponent?: () => StressComponent;
  setStressComponent?: (component: StressComponent) => void;
  getResultFrameIndex: () => number;
  setResultFrameIndex: (frameIndex: number) => void;
  getPlaybackPlaying: () => boolean;
  setPlaybackPlaying: (playing: boolean) => void;
  getFigureSettings?: () => FigureSettings;
  /** The load case of the figures, which need not be the one on screen. `resultFields` are its fields. */
  loadCase?: { wanted: ResultData; get: () => ResultData | null; set: (data: ResultData | null) => void };
  resultFields: ResultField[];
  surfaceMesh?: SolverSurfaceMesh;
  /** The mode shape that is open. The figure shows the lowest one, which the answer is about, at full amplitude. */
  openMode?: { get: () => number; set: (modeIndex: number) => void };
  capture: (() => string | Promise<string>) | null;
  isCurrent: () => boolean;
  waitForAnimationFrame?: () => Promise<void>;
  /** Temporary report-only override; clearing it reveals the user's current view. */
  setCaptureViewMode?: (mode: "model" | null) => void;
  getCaptureViewMode?: () => ViewMode | null;
  /** Capture a model-view snapshot of the support/load markers for the report's boundary-conditions figure. */
  captureBoundaryView?: boolean;
  /**
   * Resolves once the model view has real geometry to photograph. Uploaded
   * STEP previews remount and re-tessellate when leaving the results view, so
   * a fixed frame wait would capture an empty scene.
   */
  waitForBoundaryViewReady?: () => Promise<void>;
}

const REPORT_RESULT_CAPTURES = [
  { mode: "stress", slot: "stress" },
  { mode: "displacement", slot: "displacement" },
  // The report data contract has two primary figure slots. Thermal reports
  // intentionally reuse them for temperature and heat flux respectively.
  { mode: "temperature", slot: "stress" },
  { mode: "heat_flux", slot: "displacement" },
  { mode: "mode_shape", slot: "displacement" }
] as const satisfies ReadonlyArray<{ mode: ResultMode; slot: "stress" | "displacement" }>;

type CaptureMode = typeof REPORT_RESULT_CAPTURES[number]["mode"];

/** Phase zero of the modal animation, where the shape stands at full amplitude. */
const MODE_SHAPE_FULL_AMPLITUDE_FRAME = 0;

/** Longest wait for the viewer to take a requested setting, in rendered frames. */
const MAX_FRAMES_TO_APPLY = 300;

/**
 * One viewer setting a capture borrows. A change is applied on the viewer's next
 * render, so until it is seen once the old value means "not applied yet" and not
 * "the user changed it back".
 */
class BorrowedSetting<T> {
  private readonly original: T;
  private before: T;
  private wanted: { value: T } | null = null;
  private applied = false;

  constructor(private readonly read: () => T, private readonly write: (value: T) => void) {
    this.original = read();
    this.before = this.original;
  }

  borrow(value: T): void {
    this.before = this.read();
    this.wanted = { value };
    this.applied = false;
    if (this.before !== value) this.write(value);
  }

  state(): "free" | "pending" | "held" | "taken" {
    if (!this.wanted) return "free";
    const current = this.read();
    if (current === this.wanted.value) {
      this.applied = true;
      return "held";
    }
    return !this.applied && current === this.before ? "pending" : "taken";
  }

  /** Gives the setting back unless someone else has changed it since. */
  restore(): void {
    if (this.state() === "free" || this.state() === "taken") return;
    if (this.wanted!.value !== this.original || this.state() === "pending") this.write(this.original);
  }
}

/**
 * Photographs the figures a report needs, on request, and leaves the viewer as it
 * was: the load case, the result shown, the stress measure, the frame and playback all return.
 */
export async function captureResultViews(options: CaptureResultViewsOptions): Promise<ResultViewCaptures> {
  if (options.getViewMode() !== "results") {
    throw new Error("Open the Results view before generating a report.");
  }

  const availableCaptures = REPORT_RESULT_CAPTURES.filter(({ mode }) => options.resultFields.some((field) => field.type === mode));
  const captureBoundary = Boolean(options.captureBoundaryView && options.setCaptureViewMode);
  if ((availableCaptures.length || captureBoundary) && !options.capture) {
    throw new Error("The 3D result view is still loading. Wait for it to appear, then generate the report again.");
  }

  const waitForFrame = options.waitForAnimationFrame ?? nextAnimationFrame;
  const captures: ResultViewCaptures = {};
  const playback = new BorrowedSetting(options.getPlaybackPlaying, options.setPlaybackPlaying);
  const frameIndex = new BorrowedSetting(options.getResultFrameIndex, options.setResultFrameIndex);
  const resultMode = new BorrowedSetting(options.getResultMode, options.setResultMode);
  const { getStressComponent, setStressComponent } = options;
  const stressComponent = getStressComponent && setStressComponent ? new BorrowedSetting(getStressComponent, setStressComponent) : null;
  const openMode = options.openMode && new BorrowedSetting(options.openMode.get, options.openMode.set);
  const loadCase = options.loadCase && new BorrowedSetting(options.loadCase.get, options.loadCase.set);
  const settings: Array<Pick<BorrowedSetting<unknown>, "state" | "restore">> = [frameIndex, resultMode, ...(stressComponent ? [stressComponent] : []), ...(openMode ? [openMode] : []), playback];
  const borrowed = [...settings, ...(loadCase ? [loadCase] : [])];

  const assertOwned = () => {
    assertCurrent(options);
    if (borrowed.some((setting) => setting.state() === "taken")) throw staleResultsError();
  };
  const settle = async () => {
    assertOwned();
    for (let frame = 0; borrowed.some((setting) => setting.state() === "pending"); frame += 1) {
      if (frame === MAX_FRAMES_TO_APPLY) throw new Error("The 3D view did not switch to the report figure. Wait for it to respond, then generate the report again.");
      await waitForFrame();
      assertOwned();
    }
  };
  // One frame commits the viewer's scene, the next has it drawn.
  const photograph = async () => {
    await settle();
    await waitForFrame();
    assertOwned();
    await waitForFrame();
    assertOwned();
    const png = await options.capture!();
    assertOwned();
    return png;
  };

  try {
    assertCurrent(options);
    if (availableCaptures.length) playback.borrow(false);
    loadCase?.borrow(options.loadCase!.wanted);
    for (const { mode, slot } of availableCaptures) {
      assertCurrent(options);
      const shown = mode === "mode_shape"
        ? lowestMode(options.resultFields)
        : peakResultField(options.resultFields, mode, options.surfaceMesh?.id);
      if (!shown) continue;
      resultMode.borrow(mode);
      if (mode === "stress") {
        if (stressComponent) stressComponent.borrow("von_mises");
        else setStressComponent?.("von_mises");
      }
      if (mode === "mode_shape") {
        if (shown.modeIndex !== undefined) openMode?.borrow(shown.modeIndex);
        frameIndex.borrow(MODE_SHAPE_FULL_AMPLITUDE_FRAME);
      } else if (shown.frameIndex !== undefined) frameIndex.borrow(shown.frameIndex);
      const png = await photograph();
      const view = figureView(options, mode);
      captures[slot] = {
        png,
        fieldId: shown.id,
        selection: shown.frameIndex === undefined ? "static" : "peak",
        ...(shown.frameIndex === undefined ? {} : { frameIndex: shown.frameIndex }),
        ...(shown.timeSeconds === undefined ? {} : { timeSeconds: shown.timeSeconds }),
        ...(view ? { view } : {})
      };
    }
    if (captureBoundary) captures.boundary = await captureBoundaryView(options, waitForFrame, assertOwned);
    return captures;
  } finally {
    // It belongs to the run, not to the view: another study or step can be open by now.
    loadCase?.restore();
    // A capture may span user input or a new run, whose settings are not ours to change.
    if (options.isCurrent() && options.getViewMode() === "results") {
      for (const setting of settings) setting.restore();
    }
  }
}

function figureView(options: CaptureResultViewsOptions, mode: CaptureMode): CapturedFigureView | undefined {
  const settings = options.getFigureSettings?.();
  if (!settings) return undefined;
  return {
    showDeformed: settings.showDeformed,
    colorScale: settings.colorScale,
    ...(settings.limitName ? { limitName: settings.limitName } : {}),
    deformation: resolvedDeformation({
      surfaceMesh: options.surfaceMesh,
      resultFields: options.resultFields,
      resultMode: mode,
      deformationScale: settings.emphasis,
      showDeformed: settings.showDeformed,
      mode: settings.deformationScaleMode
    })
  };
}

// The figure of the set-up shows the part without a result, so temporarily
// override the viewer without changing the user's view.
async function captureBoundaryView(options: CaptureResultViewsOptions, waitForFrame: () => Promise<void>, assertOwned: () => void): Promise<CapturedBoundaryView> {
  assertOwned();
  options.setCaptureViewMode!("model");
  try {
    for (let frame = 0; options.getCaptureViewMode && options.getCaptureViewMode() !== "model" && frame < MAX_FRAMES_TO_APPLY; frame += 1) {
      await waitForFrame();
      assertOwned();
    }
    await options.waitForBoundaryViewReady?.();
    assertOwned();
    await waitForFrame();
    assertOwned();
    await waitForFrame();
    assertOwned();
    const png = await options.capture!();
    assertOwned();
    return { png };
  } finally {
    options.setCaptureViewMode!(null);
  }
}

function lowestMode(fields: ResultField[]): ResultField | undefined {
  return fields.filter(({ type }) => type === "mode_shape").sort((a, b) => (a.modeIndex ?? 0) - (b.modeIndex ?? 0))[0];
}

export function peakResultField(fields: ResultField[], mode: "stress" | "displacement" | "temperature" | "heat_flux", surfaceMeshRef?: string): ResultField | undefined {
  const modeFields = fields.filter((field) => field.type === mode && (mode !== "stress" || (field.component ?? "von_mises") === "von_mises"));
  if (!modeFields.length) return undefined;

  const surfaceFields = surfaceMeshRef
    ? modeFields.filter((field) => field.location === "node" && field.surfaceMeshRef === surfaceMeshRef)
    : [];
  const faceFields = modeFields.filter((field) => field.location === "face");
  const sampledFields = modeFields.filter((field) => field.samples?.length);
  const candidates = surfaceFields.length
    ? surfaceFields
    : faceFields.length
      ? faceFields
      : sampledFields.length
        ? sampledFields
        : modeFields;

  return candidates
    .map((field) => ({ field, magnitude: fieldPeakMagnitude(field) }))
    .reduce((peak, candidate) => candidate.magnitude > peak.magnitude ? candidate : peak)
    .field;
}

function fieldPeakMagnitude(field: ResultField): number {
  let peak = Number.NEGATIVE_INFINITY;
  for (const value of field.values) {
    if (Number.isFinite(value)) peak = Math.max(peak, Math.abs(value));
  }
  for (const sample of field.samples ?? []) {
    if (Number.isFinite(sample.value)) peak = Math.max(peak, Math.abs(sample.value));
  }
  if (Number.isFinite(peak)) return peak;
  return Math.max(Math.abs(Number(field.min) || 0), Math.abs(Number(field.max) || 0));
}

function assertCurrent(options: Pick<CaptureResultViewsOptions, "getViewMode" | "isCurrent">): void {
  if (options.getViewMode() !== "results" || !options.isCurrent()) {
    throw staleResultsError();
  }
}

function staleResultsError(): Error {
  return new Error("Results changed while the report figures were being captured. Generate the report again from the current results.");
}

export function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
