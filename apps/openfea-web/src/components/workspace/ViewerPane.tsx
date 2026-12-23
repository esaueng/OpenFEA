import { lazy, Suspense, useMemo, type ReactNode } from "react";
import { isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Study } from "@openfea/schema";
import { worstElementOverlayGeometry } from "../../meshQualityOverlay";
import { isStructuralStudy } from "../../safetyFactorBasis";
import { meshArtifacts } from "../../state/derived";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import { studyOf, type WorkspaceState } from "../../state/workspaceState";
import { WorkspaceNoticeBanner } from "../panels/PanelChrome";
import { ResultBar } from "./ResultBar";

const lazyCadViewerImport = () => import("../CadViewer").then((module) => ({ default: module.CadViewer }));
const CadViewer = lazy(lazyCadViewerImport);
// Viewer-only (three.js); loaded with the first "Show worst elements" toggle.
const WorstElementsOverlay = lazy(() => import("../viewer/WorstElementsOverlay"));

type ViewerProps = Parameters<typeof CadViewer>[0];

/** The 3D view with the notice that floats over it. */
export function ViewerPane({ displayModel, study }: { displayModel: DisplayModel; study: Study }) {
  const workspace = useWorkspace();
  const selectData = useMemo(() => viewerData(workspace), [workspace]);
  const data = useWorkspaceState(selectData, shallowEqual);
  const handlers = useMemo(() => viewerHandlers(workspace), [workspace]);
  return (
    // The notice floats over the viewer's top-right corner rather than heading the
    // side panel, so showing or dismissing it never shifts the panel's controls.
    <div className="viewer-pane">
      <ResultBar />
      <div className="viewer-column">
        <WorkspaceNoticeOverlay />
        <Suspense fallback={(
          <section className="viewer-shell viewer-loading" aria-label="3D CAD viewer loading">
            <div className="viewer-import-card" role="status" aria-live="polite">
              <span className="viewer-import-spinner" aria-hidden="true" />
              <strong>Preparing the 3D view…</strong>
              <small>Loading the viewer. The model appears as soon as it is ready.</small>
            </div>
          </section>
        )}>
          <CadViewer {...data} {...handlers} displayModel={displayModel} meshSummary={data.meshSummary ?? study.meshSettings.summary} meshPreviewOverlay={useWorstElementsOverlay(study)} />
        </Suspense>
      </div>
    </div>
  );
}

function viewerData({ select, playback: player }: Workspace) {
  return (state: WorkspaceState) => {
    const { viewer, navigation, drafts, selection, playback, exports } = state;
    const data = select.resultData(state);
    const packed = playback.cache.status === "ready" ? playback.cache.cache.packed ?? null : null;
    return {
      importingModelFilename: state.imports.active?.filename,
      activeStep: navigation.activeStep,
      selectedFaceId: selection.primaryFaceId,
      additionalSelectedFaceIds: select.additionalFaceIds(state),
      payloadObjectSelectionMode: navigation.activeStep === "loads" && drafts.loadType === "gravity",
      holeWallPicking: select.holeWallPicking(state),
      selectedPayloadObject: selection.payloadObject,
      faceCard: exports.capturing ? null : selection.card,
      highlightedBodyId: navigation.activeStep === "material" ? viewer.highlightedBodyId : null,
      viewMode: select.drawnView(state),
      resultsEligible: select.resultDisplayEligible(state),
      resultMode: viewer.resultMode,
      stressComponent: viewer.stressComponent,
      showDeformed: viewer.showDeformed,
      resultPlaybackPlaying: playback.playing,
      // The boundary figure hides the dimension overlay: its lines and labels
      // sit outside the model and would make the report camera zoom far out.
      // They answer whether the part has its real size.
      showDimensions: viewer.captureViewMode === "model" ? false : viewer.showDimensions || state.imports.sizeQuestion !== null,
      stressExaggeration: viewer.stressExaggeration,
      deformationScaleMode: viewer.deformationScaleMode,
      showElementEdges: viewer.showElementEdges,
      resultVolumeField: select.sectionContours(state)?.field,
      sectionNote: select.sectionContours(state)?.note,
      resultFields: select.visibleFields(state),
      resultColorScale: select.colorScale(state).scale,
      colorScaleControl: select.colorScale(state).control,
      singleKeys: state.preferences.singleKeyShortcuts,
      sectionPlane: viewer.sectionPlane,
      resultProbes: viewer.probes as ViewerProps["resultProbes"],
      surfaceMesh: data?.surfaceMesh,
      meshPreviewSurface: select.meshPreviewSurface(state),
      captureBusy: exports.capturing,
      resultPeaks: select.resultPeaks(state),
      resultPeakLocations: data && isStructuralResultSummary(data.summary) ? data.summary.peakLocations : undefined,
      resultMarks: exports.marks,
      safetyFactorBasis: isStructuralStudy(studyOf(state)) ? select.safetyFactorBasis(state) : undefined,
      assignedFaceTints: select.assignedFaceTints(state),
      resultPlaybackBufferCache: packed,
      resultPlaybackFrameController: playback.playing && packed ? player.frames : undefined,
      meshSummary: data?.solverMeshSummary ?? undefined,
      unitSystem: select.unitSystem(state),
      themeMode: state.preferences.themeMode,
      projectionMode: viewer.projectionMode,
      fitSignal: viewer.fitSignal,
      viewAxis: viewer.viewAxis,
      viewAxisSignal: viewer.viewAxisSignal,
      // The loads of the shown case. Where loads are set up, and in the report's figure of the set-up, all of them.
      loadMarkers: data?.fields.length && navigation.activeStep !== "loads" && viewer.captureViewMode !== "model" ? select.resultLoadMarkers(state) : select.loadMarkers(state),
      supportMarkers: select.supportMarkers(state),
      // Older results are of a part that was held in another way.
      freeBodies: exports.capturing || (select.drawnView(state) === "results" && select.resultsOutdatedBy(state)) ? undefined : select.movement(state)?.bodies,
      printLayerOrientation: select.printLayerOrientation(state)
    } satisfies Partial<ViewerProps>;
  };
}

function viewerHandlers({ viewer, selection, playback, exports }: Workspace) {
  return {
    onViewerMiss: selection.clearPicks,
    onSelectFace: selection.pickFace,
    onCloseFaceCard: selection.closeCard,
    onOpenEntry: selection.openEntry,
    onAddResultProbe: viewer.addProbe,
    onFitView: viewer.fitDefaultView,
    onToggleDimensions: viewer.toggleDimensions,
    onColorScaleChange: viewer.setColorScale,
    onScaleEnd: viewer.setScaleEnd,
    onShowMesh: (show) => viewer.setPlainView(show ? "mesh" : null),
    onSectionPlaneChange: (sectionPlane) => viewer.setViewer({ sectionPlane }),
    onProjectionModeChange: (projectionMode) => viewer.setViewer({ projectionMode }),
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

function useWorstElementsOverlay(study: Study): ReactNode {
  const shown = useWorkspaceState((state) => state.viewer.showWorstMeshElements);
  const model = meshArtifacts(study)?.actualCoreModel?.model;
  const worstElements = study.meshSettings.summary?.qualityMetrics?.worstElements;
  return useMemo(() => {
    if (!shown || !model || !worstElements?.length) return null;
    try {
      const geometry = worstElementOverlayGeometry(model, worstElements);
      return geometry ? <Suspense fallback={null}><WorstElementsOverlay geometry={geometry} /></Suspense> : null;
    } catch {
      return null;
    }
  }, [model, shown, worstElements]);
}

function WorkspaceNoticeOverlay() {
  const { select, dismissNotice, selection } = useWorkspace();
  const notice = useWorkspaceState(select.notice);
  const activeStep = useWorkspaceState((state) => state.navigation.activeStep);
  return notice ? <WorkspaceNoticeBanner notice={notice} activeStep={activeStep} onDismiss={() => dismissNotice(notice.key)} onGoToStep={selection.goToStep} /> : null;
}
