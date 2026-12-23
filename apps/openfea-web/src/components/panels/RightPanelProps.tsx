/* Shared RightPanel contracts: props, step constants, and tiny shared helpers.
   Panels import from here; they never import each other. */
import { useEffect, useLayoutEffect } from "react";

import type { Constraint, CustomMaterial, DisplayFace, DisplayModel, Load, LoadCase, LoadCombination, MeshConnection, MeshLocalSize, Project, ResultField, ResultSummary, RunVariantRef, SafetyFactorBasis, Study, StudyGoal, SupportedLoadType, SupportedStudyType } from "@openfea/schema";
import type { ResolvedSafetyFactorBasis } from "../../safetyFactorBasis";

import type { ConnectionType } from "@openfea/study-core";
import type { ConnectionPair } from "../../connections";
import type { ModelBody } from "../../modelBodies";

import type { OpenEdits } from "../../state/openEdits";
import type { StepId } from "../../state/steps";
import type { DraftState, SetupState } from "../../state/workspaceState";
import type { EntryKind, NextSection } from "../../state/outline";
import type { SupportOptions } from "../../supportEntries";
import { type LoadApplicationPoint, type LoadDirectionChoice, type LoadType, type PayloadLoadMetadata } from "../../loadPreview";
import { type PayloadObjectSelection, type SectionPlaneState } from "../../workspaceViewTypes";
import { type ResolvedResultProbe } from "../../resultSelection";
import { type SampleAnalysisType, type SampleModelId } from "../../lib/api";
import type { WasmMeshPhaseProgress } from "../../lib/wasmMeshing";
import { type ConvergenceProbe } from "../../meshConvergence";
import type { Answer, AnswerPlace, OpenPointId } from "../../state/answer";
import type { AnswerButton } from "../../state/answerActions";
import type { Gap } from "../../state/gaps";
import type { MeshSizing } from "../../state/meshCommands";
import type { NamedSelectionManagerActions } from "./NamedSelectionsDialog";
import type { NaturalFrequencies } from "../../state/naturalFrequencies";
import type { SolverSettingsPatch } from "../../state/solverSettings";

import { type RotationAxis } from "../../modelOrientation";

export const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface RightPanelProps {
  activeStep: StepId;
  /** What the footer offers to do next. */
  next?: NextSection | null;
  project: Project;
  displayModel: DisplayModel;
  study: Study;
  selectedFace: DisplayFace | null;
  meshShown: boolean;
  selectedModeIndex?: number;
  showDimensions: boolean;
  sectionPlane?: SectionPlaneState;
  resultSummary: ResultSummary | null;
  resultFields?: ResultField[];
  /** What the safety factor in `resultSummary`/`resultFields` divides by (plan 036 R3.4); yield when absent. */
  safetyFactorBasis?: ResolvedSafetyFactorBasis;
  /** Stores a new basis on the study; results re-base without a re-run. */
  onSafetyFactorBasisChange?: (basis: SafetyFactorBasis) => void;
  /** What the last run says of the goal of a static stress study; null for the other analyses. */
  answer?: Answer | null;
  /** What the answer offers and the strip has no room for. */
  answerActions?: readonly AnswerButton[];
  /** What keeps the study from running, and what the faces of the part say about its setup. */
  gaps?: readonly Gap[];
  setup?: Pick<SetupState, "isChecking" | "findings">;
  onAnswerAction?: (action: AnswerButton["action"]) => void;
  onGoalChange?: (goal: StudyGoal) => void;
  onShowPlace?: (place: AnswerPlace) => void;
  onAcceptPoint?: (point: OpenPointId, reason: string) => void;
  onWithdrawAcceptance?: () => void;
  resultProbes?: ResolvedResultProbe[];
  resultProbeLimitReached?: boolean;
  onRemoveResultProbe?: (probeId: string) => void;
  onClearResultProbes?: () => void;
  resultVariants?: RunVariantRef[];
  activeResultVariantId?: string;
  runProgress: number;
  meshError?: string | null;
  /** Wall time of the run that produced the current results, once it is no longer an estimate. */
  solveElapsedMs?: number | null;
  onGenerateReport?: () => Promise<void>;
  /** Set by RightPanel on the last step: where Results puts its report and export actions. */
  footerSlot?: HTMLElement | null;
  onExportResultPng?: () => Promise<void>;
  onExportResultHtml?: () => Promise<void>;
  onExportResultData?: (format: "csv" | "vtu") => Promise<void>;
  onSaveProject?: () => Promise<void> | void;
  reportBusy?: boolean;
  reportError?: string | null;
  reportDisabled?: boolean;
  pngExportBusy?: boolean;
  pngExportError?: string | null;
  htmlExportBusy?: boolean;
  htmlExportError?: string | null;
  dataExportBusy?: "csv" | "vtu" | null;
  dataExportError?: string | null;
  sampleModel: SampleModelId;
  sampleAnalysisType?: SampleAnalysisType;
  draftLoadType: LoadType;
  draftLoadValue: number;
  /** Typed thermal boundary temperature (°C) shared with the viewer pick path. */
  draftSupportTemperature?: number;
  draftLoadDirection: LoadDirectionChoice;
  selectedLoadPoint: LoadApplicationPoint | null;
  selectedPayloadObject: PayloadObjectSelection | null;
  /**
   * The working selection's "Additional faces", lifted to the workspace so a
   * viewer Ctrl/Cmd-click and the panel checklist edit the same list (plan 036
   * R1.2). Without these props the panels keep their own checklist state.
   */
  additionalSelectionRefs?: readonly string[];
  onToggleAdditionalSelectionRef?: (selectionRef: string) => void;
  /**
   * The support or load whose editor is open in the Supports or Loads panel.
   * Setting it opens that editor, and a row of the panel asks for it with
   * `onOpenEntry`. `onEntryClosed` follows every close that did not come from
   * this prop (Save, Cancel, removal), and should set it back to null so the
   * same entry can open again.
   */
  openEntryId?: string | null;
  onOpenEntry?: (kind: EntryKind, entryId: string) => void;
  onEntryClosed?: () => void;
  /** The form the card of a face asked for. Its panel puts the cursor in it and reports that. */
  askedForm?: DraftState["askedForm"];
  onAskedFormOpened?: () => void;
  /** Named-selection manager actions; the panels show the manager only when supplied. */
  namedSelectionManager?: NamedSelectionManagerActions;
  onFitView: () => void;
  onRotateModel: (axis: RotationAxis) => void;
  onResetModelOrientation: () => void;
  onLoadSample: (sample?: SampleModelId, analysisType?: SampleAnalysisType) => void;
  onUploadModel: (file: File) => void;
  onRepairModel?: () => void;
  isRepairingModel?: boolean;
  onSampleModelChange?: (sample: SampleModelId) => void;
  onSampleAnalysisTypeChange?: (analysisType: SampleAnalysisType) => void;
  onShowMesh: (show: boolean) => void;
  onSelectedModeIndexChange?: (modeIndex: number) => void;
  onToggleDimensions: () => void;
  onSectionPlaneChange?: (state: SectionPlaneState) => void;
  /** `bodyId` scopes the assignment to one body of a multi-body model; omitted means the whole model. */
  onAssignMaterial: (materialId: string, parameters?: Record<string, unknown>, options?: { bodyId?: string }) => void;
  /** Solid bodies of a multi-body model; empty or one body keeps the single-material panel. */
  modelBodies?: ModelBody[];
  /** Body picked in the viewer, when the pick resolves to one. */
  selectedBodyId?: string | null;
  onHighlightBody?: (bodyId: string | null) => void;
  onSaveCustomMaterial?: (material: CustomMaterial) => void;
  onDeleteCustomMaterial?: (materialId: string) => void;
  /** null suppresses the preview while editing; undefined clears the preview so the assigned orientation shows again. */
  onPreviewPrintLayerOrientation?: (orientation: "x" | "y" | "z" | null | undefined) => void;
  onAddSupport: (selectionRef?: string, options?: SupportOptions, extras?: { selectionRefs?: string[] }) => void;
  /** `targetFace` moves the support to a newly picked face (2026-09 review D3). */
  onUpdateSupport: (support: Constraint, targetFace?: DisplayFace) => void;
  onRemoveSupport: (supportId: string) => void;
  onDraftLoadTypeChange: (type: LoadType) => void;
  onDraftLoadValueChange: (value: number) => void;
  onDraftSupportTemperatureChange?: (value: number) => void;
  onDraftLoadDirectionChange: (direction: LoadDirectionChoice) => void;
  onDraftPayloadPreviewChange?: (preview: { value: number; metadata: PayloadLoadMetadata } | null) => void;
  /** Returns the id of the new load, if one was added. */
  onAddLoad: (type: SupportedLoadType, value: number, selectionRef: string | undefined, direction: LoadDirectionChoice, payloadMetadata?: PayloadLoadMetadata) => string | undefined;
  /** `targetFace` moves the load to a newly picked face (2026-09 review D3). */
  onUpdateLoad: (load: Load, targetFace?: DisplayFace) => void;
  onPreviewLoadEdit: (load: Load | null) => void;
  onRemoveLoad: (loadId: string) => void;
  onLoadCasesChange?: (loadCases: LoadCase[], loadCombinations: LoadCombination[]) => void;
  onGenerateMesh: () => void;
  /** Sets the preset or a typed element size of the study (a mesh made at another size is discarded). */
  onMeshSizingChange?: (sizing: MeshSizing) => void;
  onConnectionsChange?: (connections: MeshConnection[]) => void;
  onConnectTouchingFaces?: (type: ConnectionType) => void;
  connectionPair?: ConnectionPair;
  onConnectionPairChange?: (pair: ConnectionPair) => void;
  /** Plan 036 R2.2: replace the study's local element sizes per B-rep face (the stored mesh is discarded). */
  onMeshLocalSizingChange?: (localSizing: MeshLocalSize[]) => void;
  onCancelMesh?: () => void;
  meshPhaseProgress?: WasmMeshPhaseProgress | null;
  /** Mesh view highlights the summary's worst elements (plan 036 R2.1). */
  showWorstMeshElements?: boolean;
  onShowWorstMeshElementsChange?: (show: boolean) => void;
  onRunMeshConvergence?: (caseId: string, probe?: ConvergenceProbe) => void;
  /** Stops a running convergence ladder (its in-flight mesh or solve worker); no record is saved. */
  onCancelMeshConvergence?: () => void;
  convergenceBusy?: boolean;
  convergenceProgress?: string;
  onUpdateSolverSettings?: (settings: SolverSettingsPatch) => void;
  onChangeStudyType?: (type: SupportedStudyType) => void;
  canCancelSimulation?: boolean;
  /** A run of this study is on; a run of another study would not open its results here. */
  resultsPending?: boolean;
  /** Where the part resonates, when a loaded result knows; the solver settings size steps and sweeps by it. */
  naturalFrequencies?: NaturalFrequencies | null;
  /** True while report figures are captured through the viewer; the mode lists hold (2026-09 review D15). */
  resultControlsBusy?: boolean;
  /** True when the study changed after the shown results were computed; the verdict and headline read as outdated. */
  resultsOutdated?: boolean;
  /** Where forms register what the study does not have yet, so that it is stored before anything else opens. */
  openEdits?: Pick<OpenEdits, "register" | "registerMove" | "check" | "commit">;
  resultFrameIndex?: number;
  resultFramePosition?: number;
  resultFrameOrdinalPosition?: number;
  onResultFrameChange?: (frameIndex: number) => void;
  resultPlaybackPlaying?: boolean;
  resultPlaybackFps?: number;
  resultPlaybackReverseLoop?: boolean;
  resultPlaybackCacheLabel?: string;
  onResultPlaybackToggle?: () => void;
  onResultPlaybackFpsChange?: (fps: number) => void;
  onResultPlaybackReverseLoopChange?: (enabled: boolean) => void;
  onStepSelect: (step: StepId) => void;
}

export const EMPTY_PARAMETERS: Record<string, unknown> = {};
export const noopDraftPayloadPreviewChange = () => undefined;
export type { SolverSettingsPatch };

