/* Shared RightPanel contracts: props, step constants, and tiny shared helpers.
   Panels import from here; they never import each other. */
import { useEffect, useLayoutEffect } from "react";

import type { CustomMaterial, DisplayFace, DisplayModel, MeshConnection, MeshLocalSize, MeshSummary, Project, ResultField, ResultSummary, RunVariantRef, SafetyFactorBasis, Study, StudyGoal, SupportedStudyType } from "@openfea/schema";
import type { ResolvedSafetyFactorBasis } from "../../safetyFactorBasis";

import type { ConnectionType } from "@openfea/study-core";
import type { ConnectionPair } from "../../connections";
import type { ModelBody } from "../../modelBodies";

import type { OpenEdits } from "../../state/openEdits";
import type { StepId } from "../../state/steps";
import type { DraftState, SetupState, SheetTab, ViewerState } from "../../state/workspaceState";
import type { EntryActions } from "../../state/entryActions";
import type { EntryRef, EntryType } from "../../state/entryCommands";
import type { EntryKind } from "../../state/outline";
import { type ResolvedResultProbe } from "../../resultSelection";
import { type SampleAnalysisType, type SampleModelId } from "../../lib/api";
import type { WasmMeshPhaseProgress } from "../../lib/wasmMeshing";
import type { AnswerPlace, OpenPointId } from "../../state/answer";
import type { StudyAnswer } from "../../state/answerRule";
import type { AnswerButton } from "../../state/answerActions";
import type { MeshCheck } from "../../state/meshCheck";
import type { Gap } from "../../state/gaps";
import type { MeshSizing } from "../../state/meshCommands";
import type { NaturalFrequencies } from "../../state/naturalFrequencies";
import type { SolverSettingsPatch } from "../../state/solverSettings";


export const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface RightPanelProps {
  activeStep: StepId;
  project: Project;
  displayModel: DisplayModel;
  study: Study;
  selectedFace: DisplayFace | null;
  meshShown: boolean;
  selectedModeIndex?: number;
  resultSummary: ResultSummary | null;
  resultFields?: ResultField[];
  /** The mesh that the shown result was solved on. */
  solverMeshSummary?: MeshSummary;
  /** What the safety factor in `resultSummary`/`resultFields` divides by (plan 036 R3.4); yield when absent. */
  safetyFactorBasis?: ResolvedSafetyFactorBasis;
  /** Stores a new basis on the study; results re-base without a re-run. */
  onSafetyFactorBasisChange?: (basis: SafetyFactorBasis) => void;
  /** What the last run says of the goal. */
  answer?: StudyAnswer | null;
  /** What the answer offers and the strip has no room for. */
  answerActions?: readonly AnswerButton[];
  /** Whether the movement that is entered next takes the place of the strain. */
  judgesByMovement?: boolean;
  /** What keeps the study from running, and what the faces of the part say about its setup. */
  gaps?: readonly Gap[];
  setup?: Pick<SetupState, "isChecking" | "findings">;
  onAnswerAction?: (action: AnswerButton["action"]) => void;
  onGoalChange?: (goal: StudyGoal) => void;
  onShowPlace?: (place: AnswerPlace) => void;
  onAcceptPoint?: (point: OpenPointId, reason: string, judgedFromMm?: number) => boolean;
  onWithdrawAcceptance?: () => void;
  resultProbes?: ResolvedResultProbe[];
  resultProbeLimitReached?: boolean;
  onRemoveResultProbe?: (probeId: string) => void;
  onClearResultProbes?: () => void;
  resultVariants?: RunVariantRef[];
  activeResultVariantId?: string;
  runProgress: number;
  meshError?: string | null;
  /** Why the part cannot be meshed yet. */
  meshObstacle?: string | null;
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
  /** The support or load whose form is open. */
  openEntry: EntryRef | null;
  onOpenEntry: (kind: EntryKind, entryId: string) => void;
  /** Every change of a support or load. */
  entries: EntryActions;
  /** The load case that a new load goes into. */
  newLoadCase?: string;
  /** The type that waits for a face. */
  nextType: EntryType | null;
  /** The field that asks for the cursor, once. */
  entryCursor: DraftState["cursor"];
  /** The size of a load while its arrow is pulled. */
  pulled?: ViewerState["pulled"];
  /** Up to which size of the open load the goal is met. */
  holdsTo?: string | null;
  onEntryCursorTaken: () => void;
  /** The picked face was chosen for a finer mesh in the view. */
  finerMeshAsked: boolean;
  onFinerMeshMade: () => void;
  /** The faces picked for something new, and the name they were marked by. */
  pickedFaces: readonly DisplayFace[];
  pickedNameId: string | null;
  onPickFace: (face: DisplayFace) => void;
  onPickNamedSelection: (selectionId: string) => void;
  onRenameNamedSelection: (selectionId: string, name: string) => string | null;
  onDeleteNamedSelection: (selectionId: string) => void;
  onResetModelOrientation: () => void;
  onLoadSample: (sample?: SampleModelId, analysisType?: SampleAnalysisType) => void;
  onUploadModel: (file: File) => void;
  onRepairModel?: () => void;
  isRepairingModel?: boolean;
  onSampleModelChange?: (sample: SampleModelId) => void;
  onSampleAnalysisTypeChange?: (analysisType: SampleAnalysisType) => void;
  onShowMesh: (show: boolean) => void;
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
  onGenerateMesh: () => void;
  /** Sets the preset or a typed element size of the study (a mesh made at another size is discarded). */
  onMeshSizingChange?: (sizing: MeshSizing) => void;
  onConnectionsChange?: (connections: MeshConnection[]) => void;
  onConnectTouchingFaces?: (type: ConnectionType) => void;
  connectionPair?: ConnectionPair;
  onConnectionPairChange?: (pair: ConnectionPair) => void;
  /** The type of the next connection. */
  connectionType?: ConnectionType;
  onConnectionTypeChange?: (type: ConnectionType) => void;
  /** Plan 036 R2.2: replace the study's local element sizes per B-rep face (the stored mesh is discarded). */
  onMeshLocalSizingChange?: (localSizing: MeshLocalSize[]) => void;
  onCancelMesh?: () => void;
  meshPhaseProgress?: WasmMeshPhaseProgress | null;
  meshCheck?: MeshCheck | null;
  onRunMeshConvergence?: (caseId: string) => void;
  /** Stops a running convergence ladder (its in-flight mesh or solve worker); no record is saved. */
  onCancelMeshConvergence?: () => void;
  convergenceBusy?: boolean;
  /** A check of the answer goes on, between its solves too. */
  isCheckingAnswer?: boolean;
  convergenceProgress?: string;
  onUpdateSolverSettings?: (settings: SolverSettingsPatch) => void;
  onChangeStudyType?: (type: SupportedStudyType) => void;
  canCancelSimulation?: boolean;
  /** A run of this study is on; a run of another study would not open its results here. */
  resultsPending?: boolean;
  /** Where the part resonates, when a loaded result knows; the solver settings size steps and sweeps by it. */
  naturalFrequencies?: NaturalFrequencies | null;
  /** True when the study changed after the shown results were computed; the verdict and headline read as outdated. */
  resultsOutdated?: boolean;
  /** Which run the figures are of, where that is not the one the user expects. */
  resultsNote?: string;
  /** Where fields register what the study does not have yet, so that it is stored before anything else happens. */
  openEdits?: Pick<OpenEdits, "register" | "leave">;
  onStepSelect: (step: StepId) => void;
  /** Opens a table of the sheet under the part. */
  onOpenSheet?: (tab: SheetTab) => void;
}

export const EMPTY_PARAMETERS: Record<string, unknown> = {};
export type { SolverSettingsPatch };

