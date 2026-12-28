import { lazy, Suspense, useMemo, type ReactNode } from "react";
import { isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Study } from "@openfea/schema";
import { ONE_COLUMN_QUERY, PHONE_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { elementOverlayGeometry } from "../../meshQualityOverlay";
import { isStructuralStudy } from "../../safetyFactorBasis";
import { meshArtifacts } from "../../state/derived";
import { compareParts } from "../../state/comparison";
import { shallowEqual } from "../../state/store";
import type { StepId } from "../../state/steps";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import { dimensionsShown, studyOf, type WorkspaceState } from "../../state/workspaceState";
import { WorkspaceNoticeBanner } from "../panels/PanelChrome";
import { PlayRow } from "./PlayRow";
import { ResultBar } from "./ResultBar";
import { SectionControls } from "./SectionControls";
import { loadModule } from "../../lib/loadModule";

const lazyCadViewerImport = () => loadModule(() => import("../CadViewer")).then((module) => ({ default: module.CadViewer }));
const CadViewer = lazy(lazyCadViewerImport);
// Viewer-only (three.js); loaded with the first "Show worst elements" toggle.
const MarkedElementsOverlay = lazy(() => loadModule(() => import("../viewer/MarkedElementsOverlay")));

type ViewerProps = Parameters<typeof CadViewer>[0];

/** The bar, the 3D view with the notice that floats over it, and the row to play. */
export function ViewerPane({ displayModel, study }: { displayModel: DisplayModel; study: Study }) {
  const workspace = useWorkspace();
  const selectData = useMemo(() => viewerData(workspace), [workspace]);
  const data = useWorkspaceState(selectData, shallowEqual);
  const handlers = useMemo(() => viewerHandlers(workspace), [workspace]);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const inPhoneFrame = useMediaQuery(ONE_COLUMN_QUERY);
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  const compared = useWorkspaceState((state) => (state.comparison ? compareParts().comparedView(state) : null));
  return (
    // The notice floats over the lower edge of the view rather than heading the
    // side panel, so showing or dismissing it never shifts the panel's controls.
    <div className="viewer-pane">
      {/* A wide window has it in its one bar. */}
      {inPhoneFrame || isComparing ? <ResultBar /> : null}
      {isPhone ? null : <SectionControls />}
      <div className="viewer-column">
        {inPhoneFrame || isComparing ? <WorkspaceNoticeOverlay /> : null}
        <Suspense fallback={(
          <section className="viewer-shell viewer-loading" aria-label="3D CAD viewer loading">
            <div className="viewer-import-card" role="status" aria-live="polite">
              <span className="viewer-import-spinner" aria-hidden="true" />
              <strong>Preparing the 3D view…</strong>
              <small>Loading the viewer. The part appears as soon as it is ready.</small>
            </div>
          </section>
        )}>
          <CadViewer {...data} {...handlers} displayModel={displayModel} meshPreviewOverlay={useMarkedElementsOverlay(study)} {...compared} />
        </Suspense>
      </div>
      <PlayRow />
    </div>
  );
}

/** The sections whose forms speak of X, Y and Z. */
const NAMES_AXES: ReadonlySet<StepId> = new Set(["model", "material", "supports", "loads", "connections"]);

function viewerData({ select, playback: player, liveFrames }: Workspace) {
  return (state: WorkspaceState) => {
    const { viewer, navigation, drafts, selection, playback, exports } = state;
    const data = select.resultData(state);
    const picksObject = navigation.activeStep === "loads" && drafts.nextType === "gravity";
    const packed = playback.cache.status === "ready" ? playback.cache.cache.packed ?? null : null;
    const live = select.livePicture(state);
    return {
      importingModelFilename: state.imports.active?.filename,
      activeStep: select.pickedFor(state),
      selectedFaceId: selection.primaryFaceId,
      additionalSelectedFaceIds: select.additionalFaceIds(state),
      payloadObjectSelectionMode: picksObject,
      holeWallPicking: select.holeWallPicking(state),
      selectedPayloadObject: picksObject ? selection.payloadObject : null,
      faceCard: exports.capturing ? null : selection.card,
      boxedEntry: exports.capturing || playback.playing ? null : select.boxedEntry(state),
      pulledLoadId: exports.capturing || playback.playing ? null : select.pulledLoadId(state),
      isEntryOpen: Boolean(navigation.openEntry),
      highlightedBodyId: navigation.activeStep === "material" ? viewer.highlightedBodyId : null,
      viewMode: select.drawnView(state),
      resultsEligible: select.resultDisplayEligible(state),
      resultMode: viewer.resultMode,
      stressComponent: viewer.stressComponent,
      showDeformed: select.drawnBent(state),
      resultPlaybackPlaying: playback.playing,
      // The boundary figure hides the dimension overlay: its lines and labels
      // sit outside the model and would make the report camera zoom far out.
      showDimensions: viewer.captureViewMode !== "model" && dimensionsShown(state),
      stressExaggeration: viewer.stressExaggeration,
      deformationScaleMode: viewer.deformationScaleMode,
      showElementEdges: viewer.showElementEdges,
      showLabels: viewer.showLabels,
      showHiddenFaces: viewer.showHiddenFaces,
      showAxes: state.settings.showsForm && NAMES_AXES.has(navigation.activeStep),
      resultVolumeField: select.sectionContours(state)?.field,
      resultFields: select.visibleFields(state),
      resultColorScale: select.colorScale(state).scale,
      colorScaleControl: select.colorScale(state).control,
      singleKeys: state.preferences.singleKeyShortcuts,
      sectionPlane: viewer.sectionPlane,
      resultProbes: select.pins(state),
      surfaceMesh: data?.surfaceMesh,
      meshPreviewSurface: select.meshPreviewSurface(state),
      captureBusy: exports.capturing,
      // The highest place of the last run says nothing of another load.
      resultPeaks: live ? undefined : select.resultPeaks(state),
      shownState: select.shownState(state),
      resultPeakLocations: !live && data && isStructuralResultSummary(data.summary) ? data.summary.peakLocations : undefined,
      resultMarks: exports.marks,
      notJudgedWithin: select.notJudgedWithin(state),
      safetyFactorBasis: isStructuralStudy(studyOf(state)) ? select.safetyFactorBasis(state) : undefined,
      assignedFaceTints: select.assignedFaceTints(state),
      resultPlaybackBufferCache: live?.cache ?? packed,
      resultPlaybackFrameController: live ? liveFrames : playback.playing && packed ? player.frames : undefined,
      liveMovementPeak: select.liveMovementPeak(state),
      unitSystem: select.unitSystem(state),
      themeMode: state.preferences.themeMode,
      projectionMode: viewer.projectionMode,
      fitSignal: viewer.fitSignal,
      viewAxis: viewer.viewAxis,
      viewAxisSignal: viewer.viewAxisSignal,
      loadMarkers: shownLoadMarkers(select, state),
      supportMarkers: select.supportMarkers(state),
      freeBodies: exports.capturing ? undefined : select.movement(state)?.bodies,
      printLayerOrientation: select.printLayerOrientation(state)
    } satisfies Partial<ViewerProps>;
  };
}

/** On a result the loads behind it. Where loads are set up all of them, set back where the shown case does not have them, and in the report's figure of the set-up each in full. */
function shownLoadMarkers(select: Workspace["select"], state: WorkspaceState) {
  const { viewer, navigation } = state;
  if (viewer.captureViewMode === "model") return select.loadMarkers(state);
  const isOnResult = Boolean(select.resultData(state)?.fields.length) && navigation.activeStep !== "loads" && !viewer.shownCaseId;
  return isOnResult ? select.resultLoadMarkers(state) : select.caseLoadMarkers(state);
}

function viewerHandlers({ store, viewer, selection, entries, playback, exports, openEntryOnPart }: Workspace) {
  return {
    arrowPull: {
      onStart: entries.startPull,
      onPull(stretch, fine) {
        const { openEntry } = store.getState().navigation;
        if (openEntry) entries.pull(openEntry, stretch, fine);
      },
      onEnd: entries.endPull
    },
    onViewerMiss: selection.clearPicks,
    onSelectFace: selection.pickFace,
    onCloseFaceCard: selection.closeCard,
    onFacesAdded: () => selection.collectFaces(false),
    onOpenEntry: openEntryOnPart,
    onAddResultProbe: viewer.addProbe,
    onFitView: viewer.fitDefaultView,
    onColorScaleChange: viewer.setColorScale,
    onScaleEnd: viewer.setScaleEnd,
    onMeasureDisplayModelDimensions: (dimensions) => {
      exports.modelViewReady();
      viewer.measureModel(dimensions);
    },
    onResultRenderBoundsChange: (renderBounds) => viewer.setViewer({ renderBounds }),
    onViewerInteractionChange: playback.setViewerInteracting,
    onRegisterCapture: exports.registerViewerCapture,
    onViewReady: exports.viewReady
  } satisfies Partial<ViewerProps>;
}

function useMarkedElementsOverlay(study: Study): ReactNode {
  const marked = useWorkspaceState((state) => state.viewer.markedElements);
  const model = meshArtifacts(study)?.actualCoreModel?.model;
  return useMemo(() => {
    const geometry = marked && model ? elementOverlayGeometry(model, marked.indices) : null;
    return geometry ? <Suspense fallback={null}><MarkedElementsOverlay geometry={geometry} /></Suspense> : null;
  }, [marked, model]);
}

export function WorkspaceNoticeOverlay() {
  const { select, dismissNotice, selection, showForm } = useWorkspace();
  const notice = useWorkspaceState(select.notice);
  const activeStep = useWorkspaceState(select.shownStep);
  return notice ? <WorkspaceNoticeBanner notice={notice} activeStep={activeStep} onDismiss={() => dismissNotice(notice.key)} onGoToStep={(step) => {
    selection.goToStep(step);
    showForm();
  }} /> : null;
}
