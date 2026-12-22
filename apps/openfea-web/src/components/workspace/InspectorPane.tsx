import { useMemo } from "react";
import type { DisplayModel, Project, Study } from "@openfea/schema";
import { bodyIdForFace } from "../../modelBodies";
import { isStructuralStudy } from "../../safetyFactorBasis";
import { finerMeshSizing } from "../../state/meshCommands";
import { playbackCacheLabel } from "../../state/playbackController";
import { namedSelectionManager } from "../../state/selectionActions";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import { isSolverRunning, sessionOf, studyOf, type WorkspaceState } from "../../state/workspaceState";
import { RightPanel, type RightPanelProps } from "../RightPanel";
import type { NamedSelectionManagerActions } from "../panels/NamedSelectionsDialog";

type Handler = (...args: never[]) => unknown;
type HandlerKeys = { [Key in keyof RightPanelProps]-?: NonNullable<RightPanelProps[Key]> extends Handler ? Key : never }[keyof RightPanelProps];
type PanelHandlers = Pick<RightPanelProps, HandlerKeys>;
type PanelData = Omit<RightPanelProps, HandlerKeys | "namedSelectionManager">;

/** The side panel of the open step. It renders again only when something it shows changes. */
export function InspectorPane({ project, displayModel, study }: { project: Project; displayModel: DisplayModel; study: Study }) {
  const workspace = useWorkspace();
  const selectData = useMemo(() => panelData(workspace), [workspace]);
  const data = useWorkspaceState(selectData, shallowEqual);
  const handlers = useMemo(() => panelHandlers(workspace), [workspace]);
  return <RightPanel {...data} {...handlers} project={project} displayModel={displayModel} study={study} namedSelectionManager={useNamedSelectionManager(displayModel)} />;
}

function useNamedSelectionManager(displayModel: DisplayModel): NamedSelectionManagerActions {
  const { selection, select } = useWorkspace();
  const boundSelectionId = useWorkspaceState((state) => state.selection.namedSelectionId);
  const workingFaceIds = useWorkspaceState(select.workingFaceIds, shallowEqual);
  return useMemo(
    () => namedSelectionManager(boundSelectionId, new Map(displayModel.faces.map((face) => [face.id, face.label])), workingFaceIds, selection),
    [boundSelectionId, displayModel.faces, selection, workingFaceIds]
  );
}

function panelData({ select }: Workspace): (state: WorkspaceState) => Omit<PanelData, "project" | "displayModel" | "study"> {
  return (state) => {
    const { navigation, viewer, drafts, exports, selection, playback, run, mesh } = state;
    const eligible = select.resultDisplayEligible(state);
    const outdated = Boolean(select.resultsOutdatedBy(state));
    const { scale, control } = select.colorScale(state);
    const data = select.resultData(state);
    return {
      activeStep: navigation.activeStep,
      openEntryId: navigation.openEntry?.id ?? null,
      next: select.next(state),
      selectedFace: select.selectedFace(state),
      viewMode: viewer.viewMode,
      resultMode: viewer.resultMode,
      selectedModeIndex: viewer.modeIndex,
      stressComponent: viewer.stressComponent,
      showDeformed: viewer.showDeformed,
      showDimensions: viewer.showDimensions,
      sectionPlane: viewer.sectionPlane,
      stressExaggeration: viewer.stressExaggeration,
      deformationScaleMode: viewer.deformationScaleMode,
      automaticDeformationFactor: select.automaticDeformationFactor(state),
      showElementEdges: viewer.showElementEdges,
      resultSummary: eligible ? select.resultSummaryForUi(state) : null,
      resultFields: eligible ? select.resultFieldsForUi(state) : NO_FIELDS,
      resultsOutdated: outdated,
      resultControlsBusy: exports.capturing,
      safetyFactorBasis: isStructuralStudy(studyOf(state)) ? select.safetyFactorBasis(state) : undefined,
      resultColorScale: scale,
      resultColorScaleControl: control,
      resultVariants: data?.variantRefs,
      activeResultVariantId: data?.activeVariantId,
      resultProbes: select.resolvedProbes(state),
      resultProbeLimitReached: viewer.probeLimitReached,
      runProgress: select.runProgress(state),
      runError: select.runError(state),
      runTiming: run.timing,
      solveElapsedMs: sessionOf(state)?.elapsedMs ?? null,
      reportBusy: exports.report.busy,
      reportError: exports.report.error,
      reportDisabled: isSolverRunning(state) || mesh.convergence !== null || outdated,
      pngExportBusy: exports.png.busy,
      pngExportError: exports.png.error,
      htmlExportBusy: exports.html.busy,
      htmlExportError: exports.html.error,
      dataExportBusy: exports.data.busy,
      dataExportError: exports.data.error,
      sampleModel: drafts.sampleModel,
      sampleAnalysisType: drafts.sampleAnalysisType,
      draftLoadType: drafts.loadType,
      draftLoadValue: drafts.loadValue,
      draftSupportTemperature: drafts.supportTemperature,
      draftLoadDirection: drafts.loadDirection,
      selectedLoadPoint: selection.loadPoint,
      selectedPayloadObject: selection.payloadObject,
      additionalSelectionRefs: selection.extraRefs,
      connectionPair: drafts.connectionPair,
      isRepairingModel: state.imports.repairing,
      modelBodies: viewer.modelBodies,
      selectedBodyId: bodyIdForFace(viewer.modelBodies, selection.primaryFaceId) ?? null,
      meshPhaseProgress: mesh.active?.progress ?? null,
      showWorstMeshElements: viewer.showWorstMeshElements,
      meshError: select.meshError(state),
      convergenceBusy: mesh.convergence !== null,
      convergenceProgress: mesh.convergence?.progress ?? "",
      canCancelSimulation: isSolverRunning(state),
      canRunSimulation: select.canRun(state),
      missingRunItems: select.missingRunItems(state),
      runReadiness: select.readiness(state),
      naturalFrequencies: select.naturalFrequencies(state),
      resultFrameIndex: playback.frameIndex,
      resultFramePosition: select.visualFramePosition(state),
      resultFrameOrdinalPosition: select.visualOrdinalPosition(state),
      resultPlaybackPlaying: playback.playing,
      resultPlaybackFps: playback.fps,
      resultPlaybackReverseLoop: playback.reverseLoop,
      resultPlaybackCacheLabel: playbackCacheLabel(playback.cache)
    };
  };
}

const NO_FIELDS: NonNullable<RightPanelProps["resultFields"]> = [];

function panelHandlers({ store, documents, selection, viewer, runs, meshes, playback, exports, projects }: Workspace): Omit<PanelHandlers, "registerBeforeNext" | "onSampleModelChange" | "onSampleAnalysisTypeChange"> {
  return {
    onStepSelect: selection.goToStep,
    onEntryClosed: selection.closeEntry,
    onToggleAdditionalSelectionRef: selection.toggleAdditionalRef,

    onAssignMaterial: documents.assignMaterial,
    onSaveCustomMaterial: documents.saveCustomMaterial,
    onDeleteCustomMaterial: documents.deleteCustomMaterial,
    onSafetyFactorBasisChange: documents.setSafetyFactorBasis,
    onAddSupport: documents.addSupport,
    onUpdateSupport: documents.updateSupport,
    onRemoveSupport: documents.removeSupport,
    onAddLoad: documents.addLoad,
    onUpdateLoad: documents.updateLoad,
    onRemoveLoad: documents.removeLoad,
    onLoadCasesChange: documents.setLoadCases,
    onConnectionsChange: documents.setConnections,
    onConnectionPairChange: selection.setConnectionPair,
    onConnectTouchingFaces: documents.connectTouchingFaces,
    onMeshSizingChange: documents.setMeshSizing,
    onQualityRemedy: (remedy) => {
      if (remedy === "convergence_check") return selection.goToStep("mesh");
      const study = studyOf(store.getState());
      const finer = study && finerMeshSizing(study.meshSettings);
      if (!finer) return selection.goToStep("mesh");
      documents.setMeshSizing(finer);
      void runs.start();
    },
    onMeshLocalSizingChange: documents.setMeshLocalSizing,
    onUpdateSolverSettings: documents.updateSolverSettings,
    onChangeStudyType: documents.createStudyFromActive,
    onResetModelOrientation: documents.resetModelOrientation,

    onDraftLoadTypeChange: (loadType) => viewer.setDraft({ loadType }),
    onDraftLoadValueChange: (loadValue) => viewer.setDraft({ loadValue }),
    onDraftLoadDirectionChange: (loadDirection) => viewer.setDraft({ loadDirection }),
    onDraftSupportTemperatureChange: (supportTemperature) => viewer.setDraft({ supportTemperature }),
    onDraftPayloadPreviewChange: (payloadPreview) => viewer.setDraft({ payloadPreview }),
    onPreviewLoadEdit: (loadEdit) => viewer.setDraft({ loadEdit }),
    onPreviewPrintLayerOrientation: (printLayerOrientation) => viewer.setDraft({ printLayerOrientation }),

    onFitView: viewer.fitDefaultView,
    onRotateModel: viewer.viewAlong,
    onViewModeChange: (viewMode) => viewer.setViewer({ viewMode }),
    onResultModeChange: (resultMode) => viewer.setViewer({ resultMode }),
    onStressComponentChange: (stressComponent) => viewer.setViewer({ stressComponent }),
    onSectionPlaneChange: (sectionPlane) => viewer.setViewer({ sectionPlane }),
    onStressExaggerationChange: (stressExaggeration) => viewer.setViewer({ stressExaggeration }),
    onDeformationScaleModeChange: (deformationScaleMode) => viewer.setViewer({ deformationScaleMode }),
    onShowElementEdgesChange: (showElementEdges) => viewer.setViewer({ showElementEdges }),
    onHighlightBody: (highlightedBodyId) => viewer.setViewer({ highlightedBodyId }),
    onShowWorstMeshElementsChange: (showWorstMeshElements) => viewer.setViewer({ showWorstMeshElements }),
    onSelectedModeIndexChange: viewer.selectMode,
    onToggleDeformed: viewer.toggleDeformed,
    onToggleDimensions: viewer.toggleDimensions,
    onResultColorScaleSettingChange: viewer.setColorScale,
    onRemoveResultProbe: viewer.removeProbe,
    onClearResultProbes: viewer.clearProbes,

    onGenerateMesh: (preset) => void meshes.generate(preset),
    onCancelMesh: meshes.cancel,
    onRunMeshConvergence: (caseId, probe) => void meshes.runConvergence(caseId, probe),
    onCancelMeshConvergence: meshes.cancelConvergence,
    onResultVariantChange: runs.showVariant,

    onResultFrameChange: playback.showFrame,
    onResultPlaybackToggle: playback.toggle,
    onResultPlaybackFpsChange: playback.setFps,
    onResultPlaybackReverseLoopChange: playback.setReverseLoop,

    onGenerateReport: exports.generateReport,
    onExportResultPng: exports.exportPng,
    onExportResultHtml: exports.exportHtml,
    onExportResultData: exports.exportData,

    onSaveProject: projects.saveToFile,
    onLoadSample: (sample, analysisType) => void projects.loadSample(sample, analysisType),
    onUploadModel: projects.uploadModel,
    onRepairModel: () => void projects.repairModel()
  };
}
