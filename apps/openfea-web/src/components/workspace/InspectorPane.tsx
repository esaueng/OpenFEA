import { useMemo } from "react";
import type { DisplayModel, Project, Study } from "@openfea/schema";
import { bodyIdForFace } from "../../modelBodies";
import { isStructuralStudy } from "../../safetyFactorBasis";
import { doAnswerAction, showPlace } from "../../state/answerActions";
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
type PanelData = Omit<RightPanelProps, HandlerKeys | "namedSelectionManager" | "openEdits">;

/** The side panel of the open step. It renders again only when something it shows changes. */
export function InspectorPane({ project, displayModel, study }: { project: Project; displayModel: DisplayModel; study: Study }) {
  const workspace = useWorkspace();
  const selectData = useMemo(() => panelData(workspace), [workspace]);
  const data = useWorkspaceState(selectData, shallowEqual);
  const handlers = useMemo(() => panelHandlers(workspace), [workspace]);
  return <RightPanel {...data} {...handlers} project={project} displayModel={displayModel} study={study} openEdits={workspace.edits} namedSelectionManager={useNamedSelectionManager(displayModel)} />;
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
    const data = select.resultData(state);
    return {
      activeStep: navigation.activeStep,
      openEntryId: navigation.openEntry?.id ?? null,
      next: select.next(state),
      selectedFace: select.selectedFace(state),
      meshShown: select.viewMode(state) === "mesh",
      selectedModeIndex: viewer.modeIndex,
      showDimensions: viewer.showDimensions,
      sectionPlane: viewer.sectionPlane,
      resultSummary: eligible ? select.resultSummaryForUi(state) : null,
      resultFields: eligible ? select.resultFieldsForUi(state) : NO_FIELDS,
      resultsOutdated: outdated,
      resultControlsBusy: exports.capturing,
      answer: select.answer(state),
      answerActions: select.panelActions(state),
      gaps: select.gaps(state),
      setup: state.setup,
      safetyFactorBasis: isStructuralStudy(studyOf(state)) ? select.safetyFactorBasis(state) : undefined,
      resultVariants: data?.variantRefs,
      activeResultVariantId: data?.activeVariantId,
      resultProbes: select.resolvedProbes(state),
      resultProbeLimitReached: viewer.probeLimitReached,
      runProgress: select.runProgress(state),
      solveElapsedMs: sessionOf(state)?.elapsedMs ?? null,
      reportBusy: exports.report.busy,
      reportError: exports.report.error,
      reportDisabled: select.reportDisabled(state),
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
      askedForm: drafts.askedForm,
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
      resultsPending: state.run.active?.studyId === state.document.activeStudyId,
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

function panelHandlers(workspace: Workspace): Omit<PanelHandlers, "onSampleModelChange" | "onSampleAnalysisTypeChange"> {
  const { documents, selection, viewer, meshes, playback, exports, projects } = workspace;
  return {
    onStepSelect: selection.goToStep,
    onOpenEntry: selection.openEntry,
    onEntryClosed: selection.closeEntry,
    onAskedFormOpened: () => viewer.setDraft({ askedForm: null }),
    onToggleAdditionalSelectionRef: selection.toggleAdditionalRef,

    onAssignMaterial: documents.assignMaterial,
    onSaveCustomMaterial: documents.saveCustomMaterial,
    onDeleteCustomMaterial: documents.deleteCustomMaterial,
    onSafetyFactorBasisChange: documents.setSafetyFactorBasis,
    onGoalChange: documents.setGoal,
    onAcceptPoint: documents.acceptPoint,
    onWithdrawAcceptance: documents.withdrawAcceptance,
    onAnswerAction: (action) => doAnswerAction(workspace, action),
    onShowPlace: (place) => void showPlace(workspace, place),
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
    onShowMesh: (show) => viewer.setPlainView(show ? "mesh" : null),
    onSectionPlaneChange: (sectionPlane) => viewer.setViewer({ sectionPlane }),
    onHighlightBody: (highlightedBodyId) => viewer.setViewer({ highlightedBodyId }),
    onShowWorstMeshElementsChange: (showWorstMeshElements) => viewer.setViewer({ showWorstMeshElements }),
    onSelectedModeIndexChange: viewer.selectMode,
    onToggleDimensions: viewer.toggleDimensions,
    onRemoveResultProbe: viewer.removeProbe,
    onClearResultProbes: viewer.clearProbes,

    onGenerateMesh: () => void meshes.generate(),
    onCancelMesh: meshes.cancel,
    onRunMeshConvergence: (caseId, probe) => void meshes.runConvergence(caseId, probe),
    onCancelMeshConvergence: meshes.cancelConvergence,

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
