/* Shared RightPanel contracts: props, step constants, and tiny shared helpers.
   Panels import from here; they never import each other. */
import { useEffect, useLayoutEffect } from "react";

import type { Constraint, CustomMaterial, DisplayFace, DisplayModel, Load, LoadCase, LoadCombination, MeshConnection, MeshLocalSize, Project, ResultField, ResultSummary, RunTimingEstimate, RunVariantRef, SafetyFactorBasis, Study, SupportedLoadType, SupportedStudyType } from "@openfea/schema";
import type { DeformationScaleMode } from "../../resultDeformation";
import type { ResolvedSafetyFactorBasis } from "../../safetyFactorBasis";

import type { ConnectionType } from "@openfea/study-core";
import type { ConnectionPair } from "../../connections";
import type { ModelBody } from "../../modelBodies";
import type { RunReadinessItem } from "../../runReadiness";

import type { OpenEdits } from "../../state/openEdits";
import type { StepId } from "../../state/steps";
import type { NextSection } from "../../state/outline";
import type { SupportOptions } from "../../supportEntries";
import { type LoadApplicationPoint, type LoadDirectionChoice, type LoadType, type PayloadLoadMetadata } from "../../loadPreview";
import { type PayloadObjectSelection, type ResultMode, type SectionPlaneState, type StressComponent, type ViewMode } from "../../workspaceViewTypes";
import { type ResolvedResultProbe } from "../../resultSelection";
import { type SampleAnalysisType, type SampleModelId } from "../../lib/api";
import type { WasmMeshPhaseProgress } from "../../lib/wasmMeshing";
import { type ConvergenceProbe } from "../../meshConvergence";
import type { QualityRemedy } from "../../resultQuality";
import type { MeshSizing } from "../../state/meshCommands";
import type { NamedSelectionManagerActions } from "./NamedSelectionsDialog";
import type { NaturalFrequencies } from "../../state/naturalFrequencies";
import type { SolverSettingsPatch } from "../../state/solverSettings";

import { type RotationAxis } from "../../modelOrientation";

import { type ResolvedResultColorScale, type ResultColorScaleSetting } from "../../resultColorScale";

export const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface RightPanelProps {
  activeStep: StepId;
  /** What the footer offers to do next. */
  next?: NextSection | null;
  project: Project;
  displayModel: DisplayModel;
  study: Study;
  selectedFace: DisplayFace | null;
  viewMode: ViewMode;
  resultMode: ResultMode;
  selectedModeIndex?: number;
  stressComponent?: StressComponent;
  showDeformed: boolean;
  showDimensions: boolean;
  sectionPlane?: SectionPlaneState;
  /** Amplitude of a drawn mode shape. */
  stressExaggeration: number;
  deformationScaleMode?: DeformationScaleMode;
  /** What the automatic scale enlarges the shape by, or null while no deformed shape is drawn. */
  automaticDeformationFactor?: number | null;
  showElementEdges?: boolean;
  resultSummary: ResultSummary | null;
  resultFields?: ResultField[];
  /** What the safety factor in `resultSummary`/`resultFields` divides by (plan 036 R3.4); yield when absent. */
  safetyFactorBasis?: ResolvedSafetyFactorBasis;
  /** Stores a new basis on the study; results re-base without a re-run. */
  onSafetyFactorBasisChange?: (basis: SafetyFactorBasis) => void;
  resultColorScale?: ResolvedResultColorScale;
  resultColorScaleControl?: {
    setting: ResultColorScaleSetting;
    automaticMin: number;
    automaticMax: number;
    displayMin: number;
    displayMax: number;
    units: string;
  };
  onResultColorScaleSettingChange?: (setting: ResultColorScaleSetting) => void;
  resultProbes?: ResolvedResultProbe[];
  resultProbeLimitReached?: boolean;
  onRemoveResultProbe?: (probeId: string) => void;
  onClearResultProbes?: () => void;
  resultVariants?: RunVariantRef[];
  activeResultVariantId?: string;
  onResultVariantChange?: (variantId: string) => void | Promise<void>;
  runProgress: number;
  runError?: string | null;
  meshError?: string | null;
  runTiming?: RunTimingEstimate | null;
  /** Wall time of the run that produced the current results, once it is no longer an estimate. */
  solveElapsedMs?: number | null;
  onGenerateReport?: (options?: { targetSafetyFactor?: number }) => Promise<void>;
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
   * Setting it opens that editor. `onEntryClosed` follows every close that did
   * not come from this prop (Save, Cancel, removal, another entry opened in the
   * panel), and should set it back to null so the same entry can open again.
   */
  openEntryId?: string | null;
  onEntryClosed?: () => void;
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
  onViewModeChange: (mode: ViewMode) => void;
  onResultModeChange: (mode: ResultMode) => void;
  onSelectedModeIndexChange?: (modeIndex: number) => void;
  onStressComponentChange?: (component: StressComponent) => void;
  onToggleDeformed: () => void;
  onToggleDimensions: () => void;
  onSectionPlaneChange?: (state: SectionPlaneState) => void;
  onStressExaggerationChange: (value: number) => void;
  onDeformationScaleModeChange?: (mode: DeformationScaleMode) => void;
  onShowElementEdgesChange?: (show: boolean) => void;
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
  /** Does what an open line of the result-quality card asks for. */
  onQualityRemedy?: (remedy: QualityRemedy) => void;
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
  canRunSimulation: boolean;
  missingRunItems: string[];
  runReadiness: RunReadinessItem[];
  /** Where the part resonates, when a loaded result knows; the solver settings size steps and sweeps by it. */
  naturalFrequencies?: NaturalFrequencies | null;
  /** True while report figures are captured through the viewer; result-mode controls hold (2026-09 review D15). */
  resultControlsBusy?: boolean;
  /** True when the study changed after the shown results were computed; the verdict and headline read as outdated. */
  resultsOutdated?: boolean;
  /** Where forms register what the study does not have yet, so that it is stored before anything else opens. */
  openEdits?: Pick<OpenEdits, "register" | "registerEditor" | "check" | "commit">;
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

export function stressComponentLabel(component: StressComponent): string {
  if (component === "principal_max") return "σ₁";
  if (component === "principal_min") return "σ₃";
  if (component === "max_shear") return "Max shear";
  return "Von Mises";
}

