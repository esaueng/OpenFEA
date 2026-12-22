import type { DisplayModel, ResultField } from "@openfea/schema";
import { addAfterEffect, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { RotationAxis } from "../../modelOrientation";
import type { DeformationScaleMode } from "../../resultDeformation";
import type { PackedPreparedPlaybackCache } from "../../resultPlaybackCache";
import type { UnitSystem } from "../../unitDisplay";
import type { PayloadObjectSelection, PrintLayerOrientation, ResultMode, ResultPlaybackFrameController, SectionPlaneState, ThemeMode, ViewerLoadMarker, ViewerSupportMarker, ViewMode } from "../../workspaceViewTypes";
import type { StepId } from "../../state/steps";
import type { ResultVolumeField } from "./results/volumeSection";
import type { ViewerFaceTint } from "./viewerTypes";

const VIEWER_STATS_LOG_INTERVAL_MS = 1000;
const VIEWER_STATS_STORAGE_KEY = "openfea.perf.viewerStats";
export const VIEWER_IDLE_DPR_RANGE: [number, number] = [1, 2];
export const VIEWER_ACTIVE_DPR_RANGE: [number, number] = [1, 1.25];

export const SCENE_LOADING_REVEAL_MS = 400;
/* If the scene has not drawn by now something is wrong rather than slow — a lost WebGL
   context, a driver refusing the canvas. Fall back to the bare viewport rather than
   leaving a spinner promising a model that is never going to arrive. */
export const SCENE_LOADING_TIMEOUT_MS = 20000;

/* addAfterEffect fires after a rendered frame, unlike useFrame which runs before one, so
   this resolves only once pixels exist. frameloop="demand" still renders on mount.
   The callback stays subscribed for the component's lifetime and guards itself with a
   ref: unsubscribing from inside the callback splices R3F's effect array while it is
   being iterated, which drops the entry after this one — including the render itself. */
export function SceneFirstFrameSignal({ onPainted }: { onPainted: () => void }) {
  const painted = useRef(false);
  useEffect(() => {
    const unsubscribe = addAfterEffect(() => {
      if (painted.current) return;
      painted.current = true;
      onPainted();
    });
    return unsubscribe;
  }, [onPainted]);
  return null;
}

export function ViewerRendererStatsProbe() {
  const { gl } = useThree();
  const lastLogRef = useRef(0);
  useFrame(() => {
    const nowMs = performance.now();
    if (nowMs - lastLogRef.current < VIEWER_STATS_LOG_INTERVAL_MS) return;
    lastLogRef.current = nowMs;
    console.debug("[OpenFEA viewer stats]", {
      calls: gl.info.render.calls,
      triangles: gl.info.render.triangles,
      lines: gl.info.render.lines,
      geometries: gl.info.memory.geometries,
      textures: gl.info.memory.textures
    });
  });
  return null;
}

export function isViewerRendererStatsEnabled() {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("openfeaPerf") === "1" || safeViewerStatsStorageFlag() === "1";
}

function safeViewerStatsStorageFlag() {
  try {
    return window.localStorage.getItem(VIEWER_STATS_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function ViewerInvalidator({
  activeStep,
  displayModel,
  effectiveViewMode,
  fitSignal,
  loadMarkers,
  printLayerOrientation,
  resultFields,
  resultVolumeField,
  resultPlaybackBufferCache,
  resultPlaybackFrameController,
  resultMode,
  resultPlaybackPlaying,
  selectedFaceId,
  additionalSelectedFaceIds,
  selectedPayloadObject,
  sectionPlane,
  showDeformed,
  showDimensions,
  showElementEdges,
  stressExaggeration,
  deformationScaleMode,
  supportMarkers,
  themeMode,
  unitSystem,
  uploadedPreviewBounds,
  viewAxis,
  viewAxisSignal
}: {
  activeStep: StepId;
  displayModel: DisplayModel;
  effectiveViewMode: ViewMode;
  fitSignal: number;
  loadMarkers: ViewerLoadMarker[];
  printLayerOrientation: PrintLayerOrientation | null;
  resultFields: ResultField[];
  resultVolumeField?: ResultVolumeField;
  resultPlaybackBufferCache?: PackedPreparedPlaybackCache | null;
  resultPlaybackFrameController?: ResultPlaybackFrameController;
  resultMode: ResultMode;
  resultPlaybackPlaying: boolean;
  selectedFaceId: string | null;
  additionalSelectedFaceIds?: readonly string[];
  assignedFaceTints?: ViewerFaceTint[];
  selectedPayloadObject: PayloadObjectSelection | null;
  sectionPlane: SectionPlaneState;
  showDeformed: boolean;
  showDimensions: boolean;
  showElementEdges?: boolean;
  stressExaggeration: number;
  deformationScaleMode?: DeformationScaleMode;
  supportMarkers: ViewerSupportMarker[];
  themeMode: ThemeMode;
  unitSystem: UnitSystem;
  uploadedPreviewBounds: THREE.Box3 | null;
  viewAxis: RotationAxis | null;
  viewAxisSignal: number;
}) {
  const { invalidate } = useThree();
  useEffect(() => {
    if (resultPlaybackBufferCache) invalidate();
  }, [invalidate, resultPlaybackBufferCache]);
  useEffect(() => {
    if (!resultPlaybackFrameController) return undefined;
    return resultPlaybackFrameController.subscribe(() => invalidate());
  }, [invalidate, resultPlaybackFrameController]);
  useEffect(() => {
    invalidate();
  }, [
    activeStep,
    displayModel,
    effectiveViewMode,
    fitSignal,
    invalidate,
    loadMarkers,
    printLayerOrientation,
    resultFields,
    resultVolumeField,
    resultPlaybackBufferCache,
    resultPlaybackFrameController,
    resultMode,
    resultPlaybackPlaying,
    selectedFaceId,
    additionalSelectedFaceIds,
    selectedPayloadObject,
    sectionPlane,
    showDeformed,
    showDimensions,
    showElementEdges,
    stressExaggeration,
    deformationScaleMode,
    supportMarkers,
    themeMode,
    unitSystem,
    uploadedPreviewBounds,
    viewAxis,
    viewAxisSignal
  ]);
  return null;
}
