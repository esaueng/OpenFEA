import { useMemo } from "react";
import type { DisplayModel, Project, Study } from "@openfea/schema";
import { bodyIdForFace } from "../../modelBodies";
import { LYING_PHONE_QUERY, ONE_COLUMN_QUERY, PHONE_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { isStructuralStudy } from "../../safetyFactorBasis";
import { doAnswerAction, showPlace } from "../../state/answerActions";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import { isSolverRunning, sessionOf, studyOf, type WorkspaceState } from "../../state/workspaceState";
import { RightPanel, type RightPanelProps } from "../RightPanel";
import { SectionControls } from "./SectionControls";

type Handler = (...args: never[]) => unknown;
type HandlerKeys = { [Key in keyof RightPanelProps]-?: NonNullable<RightPanelProps[Key]> extends Handler ? Key : never }[keyof RightPanelProps];
type PanelHandlers = Pick<RightPanelProps, HandlerKeys>;
type PanelData = Omit<RightPanelProps, HandlerKeys | "entries" | "openEdits">;

/** The side panel of the open step. It renders again only when something it shows changes. */
export function InspectorPane({ project, displayModel, study }: { project: Project; displayModel: DisplayModel; study: Study }) {
  const workspace = useWorkspace();
  const inPhoneFrame = useMediaQuery(ONE_COLUMN_QUERY);
  const isPhone = useMediaQuery(PHONE_QUERY);
  // A lying phone does not fold its sheet, so the same state can show the form there and not when it is upright.
  const isLying = useMediaQuery(LYING_PHONE_QUERY);
  const selectData = useMemo(() => panelData(workspace, inPhoneFrame, isPhone), [workspace, inPhoneFrame, isPhone, isLying]);
  const data = useWorkspaceState(selectData, shallowEqual);
  const handlers = useMemo(() => panelHandlers(workspace), [workspace]);
  return <RightPanel {...data} {...handlers} project={project} displayModel={displayModel} study={study} entries={workspace.entries} openEdits={workspace.edits}>{isPhone ? <SectionControls /> : null}</RightPanel>;
}

function panelData({ select }: Workspace, inPhoneFrame: boolean, isPhone: boolean): (state: WorkspaceState) => Omit<PanelData, "project" | "displayModel" | "study"> {
  return (state) => {
    const { navigation, viewer, drafts, exports, selection, mesh } = state;
    const isCovered = inPhoneFrame && select.shownStep(state) === null;
    const eligible = select.resultDisplayEligible(state);
    const outdated = Boolean(select.resultsOutdatedBy(state));
    const data = select.resultData(state);
    return {
      activeStep: navigation.activeStep,
      openEntry: navigation.openEntry,
      selectedFace: select.selectedFace(state),
      meshShown: select.viewMode(state) === "mesh",
      selectedModeIndex: viewer.modeIndex,
      resultSummary: eligible ? select.resultSummaryForUi(state) : null,
      solverMeshSummary: data?.solverMeshSummary ?? undefined,
      resultFields: eligible ? select.resultFieldsForUi(state) : NO_FIELDS,
      resultsOutdated: outdated,
      resultsNote: olderRunNote(state, outdated),
      answer: select.answer(state),
      answerActions: inPhoneFrame ? select.phonePanelActions(state) : select.panelActions(state),
      judgesByMovement: drafts.judgesByMovement,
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
      newLoadCase: select.newLoadCase(state)?.name,
      nextType: drafts.nextType,
      pulled: state.viewer.pulled,
      holdsTo: select.holdsToText(state),
      // A field that is covered cannot take it yet, and a phone has no box at the arrow.
      entryCursor: isCovered ? null : isPhone && drafts.cursor ? "form" : drafts.cursor,
      finerMeshAsked: drafts.finerFaceId !== null,
      pickedFaces: select.workingFaces(state),
      pickedNameId: selection.namedSelectionId,
      connectionPair: drafts.connectionPair,
      connectionType: drafts.connectionType,
      isRepairingModel: state.imports.repairing,
      modelBodies: viewer.modelBodies,
      selectedBodyId: bodyIdForFace(viewer.modelBodies, selection.primaryFaceId) ?? null,
      meshPhaseProgress: mesh.active?.progress ?? null,
      meshCheck: select.meshCheck(state),
      meshError: select.meshError(state),
      meshObstacle: select.meshObstacle(state),
      convergenceBusy: mesh.convergence !== null,
      convergenceProgress: mesh.convergence?.progress ?? "",
      canCancelSimulation: isSolverRunning(state),
      resultsPending: state.run.active?.studyId === state.document.activeStudyId,
      naturalFrequencies: select.naturalFrequencies(state)
    };
  };
}

export function olderRunNote({ run, document: { activeStudyId } }: WorkspaceState, isOutdated: boolean): string | undefined {
  if (run.active && run.active.studyId === activeStudyId) return "These are the figures of the run before. The new ones replace them when it is done.";
  if (run.stoppedStudyId && run.stoppedStudyId === activeStudyId) return "These are the figures of the run before the stopped one.";
  return isOutdated ? "These are the figures of the run before the change." : undefined;
}

const NO_FIELDS: NonNullable<RightPanelProps["resultFields"]> = [];

function panelHandlers(workspace: Workspace): Omit<PanelHandlers, "onSampleModelChange" | "onSampleAnalysisTypeChange"> {
  const { documents, selection, viewer, meshes, exports, projects } = workspace;
  /** What was asked for first is made on the face that is chosen in its list. */
  function pickForNext(pick: () => void): void {
    pick();
    const { nextType } = workspace.store.getState().drafts;
    if (nextType) workspace.entries.add(nextType);
  }
  return {
    onStepSelect: selection.goToStep,
    onOpenSheet: workspace.openSheet,
    onOpenEntry: selection.openEntry,
    onEntryCursorTaken: () => viewer.setDraft({ cursor: null }),
    onFinerMeshMade: () => viewer.setDraft({ finerFaceId: null }),
    onPickFace: (face) => pickForNext(() => selection.pickFace(face)),
    onPickNamedSelection: (selectionId) => pickForNext(() => selection.useNamedSelection(selectionId)),
    onRenameNamedSelection: selection.renameNamedSelection,
    onDeleteNamedSelection: selection.deleteNamedSelection,

    onAssignMaterial: documents.assignMaterial,
    onSaveCustomMaterial: documents.saveCustomMaterial,
    onDeleteCustomMaterial: documents.deleteCustomMaterial,
    onSafetyFactorBasisChange: documents.setSafetyFactorBasis,
    onGoalChange: documents.setGoal,
    onAcceptPoint: documents.acceptPoint,
    onWithdrawAcceptance: documents.withdrawAcceptance,
    onAnswerAction: (action) => doAnswerAction(workspace, action),
    onShowPlace: (place) => void showPlace(workspace, place),
    onConnectionsChange: documents.setConnections,
    onConnectionPairChange: selection.setConnectionPair,
    onConnectionTypeChange: (connectionType) => viewer.setDraft({ connectionType }),
    onConnectTouchingFaces: documents.connectTouchingFaces,
    onMeshSizingChange: documents.setMeshSizing,
    onMeshLocalSizingChange: documents.setMeshLocalSizing,
    onUpdateSolverSettings: documents.updateSolverSettings,
    onChangeStudyType: documents.createStudyFromActive,
    onResetModelOrientation: documents.resetModelOrientation,

    onPreviewPrintLayerOrientation: (printLayerOrientation) => viewer.setDraft({ printLayerOrientation }),

    onShowMesh: (show) => viewer.setPlainView(show ? "mesh" : null),
    onHighlightBody: (highlightedBodyId) => viewer.setViewer({ highlightedBodyId }),
    onRemoveResultProbe: viewer.removeProbe,
    onClearResultProbes: viewer.clearProbes,

    onGenerateMesh: () => void meshes.generate(),
    onCancelMesh: meshes.cancel,
    onRunMeshConvergence: (caseId) => void meshes.runConvergence(caseId),
    onCancelMeshConvergence: meshes.cancelConvergence,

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
