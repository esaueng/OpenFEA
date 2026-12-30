import { Bounds, GizmoHelper } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DisplayFace } from "@openfea/schema";
import type { SolverSurfaceMesh } from "../projectFile";
import { Maximize2 } from "lucide-react";
import * as THREE from "three";
import { watchWebGlContextLoss } from "../diagnosticSink";
import { COARSE_POINTER_QUERY, ONE_COLUMN_QUERY, ONE_PICTURE_QUERY, PHONE_QUERY, REDUCED_MOTION_QUERY, useMediaQuery } from "../hooks/useMediaQuery";
import { baseModelRotationRadians, modelRotationRadians } from "../modelOrientation";
import { shouldBlockPreviewResultsForDisplayModel } from "../resultProvenance";
import { surfaceDeformation } from "../resultDeformation";
import { solverSurfaceResultFields } from "../solverSurfaceFields";
import { compareParts } from "../state/comparison";
import { createStore, shallowEqual } from "../state/store";
import { DEFAULT_SECTION_PLANE, type FaceCardPlace, type ViewMode } from "../workspaceViewTypes";
import { useStepFaceRegistry } from "./panels/useStepFaceRegistry";
import { SectionCap, SectionPlaneContext } from "./sectionView";
import { ModelDimensionOverlay, shouldShowDimensionOverlay } from "./viewer/annotations/dimensions";
import { FreeMotion } from "./viewer/annotations/freeMotion";
import { type LabelView, NO_LABELS, ViewLabels, ViewLabelTracker } from "./viewer/annotations/ViewLabels";
import { BoundsCameraReset, DemandOrbitControls, GizmoCameraReset, KeepInMiddle, ProjectionCameraController, ShiftPanControls } from "./viewer/camera/CameraControllers";
import { DEFAULT_CAMERA_FOV, type GizmoViewRequest, ISO_CAMERA_UP, LEAN_HOME_FIT_MARGIN, NOTHING_COVERED, VIEWER_FIT_MARGIN, viewerContentFitKey, type ViewerOrbitControls } from "./viewer/camera/cameraPoses";
import { CaptureBridge, type PictureSet } from "./viewer/capture/reportCapture";
import { EntryBox } from "./viewer/EntryBox";
import { PullControls } from "./viewer/PullControls";
import { FaceCard, FaceCardAnchor } from "./viewer/FaceCard";
import { faceNames, faceNameText, nextFace } from "./viewer/faceNames";
import { CleanAxisGizmo } from "./viewer/gizmo/ViewCube";
import { VIEWER_COMPACT_HEIGHT, VIEWER_COMPACT_WIDTH, VIEWER_CUBE_AT_TOP, VIEWER_CUBE_HEIGHT, VIEWER_GIZMO_ALIGNMENT, VIEWER_GIZMO_COMPACT_MARGIN, VIEWER_GIZMO_COMPACT_SCALE, VIEWER_GIZMO_MARGIN, VIEWER_GIZMO_SCALE } from "./viewer/gizmo/viewCubeLayout";
import { legendDeformationLabel, resultColorScaleForField, selectedResultField } from "./viewer/legend/legendMath";
import { ResultLegend } from "./viewer/legend/ResultLegend";
import { boundaryMarkerScale, dimensionBoundsForDisplayModel, modelKindForDisplayModel, resultRenderBoundsForBox, solverSurfaceDisplayBoundsForDisplayModel } from "./viewer/model/displayModelBounds";
import type { FaceMark } from "./viewer/FaceMarks";
import { HiddenFaces, HiddenFacesTracker } from "./viewer/HiddenFaces";
import { MenuPress } from "./viewer/menuPress";
import { ModelScene } from "./viewer/ModelScene";
import { highlightedSelectionFaceIds, isEmptyClick, pickIntentForModifiers, type PickIntent } from "./viewer/selection";
import { MeshPreviewSurface } from "./viewer/results/MeshPreviewSurface";
import type { ResultSurfaceMesh } from "./viewer/results/ResultSurfaceMesh";
import { SolverSurfaceResult } from "./viewer/results/SolverSurfaceResult";
import { solverSurfaceDisplayFootprint } from "./viewer/results/surfaceFootprint";
import { partFaces, solvedFaces } from "./viewer/results/solvedFaces";
import { NotJudgedLabels, placesNotJudged } from "./viewer/results/notJudged";
import { HeldRim } from "./viewer/results/surfaceMarks";
import { VolumeSectionCap } from "./viewer/results/VolumeSectionCap";
import { ResultPeakCallout, resultPeakLocationForMode, SurfaceResultProbeMarkers } from "./viewer/results/surfaceProbes";
import { OpenSectionLabel, SECTION_CAP_COLOR_DARK, SECTION_CAP_COLOR_LIGHT, SectionClippingController, sectionPlaneForBounds } from "./viewer/section/sectionClipping";
import { SCENE_COLORS } from "./viewer/sceneColors";
import { Stage } from "./viewer/Stage";
import { ResultColorScaleContext, SceneThemeContext, StressComponentContext } from "./viewer/viewerContexts";
import { isViewerRendererStatsEnabled, SCENE_LOADING_REVEAL_MS, SCENE_LOADING_TIMEOUT_MS, SceneFirstFrameSignal, VIEWER_ACTIVE_DPR_RANGE, VIEWER_IDLE_DPR_RANGE, ViewerInvalidator, ViewerRendererStatsProbe } from "./viewer/viewerRuntime";
import { MISSING_RESULT_SURFACE_NOTE, viewerOrbitHint } from "./viewer/viewerText";
import type { CadViewerProps, ModelPickHandlers } from "./viewer/viewerTypes";
import { installThreeConsoleFilter } from "./threeConsoleFilter";

// Mute fiber's per-mount THREE.Clock deprecation warning (see threeConsoleFilter.ts).
installThreeConsoleFilter();

// The section cap (SectionCap) draws through the stencil buffer.
const VIEWER_GL_OPTIONS = { stencil: true } as const;
interface SceneLights { ambient: number; directional: number; position: [number, number, number] }
const DARK_THEME_LIGHTS: SceneLights = { ambient: 0.75, directional: 2.2, position: [4, 6, 3] };
const LIGHT_THEME_LIGHTS: SceneLights = { ambient: 1.4, directional: 1.45, position: [4, 6, 3] };
// three.js divides intensities by pi. Together these return a contour colour at full strength
// on a lit face and at 62% in shade, so the surface stays readable against the legend, and the
// three faces seen in the home view each get their own shade.
const RESULT_LIGHTS: SceneLights = { ambient: 0.62 * Math.PI, directional: 0.38 * Math.PI, position: [1.2, 4, 7] };
const NO_SURFACE = { nodes: [] };
const NO_MARKS: FaceMark[] = [];
/** In a lower view the upright scale ends where a notice would stand. */
const SCALE_HEIGHT = 560;
const ORBIT_HINT_STORAGE_KEY = "openfea.viewer.orbitHintDismissed";

export type { ViewerFaceTint } from "./viewer/viewerTypes";

export function CadViewer(props: CadViewerProps) {
  const controlsRef = useRef<ViewerOrbitControls | null>(null);
  const middle = useRef({ x: 0, y: 0 });
  const canvas = useRef<HTMLCanvasElement>(null);
  const resultSurface = useRef<ResultSurfaceMesh | null>(null);
  const surfaceHandlers = useRef<ModelPickHandlers | null>(null);
  const [labels] = useState(() => createStore<LabelView>(NO_LABELS));
  const { compared } = props;
  const ownPicture = useRef<THREE.Group>(null);
  const [copy, setCopy] = useState<HTMLCanvasElement | null>(null);
  const [labelsOfCopy] = useState(() => createStore<LabelView>(NO_LABELS));
  const pictures = useRef<PictureSet | null>(null);
  const [uploadedPreviewBounds, setUploadedPreviewBounds] = useState<THREE.Box3 | null>(null);
  const [gizmoViewRequest, setGizmoViewRequest] = useState<{ view: GizmoViewRequest | null; signal: number }>({ view: null, signal: 0 });
  const [viewerInteracting, setViewerInteracting] = useState(false);
  const prefersReducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  const coarsePointer = useMediaQuery(COARSE_POINTER_QUERY);
  const [shell, { isSmall, isLow, isTooLowForCube }] = useViewSize();
  const isPhone = useMediaQuery(PHONE_QUERY);
  const isNarrow = useMediaQuery(ONE_PICTURE_QUERY);
  const compactViewer = isPhone || isSmall;
  const inPhoneFrame = useMediaQuery(ONE_COLUMN_QUERY);
  // A wide window has it under its bar.
  const hasViewCube = inPhoneFrame && !isPhone && !isTooLowForCube;
  // The orbit hint teaches the three gestures once, then stays gone (per browser).
  const [orbitHintDismissed, setOrbitHintDismissed] = useState(() => {
    try { return window.localStorage.getItem(ORBIT_HINT_STORAGE_KEY) === "1"; } catch { return false; }
  });
  const dismissOrbitHint = useCallback(() => {
    setOrbitHintDismissed(true);
    try { window.localStorage.setItem(ORBIT_HINT_STORAGE_KEY, "1"); } catch { /* storage unavailable */ }
  }, []);
  // The viewer's own render returns in a few tens of milliseconds; what takes seconds on a
  // cold boot is the Three scene building and compiling inside <Canvas>, during which the
  // shell paints an empty viewport with nothing to say for itself. This overlay is a DOM
  // sibling of the canvas, so it paints in that first fast render and clears on the first
  // frame the scene actually draws. Held back briefly so a warm mount never flashes it.
  const [scenePainted, setScenePainted] = useState(false);
  const [sceneLoadingPhase, setSceneLoadingPhase] = useState<"waiting" | "visible" | "expired">("waiting");
  // Stable, so the after-render subscription is not torn down and rebuilt every render.
  const handleScenePainted = useCallback(() => setScenePainted(true), []);

  useEffect(() => {
    if (scenePainted) return undefined;
    const reveal = window.setTimeout(() => setSceneLoadingPhase("visible"), SCENE_LOADING_REVEAL_MS);
    const expiry = window.setTimeout(() => setSceneLoadingPhase("expired"), SCENE_LOADING_TIMEOUT_MS);
    return () => {
      window.clearTimeout(reveal);
      window.clearTimeout(expiry);
    };
  }, [scenePainted]);
  const effectiveViewMode: ViewMode = props.viewMode === "results" && !props.resultsEligible ? "model" : props.viewMode;
  const suppressPlaybackOverlays = props.resultPlaybackPlaying;
  const showDimensionOverlay = shouldShowDimensionOverlay(props.showDimensions, effectiveViewMode) && !suppressPlaybackOverlays;
  const viewerDpr = props.resultPlaybackPlaying || viewerInteracting ? VIEWER_ACTIVE_DPR_RANGE : VIEWER_IDLE_DPR_RANGE;
  const isLightTheme = props.themeMode === "light";
  const lights = effectiveViewMode === "results" ? RESULT_LIGHTS : isLightTheme ? LIGHT_THEME_LIGHTS : DARK_THEME_LIGHTS;
  const projectionMode = props.projectionMode ?? "perspective";
  const modelRotation = useMemo(() => modelRotationRadians(props.displayModel), [props.displayModel]);
  const baseModelRotation = useMemo(() => baseModelRotationRadians(props.displayModel), [props.displayModel]);
  const displayBounds = useMemo(() => (
    modelKindForDisplayModel(props.displayModel) === "uploaded" && uploadedPreviewBounds ? uploadedPreviewBounds : dimensionBoundsForDisplayModel(props.displayModel)
  ), [props.displayModel, uploadedPreviewBounds]);
  const markerScale = useMemo(() => boundaryMarkerScale(displayBounds), [displayBounds]);
  const sectionBounds = useMemo(() => {
    if (!displayBounds) return null;
    const outer = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(modelRotation[0], modelRotation[1], modelRotation[2]));
    const base = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(baseModelRotation[0], baseModelRotation[1], baseModelRotation[2]));
    return displayBounds.clone().applyMatrix4(outer.multiply(base));
  }, [baseModelRotation, displayBounds, modelRotation]);
  // Report figures show the whole part. The cut is the user's own way of looking, and comes back after them.
  const sectionPlane = props.captureBusy ? DEFAULT_SECTION_PLANE : props.sectionPlane;
  const sectionClipPlane = useMemo(() => sectionPlaneForBounds(sectionPlane, sectionBounds), [sectionPlane, sectionBounds]);
  const resultFields = props.resultFields;
  const stressComponent = props.stressComponent ?? "von_mises";
  const effectiveShowDeformed = props.showDeformed && !shouldBlockPreviewResultsForDisplayModel(props.displayModel, undefined, resultFields);
  // Memoized: solverSurfaceResultFields may recover an element-only contour onto the surface
  // nodes (O(nodes x samples) IDW), so it must not re-run on every interaction render.
  const solverSurfaceResult = useMemo(
    () => solverSurfaceResultFields(props.surfaceMesh, resultFields, props.resultMode, stressComponent),
    [props.surfaceMesh, resultFields, props.resultMode, stressComponent]
  );
  // Solver surfaces are in metres, far smaller than the unit-scale display model, so the
  // surface is scaled and centred into the display model's bounds.
  const solvedSurface = solverSurfaceResult ? props.surfaceMesh : undefined;
  const footprintOf = useCallback((surfaceMesh: SolverSurfaceMesh) => (
    solverSurfaceDisplayFootprint(surfaceMesh, solverSurfaceDisplayBoundsForDisplayModel(props.displayModel, uploadedPreviewBounds), baseModelRotation)
  ), [baseModelRotation, props.displayModel, uploadedPreviewBounds]);
  const solverSurfaceFootprint = useMemo(() => (solvedSurface ? footprintOf(solvedSurface) : null), [footprintOf, solvedSurface]);
  // A structured-grid mesh leaves no preview artifact, but once solved its surface is known.
  const meshViewSurface = effectiveViewMode === "mesh" ? props.meshPreviewSurface ?? props.surfaceMesh : undefined;
  const meshViewFootprint = useMemo(() => (meshViewSurface ? footprintOf(meshViewSurface) : null), [footprintOf, meshViewSurface]);
  const surfaceToWorld = useMemo(() => {
    const matrix = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...modelRotation));
    if (!solverSurfaceFootprint) return matrix;
    const { position, scale } = solverSurfaceFootprint;
    return matrix.multiply(new THREE.Matrix4().compose(new THREE.Vector3(...position), new THREE.Quaternion(), new THREE.Vector3(scale, scale, scale)));
  }, [modelRotation, solverSurfaceFootprint]);
  // The faces, loads and supports of the part are in display coordinates.
  const displayToSurface = useMemo(() => {
    const { position, scale } = solverSurfaceFootprint ?? { position: [0, 0, 0] as const, scale: 1 };
    return new THREE.Matrix4().compose(new THREE.Vector3(...position), new THREE.Quaternion(), new THREE.Vector3(scale, scale, scale)).invert()
      .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...baseModelRotation)));
  }, [baseModelRotation, solverSurfaceFootprint]);
  const modelKind = modelKindForDisplayModel(props.displayModel);
  const stepFaces = useStepFaceRegistry(props.displayModel);
  const part = useMemo(() => partFaces(modelKind, stepFaces), [modelKind, stepFaces]);
  const facesOnSurface = useMemo(() => (solvedSurface && part ? solvedFaces(solvedSurface, part, displayToSurface) : null), [displayToSurface, part, solvedSurface]);
  const resultShown = effectiveViewMode === "results" && solverSurfaceResult !== null;
  const pickedFaceIds = useMemo(() => highlightedSelectionFaceIds(props.selectedFaceId, props.additionalSelectedFaceIds), [props.selectedFaceId, props.additionalSelectedFaceIds]);
  const marks = useMemo((): FaceMark[] => [
    ...(pickedFaceIds.length ? [{ faceIds: pickedFaceIds, kind: "picked" as const }] : []),
    // A result keeps its colours: there the arrows and the rims of the held faces mark them.
    ...(resultShown ? [] : (props.assignedFaceTints ?? []).filter(({ faceId }) => !pickedFaceIds.includes(faceId)).map(({ faceId, kind }) => ({ faceIds: [faceId], kind })))
  ], [pickedFaceIds, props.assignedFaceTints, resultShown]);
  const { faces } = props.displayModel;
  const nameOf = useMemo(() => faceNames({ displayModel: props.displayModel, part, registry: stepFaces, unitSystem: props.unitSystem }), [part, props.displayModel, props.unitSystem, stepFaces]);
  const [hiddenFaceIds, setHiddenFaceIds] = useState<readonly string[]>([]);
  const [pointedFaceId, setPointedFaceId] = useState<string | null>(null);
  const [walkedFaceId, setWalkedFaceId] = useState<string | null>(null);
  const shownFaceId = pointedFaceId ?? walkedFaceId;
  const { faceCard } = props;
  const adding = faceCard?.adding === true;
  const asksForFace = (adding || props.showHiddenFaces === true || props.activeStep === "supports" || props.activeStep === "loads" || props.activeStep === "connections") && !props.captureBusy && !props.resultPlaybackPlaying;
  const hiddenFaces = asksForFace ? hiddenFaceIds.flatMap((faceId) => faces.find(({ id }) => id === faceId) ?? []) : [];
  const walked = faces.findIndex(({ id }) => id === walkedFaceId);
  const walkedText = walked < 0 ? null : `Face ${walked + 1} of ${faces.length}: ${faceNameText(nameOf(faces[walked]!))}${adding ? `, ${pickedFaceIds.includes(faces[walked]!.id) ? "picked" : "not picked"}` : ""}`;
  // Only a support or load has a place on its face to snap to. A view that turns under the pointer needs no search for it.
  const followsPointer = (props.activeStep === "supports" || props.activeStep === "loads") && !viewerInteracting;
  const card = useRef<HTMLDivElement>(null);
  const entryBox = useRef<HTMLDivElement>(null);
  const [cardTakesFocus, setCardTakesFocus] = useState(false);
  const focusView = () => canvas.current?.closest<HTMLElement>(".viewer-canvas")?.focus({ preventScroll: true });
  /** For a face that was not clicked itself. */
  const pickFace = (face: DisplayFace, { withKeyboard, intent = "replace", place = { at: face.center, behind: [] } }: { withKeyboard: boolean; intent?: PickIntent; place?: FaceCardPlace }) => {
    setCardTakesFocus(withKeyboard);
    // Enter acts on the picked face in the view, not on the button that was clicked.
    if (!withKeyboard) focusView();
    props.onSelectFace(face, face.center, undefined, { intent, card: props.activeStep === "connections" ? null : place });
  };
  const endAdding = (withKeyboard: boolean) => {
    setCardTakesFocus(withKeyboard);
    props.onFacesAdded?.();
  };
  const handleViewKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = nextFace(event.key, faces, walkedFaceId ?? props.selectedFaceId);
    if (next) {
      setWalkedFaceId(next.id);
      props.onCloseFaceCard?.();
    } else if (event.key === "Enter" && walked >= 0) {
      setWalkedFaceId(null);
      pickFace(faces[walked]!, { withKeyboard: true, intent: pickedFaceIds.includes(faces[walked]!.id) ? "keep" : "replace" });
    } else if (event.key === "Enter" && adding) {
      endAdding(true);
    } else if (event.key === "Enter") {
      card.current?.querySelector<HTMLElement>(".primary")?.click();
    } else if (event.key === " " && walked >= 0) {
      props.onSelectFace(faces[walked]!, faces[walked]!.center, undefined, { intent: "toggle" });
    } else {
      if (event.key === "Escape") setWalkedFaceId(null);
      return;
    }
    event.preventDefault();
  };
  // The solid lights up a body by itself. What is drawn in its place shows it through.
  const highlightedObjectId = props.selectedPayloadObject?.id ?? props.highlightedBodyId;
  // The faces of what is pointed at in the setup.
  const pointedKind = props.pointedStep === "supports" ? "support" : props.pointedStep === "loads" ? "load" : null;
  const pointedFaceIds = useMemo(() => (pointedKind ? (props.assignedFaceTints ?? []).filter(({ kind }) => kind === pointedKind).map(({ faceId }) => faceId) : []), [pointedKind, props.assignedFaceTints]);
  const through = useMemo((): FaceMark[] => {
    if (shownFaceId) return [{ faceIds: [shownFaceId], kind: "through" }];
    if (pointedFaceIds.length) return [{ faceIds: pointedFaceIds, kind: "through" }];
    if (!highlightedObjectId || !(resultShown || meshViewSurface)) return NO_MARKS;
    const faceIds = (stepFaces?.faces ?? []).filter(({ meshIndex }) => `step-object-${meshIndex + 1}` === highlightedObjectId).map(({ faceId }) => faceId);
    return [{ faceIds, kind: "through" }];
  }, [highlightedObjectId, meshViewSurface, pointedFaceIds, resultShown, shownFaceId, stepFaces]);
  const peakLocation = resultPeakLocationForMode(props.resultPeakLocations, props.resultMode, stressComponent);
  const notJudged = props.surfaceMesh ? placesNotJudged(props.notJudgedWithin, props.surfaceMesh) : [];
  const resultMarks = (props.resultMarks ?? []).filter(({ resultMode }) => resultMode === props.resultMode);
  const peakCallouts = [
    { id: "peak", location: peakLocation, label: resultMarks.some(({ location }) => location.surfaceNodeIndex === peakLocation?.surfaceNodeIndex) ? undefined : props.resultPeaks?.[props.resultMode] },
    ...resultMarks.map(({ label, location }) => ({ id: label, location, label }))
  ];
  const deformation = useMemo(() => surfaceDeformation({
    surfaceMesh: props.surfaceMesh ?? NO_SURFACE,
    displacementField: solverSurfaceResult?.displacementField,
    displacementPeakMagnitude: solverSurfaceResult?.displacementPeakMagnitude ?? 0,
    livePeakMagnitude: props.liveMovementPeak,
    emphasis: props.stressExaggeration,
    showDeformed: effectiveShowDeformed,
    mode: props.deformationScaleMode
  }), [effectiveShowDeformed, props.liveMovementPeak, props.deformationScaleMode, props.stressExaggeration, props.surfaceMesh, solverSurfaceResult]);
  const resultColorScale = props.resultColorScale ?? resultColorScaleForField(solverSurfaceResult?.scalarField ?? selectedResultField(resultFields, props.resultMode), props.resultMode, stressComponent);
  const Compare = compared ? compareParts() : null;
  const places = compared && Compare ? Compare.placesOf(compared, isNarrow) : null;
  // In a wide window only cards lie over the part. Two compared pictures keep their frame.
  const isLean = !inPhoneFrame && !compared;
  // The bar of a wide window, under it the controls of a section, the setup at the left and the answer at the bottom. Matches lean.css.
  const isLeftCovered = props.isLeftCovered === true;
  const covered = useMemo(() => (isLean ? { top: sectionPlane.enabled ? 116 : 70, right: 64, bottom: 112, left: isLeftCovered ? 284 : 0 } : NOTHING_COVERED), [isLean, isLeftCovered, sectionPlane.enabled]);
  const hasCubeAtTop = isLean && !isTooLowForCube && !isLow;
  const viewerStatsEnabled = isViewerRendererStatsEnabled();
  const handleViewerInteractionChange = (interacting: boolean) => {
    setViewerInteracting(interacting);
    props.onViewerInteractionChange?.(interacting);
  };
  useEffect(() => {
    setUploadedPreviewBounds(null);
  }, [props.displayModel.nativeCad?.contentBase64, props.displayModel.visualMesh?.contentBase64]);
  useEffect(() => {
    props.onResultRenderBoundsChange?.(displayBounds ? resultRenderBoundsForBox(displayBounds) : null);
  }, [displayBounds, props.onResultRenderBoundsChange]);

  return (
    <ResultColorScaleContext.Provider value={resultColorScale}>
      {/* A report figure is drawn on white, so its text and supports have to be the dark ones. */}
      <SceneThemeContext.Provider value={props.captureBusy ? "light" : props.themeMode}>
      <StressComponentContext.Provider value={stressComponent}>
      <SectionPlaneContext.Provider value={sectionClipPlane}>
    <section
      ref={shell}
      className={`viewer-shell${effectiveViewMode === "results" ? " results-view" : ""}${compactViewer ? " compact" : ""}${isLow ? " low" : ""}${places ? " comparing" : ""}${isLean ? " lean-view" : ""}${hasCubeAtTop ? " with-cube" : ""}`}
      data-in-scene={places ? (places.isSplit ? places.inScene : "alone") : undefined}
      aria-busy={props.importingModelFilename ? true : undefined}
      aria-label="3D view of the part"
      onPointerDown={orbitHintDismissed ? undefined : dismissOrbitHint}
    >
      <Canvas ref={canvas} className="viewer-canvas" {...(places && Compare ? { role: "img", "aria-labelledby": Compare.pictureTextId(places.inScene), "aria-hidden": !compared!.shown[places.inScene].picture } : { tabIndex: 0, role: "application", "aria-label": "The part. The arrow keys walk through its faces, Enter picks one.", onKeyDown: handleViewKey })} onBlur={() => setWalkedFaceId(null)} frameloop="demand" dpr={viewerDpr} gl={VIEWER_GL_OPTIONS} camera={{ position: [4.8, 4.8, 4.8], up: ISO_CAMERA_UP.toArray(), fov: DEFAULT_CAMERA_FOV }} onCreated={({ gl }) => { gl.localClippingEnabled = true; watchWebGlContextLoss(gl); }} onPointerMissed={(event) => { if (isEmptyClick(event) && !adding) props.onViewerMiss(); }}>
        <SceneFirstFrameSignal onPainted={handleScenePainted} />
        <ProjectionCameraController projectionMode={projectionMode} controlsRef={controlsRef} />
        <SectionClippingController state={sectionPlane} bounds={sectionBounds} />
        <ViewerInvalidator
          activeStep={props.activeStep}
          displayModel={props.displayModel}
          effectiveViewMode={effectiveViewMode}
          fitSignal={props.fitSignal}
          loadMarkers={props.loadMarkers}
          printLayerOrientation={props.printLayerOrientation}
          resultFields={resultFields}
          resultPlaybackBufferCache={props.resultPlaybackBufferCache}
          resultPlaybackFrameController={props.resultPlaybackFrameController}
          resultMode={props.resultMode}
          resultPlaybackPlaying={props.resultPlaybackPlaying}
          selectedFaceId={props.selectedFaceId}
          additionalSelectedFaceIds={props.additionalSelectedFaceIds}
          assignedFaceTints={props.assignedFaceTints}
          selectedPayloadObject={props.selectedPayloadObject}
          sectionPlane={sectionPlane}
          showDeformed={effectiveShowDeformed}
          showDimensions={props.showDimensions}
          showElementEdges={props.showElementEdges}
          stressExaggeration={props.stressExaggeration}
          deformationScaleMode={props.deformationScaleMode}
          resultVolumeField={props.resultVolumeField}
          supportMarkers={props.supportMarkers}
          themeMode={props.themeMode}
          unitSystem={props.unitSystem}
          uploadedPreviewBounds={uploadedPreviewBounds}
          viewAxis={props.viewAxis}
          viewAxisSignal={props.viewAxisSignal}
        />
        <CaptureBridge register={props.onRegisterCapture} viewMode={effectiveViewMode} onViewReady={props.onViewReady} pictures={pictures} />
        <color attach="background" args={[SCENE_COLORS[props.themeMode].ground]} />
        {isLean ? <Stage bounds={sectionBounds} isCut={sectionPlane.enabled} themeMode={props.themeMode} /> : null}
        <ambientLight intensity={lights.ambient} />
        <directionalLight position={lights.position} intensity={lights.directional} />
        {/* Only measures. Its own `fit` and `observe` would move the camera on resize, on a
            projection change and whenever playback stops; BoundsCameraReset decides instead. */}
        <Bounds margin={VIEWER_FIT_MARGIN}>
          <group rotation={modelRotation}>
            {/* Solver surfaces are Z-up already, so they sit outside the base rotation that
                turns the Y-up sample solids. */}
            {meshViewSurface && meshViewFootprint && (
              <group scale={meshViewFootprint.scale} position={meshViewFootprint.position}>
                <MeshPreviewSurface surfaceMesh={meshViewSurface} />
                {props.meshPreviewSurface ? props.meshPreviewOverlay : null}
              </group>
            )}
            <group ref={ownPicture}>
              {effectiveViewMode === "results" && solverSurfaceResult && (
                <group scale={solverSurfaceFootprint?.scale ?? 1} position={solverSurfaceFootprint?.position ?? [0, 0, 0]}>
                  <SolverSurfaceResult
                    surfaceMesh={props.surfaceMesh!}
                    scalarField={solverSurfaceResult.scalarField}
                    displacementField={solverSurfaceResult.displacementField}
                    resultMode={props.resultMode}
                    deformation={deformation}
                    showElementEdges={props.showElementEdges ?? false}
                    sectionCapSupplied={Boolean(props.resultVolumeField)}
                    playbackController={props.resultPlaybackFrameController}
                    playbackCache={props.resultPlaybackBufferCache}
                    surface={resultSurface}
                    handlers={surfaceHandlers}
                    followsPointer={followsPointer}
                    solved={facesOnSurface}
                    marks={marks}
                    through={through}
                    notJudgedWithin={props.notJudgedWithin}
                  />
                  {/* In two small pictures beside each other it would cover the part; the scale says what the hatching is. */}
                  <NotJudgedLabels places={places && compactViewer && !isNarrow ? [] : notJudged} surface={resultSurface} surfaceMesh={props.surfaceMesh!} />
                  {props.supportMarkers.map((marker) => (
                    <HeldRim key={marker.id} marker={marker} faces={props.displayModel.faces} solved={facesOnSurface} surface={resultSurface} surfaceMesh={props.surfaceMesh!} displayToSurface={displayToSurface} scale={markerScale} compact={compactViewer} onOpen={() => props.onOpenEntry("support", marker.id)} />
                  ))}
                  {props.resultVolumeField && (
                    <VolumeSectionCap field={props.resultVolumeField} vectorScale={deformation.vectorScale} colorScale={resultColorScale} meshToWorld={surfaceToWorld} />
                  )}
                </group>
              )}
              {effectiveViewMode === "results" && solverSurfaceResult && props.surfaceMesh && (
                <SurfaceResultProbeMarkers
                  fallbackFields={resultFields}
                  surfaceMesh={props.surfaceMesh}
                  footprint={solverSurfaceFootprint}
                  pins={props.resultProbes ?? []}
                  resultMode={props.resultMode}
                  stressComponent={stressComponent}
                  vectorScale={deformation.vectorScale}
                  playbackController={props.resultPlaybackFrameController}
                  clickPins={props.activeStep === "results"}
                />
              )}
              {effectiveViewMode === "results" && solverSurfaceResult && props.surfaceMesh && !props.resultPlaybackPlaying && peakCallouts.map((callout) => (
                <ResultPeakCallout
                  key={callout.id}
                  {...callout}
                  surfaceMesh={props.surfaceMesh!}
                  overLimit={callout.id === "peak" && Boolean(props.colorScaleControl?.overLimit)}
                  footprint={solverSurfaceFootprint}
                  displacementField={solverSurfaceResult.displacementField}
                  vectorScale={deformation.vectorScale}
                />
              ))}
            </group>
            {compared && Compare ? (
              <Compare.ComparedScene
                compared={compared}
                own={ownPicture}
                copy={copy}
                labels={labelsOfCopy}
                pictures={pictures}
                controlsRef={controlsRef}
                footprintOf={footprintOf}
                view={props}
                isNarrow={isNarrow}
                isCompact={compactViewer}
                hasViewCube={hasViewCube}
                isTurning={viewerInteracting}
                reducedMotion={prefersReducedMotion}
                onInteractionChange={handleViewerInteractionChange}
              />
            ) : null}
            <group rotation={baseModelRotation}>
              <ModelScene
                displayModel={props.displayModel}
                activeStep={props.activeStep}
                followsPointer={followsPointer}
                isEntryOpen={props.isEntryOpen}
                payloadObjectSelectionMode={props.payloadObjectSelectionMode}
                holeWallPicking={props.holeWallPicking}
                selectedPayloadObject={props.selectedPayloadObject}
                highlightedBodyId={props.highlightedBodyId}
                onSelectFace={(...picked) => {
                  setCardTakesFocus(false);
                  props.onSelectFace(...picked);
                }}
                onOpenEntry={props.onOpenEntry}
                // The values of a moving result change under the pointer.
                addingFaces={adding}
                onAddResultProbe={props.resultPlaybackPlaying ? undefined : props.onAddResultProbe}
                loadMarkers={props.loadMarkers}
                supportMarkers={props.supportMarkers}
                onMeasureDisplayModelDimensions={props.onMeasureDisplayModelDimensions}
                printLayerOrientation={props.printLayerOrientation}
                result={resultShown && props.surfaceMesh ? { surface: resultSurface, surfaceMesh: props.surfaceMesh, handlers: surfaceHandlers, solved: facesOnSurface, displayToSurface } : null}
                bodyHidden={Boolean(meshViewSurface)}
                part={part}
                stepFaces={stepFaces}
                marks={marks}
                through={through}
                pickedFaceIds={pickedFaceIds}
                bounds={displayBounds}
                markerScale={markerScale}
                onUploadedPreviewBounds={setUploadedPreviewBounds}
                pulledLoadId={props.pulledLoadId}
                cardAt={faceCard?.at}
                cardAnchor={faceCard && !adding && !isPhone && <FaceCardAnchor at={faceCard.at} element={card} compact={compactViewer} isCubeAtTop={isLean} />}
              />
              {props.freeBodies?.map((body, index) => <FreeMotion key={index} id={String(index)} body={body} />)}
              {showDimensionOverlay && <ModelDimensionOverlay displayModel={props.displayModel} uploadedPreviewBounds={uploadedPreviewBounds} />}
            </group>
          </group>
          <BoundsCameraReset contentFitKey={viewerContentFitKey(props.displayModel, uploadedPreviewBounds)} signal={props.fitSignal} viewAxis={props.viewAxis} viewAxisSignal={props.viewAxisSignal} controlsRef={controlsRef} isCapturing={props.captureBusy} homeMargin={isLean ? LEAN_HOME_FIT_MARGIN : undefined} covered={covered} middle={middle} />
          <GizmoCameraReset view={gizmoViewRequest.view} signal={gizmoViewRequest.signal} controlsRef={controlsRef} covered={covered} middle={middle} />
          {/* After the fits, which put the part there themselves. */}
          <KeepInMiddle covered={covered} middle={middle} controlsRef={controlsRef} isCapturing={props.captureBusy === true} reducedMotion={prefersReducedMotion} />
        </Bounds>
        {sectionPlane.enabled && sectionBounds ? <OpenSectionLabel bounds={sectionBounds} state={sectionPlane} /> : null}
        <SectionCap bounds={sectionBounds} color={isLightTheme ? SECTION_CAP_COLOR_LIGHT : SECTION_CAP_COLOR_DARK} />
        <DemandOrbitControls controlsRef={controlsRef} onInteractionChange={handleViewerInteractionChange} reducedMotion={prefersReducedMotion} />
        <ViewLabelTracker store={labels} compact={compactViewer} playing={props.resultPlaybackPlaying} interacting={viewerInteracting} reducedMotion={prefersReducedMotion} controlsRef={controlsRef} box={entryBox} hasViewCube={hasViewCube || hasCubeAtTop} isCubeAtTop={hasCubeAtTop} />
        <MenuPress />
        {asksForFace && part ? <HiddenFacesTracker part={part} displayModel={props.displayModel} onFound={setHiddenFaceIds} /> : null}
        {/* Before the camera, which leaves a press on the handle alone. */}
        {props.arrowPull ? <PullControls controlsRef={controlsRef} pull={props.arrowPull} onInteractionChange={handleViewerInteractionChange} /> : null}
        <ShiftPanControls controlsRef={controlsRef} onInteractionChange={handleViewerInteractionChange} />
        {hasViewCube ? (
          <GizmoHelper alignment={VIEWER_GIZMO_ALIGNMENT} margin={compactViewer ? VIEWER_GIZMO_COMPACT_MARGIN : VIEWER_GIZMO_MARGIN} userData={{ openfeaCaptureExclude: true }}>
            <CleanAxisGizmo
              scale={compactViewer ? VIEWER_GIZMO_COMPACT_SCALE : VIEWER_GIZMO_SCALE}
              onSelectView={(view) => setGizmoViewRequest((request) => ({ view, signal: request.signal + 1 }))}
            />
          </GizmoHelper>
        ) : null}
        {hasCubeAtTop ? (
          <GizmoHelper alignment="top-right" margin={VIEWER_CUBE_AT_TOP.margin} userData={{ openfeaCaptureExclude: true }}>
            <CleanAxisGizmo scale={VIEWER_CUBE_AT_TOP.scale} onSelectView={(view) => setGizmoViewRequest((request) => ({ view, signal: request.signal + 1 }))} />
          </GizmoHelper>
        ) : null}
        {viewerStatsEnabled && <ViewerRendererStatsProbe />}
      </Canvas>
      <ViewLabels store={labels} themeMode={props.themeMode} onOpenEntry={props.onOpenEntry} onPointing={isLean && !props.showLabels} />
      {compared && Compare ? <Compare.ComparedFrame compared={compared} isNarrow={isNarrow} copy={setCopy} labels={labelsOfCopy} themeMode={props.themeMode} /> : null}
      {props.boxedEntry && !isPhone ? <EntryBox key={props.boxedEntry.id} entryRef={props.boxedEntry} element={entryBox} labels={labels} /> : null}
      {!props.importingModelFilename && !scenePainted && sceneLoadingPhase === "visible" ? (
        <div className="viewer-import-overlay" role="status" aria-live="polite" aria-atomic="true">
          <div className="viewer-import-card">
            <span className="viewer-import-spinner" aria-hidden="true" />
            <strong>Preparing the 3D view…</strong>
            <small>The part appears as soon as it is ready.</small>
          </div>
        </div>
      ) : null}
      {props.importingModelFilename ? (
        <div className="viewer-import-overlay" role="status" aria-live="polite" aria-atomic="true">
          <div className="viewer-import-card">
            <span className="viewer-import-spinner" aria-hidden="true" />
            <strong>Reading the part…</strong>
            <span className="viewer-import-filename">{props.importingModelFilename}</span>
            <small>Reading the file. A large one can take a while.</small>
          </div>
        </div>
      ) : null}
      {props.captureBusy && !props.importingModelFilename ? (
        <div className="viewer-capture-overlay" role="status" aria-live="polite" aria-atomic="true">
          <span className="viewer-import-spinner" aria-hidden="true" />
          <span>Preparing report figures… the view switches briefly.</span>
        </div>
      ) : null}
      {effectiveViewMode === "results" && !solverSurfaceResult && !compared ? (
        <div className="viewer-capture-overlay" role="status">
          <span>{MISSING_RESULT_SURFACE_NOTE}</span>
        </div>
      ) : null}
      <p className={walkedText && !adding ? "face-strip" : "visually-hidden"} role="status">{walkedText}</p>
      {adding || (hiddenFaces.length && !walkedText && (inPhoneFrame || props.showHiddenFaces)) ? <HiddenFaces faces={walkedText ? [] : hiddenFaces} walkedText={walkedText} pickedFaceIds={pickedFaceIds} nameOf={nameOf} onPoint={setPointedFaceId} onPick={(face, event) => pickFace(face, { withKeyboard: event.detail === 0, intent: pickIntentForModifiers(event) })} onDone={adding ? (event) => endAdding(event.detail === 0) : undefined} /> : null}
      {faceCard && !adding ? (
        <FaceCard
          // Another place is another card.
          key={JSON.stringify([faceCard.at, faceCard.behind])}
          place={faceCard}
          element={card}
          nameOf={nameOf}
          takesFocus={cardTakesFocus}
          isPhone={isPhone}
          onLeave={focusView}
          onPoint={setPointedFaceId}
          onPickBehind={(face, place, withKeyboard) => pickFace(face, { withKeyboard, place })}
        />
      ) : null}
      {!orbitHintDismissed && !compared ? (
        <p className="viewer-orbit-hint">{viewerOrbitHint(coarsePointer)}</p>
      ) : null}
      {hasViewCube ? (
        <button type="button" className="viewer-fit" title={`Fit the part in the view${props.singleKeys ? " (H)" : ""}`} aria-keyshortcuts={props.singleKeys ? "H" : undefined} onClick={props.onFitView}>
          <Maximize2 size={14} aria-hidden="true" />Fit
        </button>
      ) : null}
      {effectiveViewMode === "results" && (
        <ResultLegend
          flat={compactViewer && !isLean}
          resultMode={props.resultMode}
          resultFields={resultFields}
          unitSystem={props.unitSystem}
          surfaceMesh={props.surfaceMesh}
          deformationLabel={legendDeformationLabel(deformation, props.resultMode, props.stressExaggeration)}
          shownState={props.shownState}
          safetyFactorBasis={props.safetyFactorBasis}
          notJudged={places && Compare ? Compare.placesLeftOut(compared!.shown) : notJudged}
          origin={places && Compare ? Compare.originOf(compared!.shown) : undefined}
          scaleControls={props.colorScaleControl && props.onColorScaleChange && props.onScaleEnd ? {
            control: props.colorScaleControl,
            busy: props.captureBusy === true,
            singleKeys: props.singleKeys === true,
            onColorScaleChange: props.onColorScaleChange,
            onScaleEnd: props.onScaleEnd
          } : undefined}
        />
      )}
    </section>
      </SectionPlaneContext.Provider>
      </StressComponentContext.Provider>
      </SceneThemeContext.Provider>
    </ResultColorScaleContext.Provider>
  );
}

function useViewSize() {
  const ref = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ isSmall: false, isLow: false, isTooLowForCube: false });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      const next = { isSmall: height < VIEWER_COMPACT_HEIGHT || width < VIEWER_COMPACT_WIDTH, isLow: height < SCALE_HEIGHT, isTooLowForCube: height < VIEWER_CUBE_HEIGHT };
      setSize((before) => (shallowEqual(before, next) ? before : next));
    });
    // Not the view itself: a low view gets the notice as a row under it, which must not keep it low.
    observer.observe(ref.current!.parentElement!);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}
