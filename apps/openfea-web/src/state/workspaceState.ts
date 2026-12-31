import { isModeShapeResultSummary } from "@openfea/schema";
import type { DisplayModel, ResultRenderBounds, RunTimingEstimate, Study } from "@openfea/schema";
import { loadColumns, type ConnectionType } from "@openfea/study-core";
import type { WorkspaceLogEntry } from "../runLog";
import type { WorkingFaceSelection } from "../components/viewer/selection";
import type { CloudBackupPreference } from "../cloudBackup";
import { LOW_PHONE_QUERY, LYING_PHONE_QUERY, matchesMedia, ONE_COLUMN_QUERY } from "../hooks/useMediaQuery";
import { EMPTY_CONNECTION_PAIR, type ConnectionPair } from "../connections";
import type { LiveRefusal } from "../workers/liveProtocol";
import type { SampleAnalysisType, SampleModelId } from "../lib/api";
import type { WasmMeshPhaseProgress } from "../lib/wasmMeshing";
import type { ModelBody } from "../modelBodies";
import type { MovementNote, SetupFindings } from "../setupFindings";
import type { RotationAxis } from "../modelOrientation";
import type { SelectedResultExportFormat } from "../report/selectedResultExport";
import type { ResultColorScaleSettings } from "../resultColorScale";
import type { DeformationScaleMode } from "../resultDeformation";
import { openingResultFrameIndex } from "../resultFields";
import { compatibleResultModeForSummary } from "../resultModes";
import type { PreparedPlaybackFrameCache } from "../resultPlaybackCache";
import { availableStressComponents, resultProbeTopologySignature, type ResultProbePin } from "../resultSelection";
import { DEFAULT_SECTION_PLANE, type FaceCardPlace, type PayloadObjectSelection, type PrintLayerOrientation, type ProjectionMode, type ResultMark, type ResultMode, type SectionPlaneState, type StressComponent, type ThemeMode, type ViewMode } from "../workspaceViewTypes";
import { activeStudy, EMPTY_DOCUMENT, studyById, type DocumentState } from "./projectDocument";
import type { OpenPointId } from "./answer";
import type { AnswerRule } from "./answerRule";
import type { CheckStep } from "./checkSteps";
import type { ComparisonState } from "./comparison";
import { entryOf, kindOfType, quantityAtArrow, STEP_OF, type EntryRef, type EntryType } from "./entryCommands";
import { goalOf } from "./goals";
import type { LiveFields } from "./liveSetup";
import { firstModeIndex, resultSessionReducer, type ResultSession, type ResultSessions } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { shownStep, type StepId } from "./steps";
import { createStore, shallowEqual, type Store } from "./store";

export const WORKSPACE_LOG_LIMIT = 100;

export interface NavigationState {
  /** The user left the workspace for the start screen; the project stays open behind it. */
  homeRequested: boolean;
  activeStep: StepId;
  /** The support or load whose editor is open in the active step. */
  openEntry: EntryRef | null;
}

export interface SelectionState extends WorkingFaceSelection {
  loadPoint: [number, number, number] | null;
  /** The body that was hit, which a payload mass can stand for. */
  payloadObject: PayloadObjectSelection | null;
  /** Where the card of the picked faces is open. Every other change of the selection or of the project closes it. */
  card: FaceCardPlace | null;
}

export interface DraftState {
  /** The support or load that the next picked face is offered first. */
  nextType: EntryType | null;
  /** Where the cursor is wanted, until the field there has it: at the arrow of the open entry, or in its form. */
  cursor: "box" | "form" | null;
  /** The face that was chosen for a finer mesh, until it has its size. */
  finerFaceId: string | null;
  /** The open entry, when it was made by opening it. Escape in its empty size takes it back. */
  madeEntryId: string | null;
  /** Whether the movement that is asked for next takes the place of the strain. */
  judgesByMovement: boolean;
  /** The two sides of the connection being set up. */
  connectionPair: ConnectionPair;
  connectionType: ConnectionType;
  /** null hides the orientation while a material is edited; undefined shows the assigned one. */
  printLayerOrientation: PrintLayerOrientation | null | undefined;
  sampleModel: SampleModelId;
  sampleAnalysisType: SampleAnalysisType;
}

/** The part without a result: as it is, or cut into its elements. */
export type PlainView = Exclude<ViewMode, "results">;

export interface ViewerState {
  /** What the user looks at instead of the result, by study id. Without a choice a study shows its result. */
  plainViews: Readonly<Record<string, PlainView>>;
  /** The load case whose loads the part shows without a result; null for the one of the result. */
  shownCaseId: string | null;
  /** Overrides what is shown while report figures are captured. */
  captureViewMode: ViewMode | null;
  projectionMode: ProjectionMode;
  resultMode: ResultMode;
  modeIndex: number;
  /** The result is new, and the view still has to turn to what decides its goal. */
  opensOnGoal: boolean;
  stressComponent: StressComponent;
  colorScaleSettings: ResultColorScaleSettings;
  /** Von Mises stress is colored up to what the material can take, for every run and load case. */
  scaleToLimit: boolean;
  showDeformed: boolean;
  showDimensions: boolean;
  sectionPlane: SectionPlaneState;
  /** Multiplies the automatic deformation scale, and the amplitude of a mode shape. */
  stressExaggeration: number;
  deformationScaleMode: DeformationScaleMode;
  showElementEdges: boolean;
  /** Whether every load, support and highest value has its label. In a wide window one shows when it is pointed at. */
  showLabels: boolean;
  /** Whether the faces that are not in sight are listed under the part. */
  showHiddenFaces: boolean;
  fitSignal: number;
  viewAxis: RotationAxis | null;
  viewAxisSignal: number;
  renderBounds: ResultRenderBounds | null;
  probes: readonly ResultProbePin[];
  probeLimitReached: boolean;
  /** The line of the mesh check while it is dragged, before the study has it. */
  judgeLine: { place: OpenPointId; mm: number } | null;
  /** The size of a load while its arrow is pulled, before the study has it. */
  pulled: { ref: EntryRef; key: string; stored: number } | null;
  /** Elements drawn over the mesh, and what they were chosen by. */
  markedElements: { by: string; indices: readonly number[] } | null;
  modelBodies: ModelBody[];
  highlightedBodyId: string | null;
  /** The row of the setup under the pointer, whose faces the part shows. */
  pointedStep: StepId | null;
}

export type PlaybackCacheState =
  | { status: "idle" }
  | { status: "preparing"; cacheKey: string }
  | { status: "ready"; cacheKey: string; cache: PreparedPlaybackFrameCache }
  | { status: "fallback" | "error"; cacheKey: string; message: string };

export interface PlaybackState {
  frameIndex: number;
  framePosition: number;
  ordinalPosition: number;
  playing: boolean;
  fps: number;
  reverseLoop: boolean;
  cache: PlaybackCacheState;
}

export interface StudyFailure {
  studyId: string;
  message: string;
  /** The section where it can be put right. */
  step?: StepId;
  /** The run stopped because something was free to move. */
  isFreeToMove?: boolean;
}

/** What the faces of the part say about the setup of the open study. */
export interface SetupState {
  isChecking: boolean;
  findings: SetupFindings | null;
  /** What the faces say about each study that was open, for as long as neither changes. */
  known: ReadonlyArray<{ study: Study; displayModel: DisplayModel } & Pick<SetupFindings, "movement" | "conflict">>;
}

export interface RunState {
  /** The run in progress. `runId` is null until the solver has accepted it. */
  active: { studyId: string; runId: string | null } | null;
  /** 0 to 100, for the active run. */
  progress: number;
  phase: string;
  timing: RunTimingEstimate | null;
  failure: StudyFailure | null;
  /** The study whose run was stopped, until it is changed or run again. */
  stoppedStudyId: string | null;
}

/** The check of an answer that is going on, and which of its solves. */
export interface CheckState {
  studyId: string;
  /** From 1 on. How many there will be is not known. */
  number: number;
  step: CheckStep;
}

/** The answer that follows a load while it changes. It is not of a run, so nothing of it is stored. */
export interface LiveState {
  isSolving: boolean;
  /** Someone is about to move a load, so what follows it is made ready. */
  isInvited: boolean;
  fields: LiveFields | null;
  /** Why nothing can be worked out for this stiffness. */
  refused: { stiffnessKey: string; refusal: LiveRefusal } | null;
  /** What the last run said of the size the open load had then. */
  before: { runId: string | undefined; text: string; /** All else that it was said of. */ setup: string | null } | null;
}

export interface MeshState {
  active: { studyId: string; progress: WasmMeshPhaseProgress } | null;
  /** The study whose part is meshed before anybody asked for it. It keeps nobody from anything. */
  ahead: { studyId: string } | null;
  failure: StudyFailure | null;
  convergence: { studyId: string; caseId: string; progress: string } | null;
}

export interface ExportState {
  /** Report figures are being captured through the viewer. */
  capturing: boolean;
  /** What those figures mark on the part. */
  marks: readonly ResultMark[];
  report: { busy: boolean; error: string | null };
  png: { busy: boolean; error: string | null };
  html: { busy: boolean; error: string | null };
  data: { busy: SelectedResultExportFormat | null; error: string | null };
}

export interface MessageState {
  status: string;
  logs: WorkspaceLogEntry[];
  /** The last message that says what nothing else shows, such as why something was refused. A phone, which has no status line, shows it for a while. */
  news: WorkspaceLogEntry | null;
}

export interface NoticeState {
  importError: string | null;
  /** Why the last project picked on the start screen did not open. */
  startError: string | null;
  /** Why the picked load case is not shown, or the check with finer meshes did not finish. */
  failed: { title: string; message: string } | null;
  /** A run that finished while the user was typing, until its results are opened. */
  readyRunId: string | null;
  dismissedKey: string | null;
}

export interface ImportState {
  active: { id: number; filename: string } | null;
  /** The file that is being read on the start page: a part for a new project, or a project. */
  startingFrom: { kind: "part" | "project"; name: string } | null;
  repairing: boolean;
  /** Whether a part that was just read has its real size. Asked until it is answered or something is set up. */
  sizeQuestion: "asked" | "wrong" | null;
  /** The question draws the dimensions, until they are switched off. */
  drawsSize: boolean;
  /** A change that waits for confirmation because work would be lost. */
  pendingReplacement: PendingReplacement | null;
}

export interface PendingReplacement {
  /** What is about to happen, e.g. `Replacing the model with cube20.stl`. */
  actionLabel: string;
  /** The setup another model clears. */
  losses: string[];
  /** The open project's name, when it goes too and this browser could not store all of it. */
  unsavedProject?: string;
  /** What of it only this page holds, e.g. `its latest changes`. */
  unsaved?: string;
  /** Why it could not be saved to a file either. */
  problem?: string;
  /** What the file it was saved to does not hold, and why. */
  incompleteFile?: string;
  /** The project changed while that file was written, so another one would hold more. */
  changedSinceFile?: boolean;
  proceed: () => void;
}

export interface StorageState {
  preference: CloudBackupPreference | null;
  recoveryNeeded: boolean;
  backupBusy: boolean;
  /** This browser stopped keeping the project between visits. */
  saveFailed: boolean;
}

/** `load_steps` is the second table of an analysis; where it is the only one, `analysis` shows it. */
export type SheetTab = "comparison" | "analysis" | "load_steps" | "loads_and_cases" | "mesh_check" | "runs" | "element_shapes" | "log";

/** The sheet with the tables under the part. Kept while the page is open, never in the file. */
export interface SheetState {
  tab: SheetTab | null;
  /** Null until it is dragged. */
  height: number | null;
  /** Whether a person has opened, closed or resized a table. From then on none opens by itself. */
  isChosen: boolean;
  /** On an upright phone only its edge and the answer are left of the sheet, and the part has the room. */
  isFolded: boolean;
}

export interface PreferenceState {
  themeMode: ThemeMode;
  singleKeyShortcuts: boolean;
  /** Whether the settings stay open at the left of a wide window. Null until someone opens or closes them, and then they are. */
  outlineDocked: boolean | null;
}

/** The setup at the left of a wide window or in the sheet of a phone, or in its place the form of the open section. Kept while the page is open. */
export interface SettingsState {
  showsForm: boolean;
  /** Whether the list is shown for now, against the remembered choice. Null: as chosen. */
  showsList: boolean | null;
  /** Every row of the project, and not only those of a usual set-up. */
  listsAll: boolean;
}

export interface WorkspaceState {
  document: DocumentState;
  navigation: NavigationState;
  selection: SelectionState;
  drafts: DraftState;
  viewer: ViewerState;
  /** The last results of each study, by study id. */
  results: ResultSessions;
  playback: PlaybackState;
  run: RunState;
  /** Judges every analysis but the plain static one; null until it is loaded. */
  answerRule: { judge: AnswerRule | null; failed: boolean };
  /** Rises when the copies that a run leaves are written, for what reads them. */
  copiesWritten: number;
  mesh: MeshState;
  check: CheckState | null;
  live: LiveState;
  setup: SetupState;
  exports: ExportState;
  imports: ImportState;
  messages: MessageState;
  notices: NoticeState;
  storage: StorageState;
  preferences: PreferenceState;
  settings: SettingsState;
  sheet: SheetState;
  /** Two runs or load cases side by side, in the place of the result. */
  comparison: ComparisonState | null;
  /** What is open over the workspace. One value, so two can never be open together. */
  popover: "project" | "commands" | "newStudy" | "shortcuts" | "storage" | "gallery" | null;
}

export const EMPTY_SELECTION: SelectionState = { primaryFaceId: null, extraRefs: [], namedSelectionId: null, loadPoint: null, payloadObject: null, card: null };
export const IDLE_RUN: RunState = { active: null, progress: 0, phase: "", timing: null, failure: null, stoppedStudyId: null };
export const IDLE_MESH: MeshState = { active: null, ahead: null, failure: null, convergence: null };
export const NO_LIVE: LiveState = { isSolving: false, isInvited: false, fields: null, refused: null, before: null };

export type WorkspaceSeed = { [Slice in keyof WorkspaceState]?: Partial<WorkspaceState[Slice]> | null };

export function initialWorkspaceState(seed: WorkspaceSeed = {}): WorkspaceState {
  const slice = <Value extends object>(defaults: Value, overrides: Partial<Value> | null | undefined): Value => ({ ...defaults, ...overrides });
  return {
    document: slice(EMPTY_DOCUMENT, seed.document),
    navigation: slice({ homeRequested: true, activeStep: "model", openEntry: null }, seed.navigation),
    selection: slice(EMPTY_SELECTION, seed.selection),
    drafts: slice({
      nextType: null,
      cursor: null,
      finerFaceId: null,
      madeEntryId: null,
      judgesByMovement: false,
      connectionPair: EMPTY_CONNECTION_PAIR,
      connectionType: "tie",
      printLayerOrientation: undefined,
      sampleModel: "bracket",
      sampleAnalysisType: "static_stress"
    }, seed.drafts),
    viewer: slice({
      plainViews: {},
      shownCaseId: null,
      captureViewMode: null,
      projectionMode: "perspective",
      resultMode: "stress",
      modeIndex: 1,
      opensOnGoal: false,
      stressComponent: "von_mises",
      colorScaleSettings: {},
      scaleToLimit: false,
      showDeformed: false,
      showDimensions: false,
      sectionPlane: { ...DEFAULT_SECTION_PLANE },
      stressExaggeration: 1.8,
      deformationScaleMode: "fit",
      showElementEdges: false,
      showLabels: false,
      showHiddenFaces: false,
      fitSignal: 0,
      viewAxis: null,
      viewAxisSignal: 0,
      renderBounds: null,
      probes: [],
      probeLimitReached: false,
      judgeLine: null,
      pulled: null,
      markedElements: null,
      modelBodies: [],
      highlightedBodyId: null,
      pointedStep: null
    }, seed.viewer),
    results: (seed.results as ResultSessions | undefined) ?? {},
    playback: slice({ frameIndex: 0, framePosition: 0, ordinalPosition: 0, playing: false, fps: 12, reverseLoop: false, cache: { status: "idle" } }, seed.playback),
    run: slice(IDLE_RUN, seed.run),
    answerRule: slice({ judge: null, failed: false }, seed.answerRule),
    mesh: slice(IDLE_MESH, seed.mesh),
    check: null,
    live: slice(NO_LIVE, seed.live),
    setup: slice({ isChecking: false, findings: null, known: [] }, seed.setup),
    exports: slice({
      capturing: false,
      marks: [],
      report: { busy: false, error: null },
      png: { busy: false, error: null },
      html: { busy: false, error: null },
      data: { busy: null, error: null }
    }, seed.exports),
    imports: slice({ active: null, startingFrom: null, repairing: false, sizeQuestion: null, drawsSize: true, pendingReplacement: null }, seed.imports),
    messages: slice({ status: "Ready", logs: [{ message: "Ready", at: Date.now() }], news: null }, seed.messages),
    notices: slice({ importError: null, failed: null, startError: null, readyRunId: null, dismissedKey: null }, seed.notices),
    storage: slice({ preference: null, recoveryNeeded: false, backupBusy: false, saveFailed: false }, seed.storage),
    preferences: slice({ themeMode: "light", singleKeyShortcuts: true, outlineDocked: null }, seed.preferences),
    settings: slice({ showsForm: false, showsList: null, listsAll: false }, seed.settings),
    sheet: slice({ tab: null, height: null, isChosen: false, isFolded: matchesMedia(LOW_PHONE_QUERY) }, seed.sheet),
    copiesWritten: 0,
    comparison: null,
    popover: null
  };
}

export type WorkspaceStore = Store<WorkspaceState>;

/** The workspace store. Every update is settled, so no caller can leave the slices disagreeing. */
export function createWorkspaceStore(initialState: WorkspaceState = initialWorkspaceState()): WorkspaceStore {
  const store = createStore(initialState);
  return {
    ...store,
    update: (update) => store.update((state) => {
      const next = update(state);
      return next === state ? state : settleWorkspace(state, next);
    })
  };
}

export function studyOf(state: WorkspaceState): Study | null {
  return activeStudy(state.document);
}

export function sessionOf(state: WorkspaceState): ResultSession | null {
  const studyId = state.document.activeStudyId;
  return studyId ? state.results[studyId] ?? null : null;
}

export function dimensionsShown({ viewer, imports }: WorkspaceState): boolean {
  return viewer.showDimensions || (imports.sizeQuestion !== null && imports.drawsSize);
}

/** A project opens with its form where nothing else says what a pick does: while bodies are joined, or with an entry open that has no box at its arrow. */
export function settleSettings(state: WorkspaceState): WorkspaceState {
  const { activeStep, openEntry } = state.navigation;
  const study = studyOf(state);
  const entry = study && openEntry && entryOf(study, openEntry);
  const showsForm = activeStep === "connections" || Boolean(entry && !quantityAtArrow(entry));
  return state.settings.showsForm === showsForm && state.settings.showsList === null ? state : patchSlice(state, "settings", { showsForm, showsList: null });
}

/** What stands at the left of a wide window. The setup is there until someone closes it. */
export function settingsView({ settings, preferences }: WorkspaceState): "list" | "form" | null {
  if (settings.showsForm) return "form";
  return settings.showsList ?? preferences.outlineDocked ?? true ? "list" : null;
}

/** Whether the sheet of an upright phone is folded away. A lying phone has it beside the part, and a comparison needs it. */
export const isSheetFolded = ({ sheet, comparison }: WorkspaceState): boolean => sheet.isFolded && !comparison && matchesMedia(ONE_COLUMN_QUERY) && !matchesMedia(LYING_PHONE_QUERY);

export const withOpenSheet = (state: WorkspaceState): WorkspaceState => (state.sheet.isFolded ? patchSlice(state, "sheet", { isFolded: false }) : state);

/** The form of the open section takes the place of the setup, and on a phone also of a table: see `change` in openEdits.ts. */
export function withForm(state: WorkspaceState): WorkspaceState {
  const { settings, sheet } = state;
  const shown = settings.showsForm ? state : patchSlice(state, "settings", { showsForm: true });
  return matchesMedia(ONE_COLUMN_QUERY) && (sheet.tab || sheet.isFolded) ? patchSlice(shown, "sheet", { tab: null, isFolded: false }) : shown;
}

export function isSolverRunning(state: WorkspaceState): boolean {
  return state.run.active !== null;
}

/** Whether a run, a mesh check or a check of the answer is going on, between its solves too. Nothing is undone meanwhile. */
export function isSolving({ run, mesh, check }: WorkspaceState): boolean {
  return run.active !== null || mesh.convergence !== null || check !== null;
}

/** Everything that must hold between slices, whichever slice changed. */
export function settleWorkspace(previous: WorkspaceState, next: WorkspaceState): WorkspaceState {
  let state = next;
  if (state.document.project !== previous.document.project || state.document.displayModel !== previous.document.displayModel) {
    state = settleResultCurrency(state);
  }
  state = settleFailures(previous, state);
  state = settleMeshAhead(previous, state);
  if (state.imports.sizeQuestion && isSetUp(state)) state = patchSlice(state, "imports", { sizeQuestion: null });
  const study = studyOf(state);
  const previousStudy = studyOf(previous);
  const switchedStudy = study?.id !== previousStudy?.id;
  if (switchedStudy) state = settleStudySwitch(state);
  if (study) state = settleStep(state, study);
  if (state.document.project?.id !== previous.document.project?.id) state = settleSettings(state);
  if (state.drafts.connectionPair !== EMPTY_CONNECTION_PAIR) state = settleConnectionPair(state, study, previousStudy);
  if (switchedStudy || sessionOf(state)?.data !== sessionOf(previous)?.data) state = settleOpeningFrame(settleResultView(state));
  if (switchedStudy || state.document.project?.id !== previous.document.project?.id || sessionOf(state)?.runId !== sessionOf(previous)?.runId || sessionOf(state)?.outdatedBy !== sessionOf(previous)?.outdatedBy) state = settleExportErrors(state);
  // The elements are known by their place in the mesh.
  if (state.viewer.markedElements && study?.meshSettings.summary !== previousStudy?.meshSettings.summary) state = { ...state, viewer: { ...state.viewer, markedElements: null } };
  if (state.viewer.shownCaseId !== null && study !== previousStudy) state = settleShownCase(state, study);
  if (state.navigation.openEntry) state = settleOpenEntry(state, study);
  state = settleCard(previous, state, study, previousStudy);
  state = settleEntryDrafts(state, switchedStudy);
  if (state.viewer.probes.length && probeTopology(state) !== probeTopology(previous)) {
    state = { ...state, viewer: { ...state.viewer, probes: [], probeLimitReached: false } };
  }
  if (state.navigation.activeStep === "results" && state.notices.readyRunId) state = { ...state, notices: { ...state.notices, readyRunId: null } };
  if (state.document.project !== previous.document.project || state.results !== previous.results) state = settleCaseNames(state);
  if (state.navigation.activeStep !== previous.navigation.activeStep && previous.playback.playing && state.playback.playing) state = { ...state, playback: { ...state.playback, playing: false } };
  return previous.comparison && state.comparison ? settleComparison(previous, state) : state;
}

/** A comparison ends with what it is about, and when the user goes on with the study. */
function settleComparison(previous: WorkspaceState, state: WorkspaceState): WorkspaceState {
  const { left, right } = state.comparison!;
  const isThere = ({ studyId, runId }: typeof left) => Boolean(studyById(state.document.project, studyId)) && (state.results[studyId]?.runId === runId || state.document.project?.runHistory?.some((record) => record.runId === runId));
  const isBusy = (at: WorkspaceState) => isSolving(at) || at.mesh.active !== null;
  const [study, before] = [studyOf(state), studyOf(previous)];
  const note = !isThere(left) || !isThere(right)
    ? "The comparison is closed: one of its runs is no longer in the project."
    : isBusy(state) && !isBusy(previous) ? "The comparison is closed: a calculation started."
    // The message says what was edited, or undone.
    : study && study.id === before?.id && isSetupChanged(before, study) ? `${state.messages === previous.messages ? "The setup changed." : state.messages.status} The comparison is closed.`
    : state.navigation !== previous.navigation || state.document.activeStudyId !== previous.document.activeStudyId || state.exports.capturing ? "The comparison is closed."
    : null;
  return note ? withMessage(withoutComparison(state), note) : state;
}

/** Whether anything but its name differs in a study. */
function isSetupChanged(before: Study, after: Study): boolean {
  const setupOf = ({ name: _name, runs: _runs, validation: _validation, ...setup }: Study) => setup;
  return !shallowEqual(setupOf(before), setupOf(after));
}

/** Back to the result as it was shown before. */
export function withoutComparison(state: WorkspaceState): WorkspaceState {
  if (!state.comparison) return state;
  const { tab, ...drawn } = state.comparison.before;
  return patchSlice(patchSlice({ ...state, comparison: null }, "viewer", drawn), "sheet", { tab });
}

/** Whoever goes on with a part takes its size for right. */
function isSetUp({ document: { project } }: WorkspaceState): boolean {
  return !project || project.studies.some(({ materialAssignments, constraints, loads }) => materialAssignments.length || constraints.length || loads.length);
}

/** Why a run or mesh failed is about the study as it was. An edit may have put it right. A stopped run is over with the edit too. */
function settleFailures(previous: WorkspaceState, state: WorkspaceState): WorkspaceState {
  const [before, now] = [previous.document.project, state.document.project];
  if (before === now) return state;
  const settled = <T extends { failure: StudyFailure | null }>(was: T, is: T): T => {
    const { failure } = is;
    return failure && failure === was.failure && studyById(before, failure.studyId) !== studyById(now, failure.studyId) ? { ...is, failure: null } : is;
  };
  const mesh = settled(previous.mesh, state.mesh);
  const { stoppedStudyId } = state.run;
  const settledRun = settled(previous.run, state.run);
  const run = stoppedStudyId && studyById(before, stoppedStudyId) !== studyById(now, stoppedStudyId) ? { ...settledRun, stoppedStudyId: null } : settledRun;
  return run === state.run && mesh === state.mesh ? state : { ...state, run, mesh };
}

/** A mesh made ahead is for the size the study had. With another one it is not used, so nothing speaks of it any more. */
function settleMeshAhead(previous: WorkspaceState, state: WorkspaceState): WorkspaceState {
  const { ahead } = state.mesh;
  if (!ahead || previous.document.project === state.document.project) return state;
  const meshOf = ({ document }: WorkspaceState) => studyById(document.project, ahead.studyId)?.meshSettings;
  return meshOf(previous) === meshOf(state) ? state : patchSlice(state, "mesh", { ahead: null });
}

/** Why results are outdated once their study has a new mesh: the edit before it, where there was one. */
export const reasonAfterMeshing = ({ results }: WorkspaceState, studyId: string) => results[studyId]?.outdatedBy ?? "The part has a new mesh.";

/**
 * Results stay as they are when the project changes; they are only marked
 * outdated, or current again once the study is back to what was solved.
 */
function settleResultCurrency(state: WorkspaceState): WorkspaceState {
  const { project, displayModel, lastChange } = state.document;
  if (!project) return state;
  const signatures = Object.fromEntries(project.studies
    .filter((study) => state.results[study.id])
    .map((study) => [study.id, runInputsSignature(project, study, displayModel)]));
  const results = resultSessionReducer(state.results, { type: "inputsChanged", signatures, reason: lastChange });
  if (results === state.results) return state;
  const newlyOutdated = Object.entries(results).some(([studyId, session]) => session.outdatedBy && !state.results[studyId]?.outdatedBy);
  if (!newlyOutdated) return { ...state, results };
  // What was edited stays in the status bar.
  return withLogNote({ ...state, results }, "Results are now outdated: the study changed since the last run.");
}

/** A load case keeps its results under another name, and everything reads the name there. */
function settleCaseNames(state: WorkspaceState): WorkspaceState {
  const results = resultSessionReducer(state.results, { type: "casesNamed", studies: state.document.project?.studies ?? [] });
  return results === state.results ? state : { ...state, results };
}

/** What is asked for next ends with its section, and a cursor with its form. */
function settleEntryDrafts(state: WorkspaceState, switchedStudy: boolean): WorkspaceState {
  const { navigation: { activeStep, openEntry }, drafts } = state;
  const nextType = switchedStudy || (drafts.nextType && STEP_OF[kindOfType(drafts.nextType)] !== activeStep) ? null : drafts.nextType;
  const cursor = openEntry ? drafts.cursor : null;
  const finerFaceId = activeStep === "mesh" && !state.mesh.active && !state.mesh.convergence && state.selection.primaryFaceId === drafts.finerFaceId ? drafts.finerFaceId : null;
  const madeEntryId = openEntry?.id === drafts.madeEntryId ? drafts.madeEntryId : null;
  const judgesByMovement = drafts.judgesByMovement && activeStep === "goal" && !switchedStudy && goalOf(studyOf(state)!).maxPlasticStrain !== undefined;
  if (nextType === drafts.nextType && cursor === drafts.cursor && finerFaceId === drafts.finerFaceId && madeEntryId === drafts.madeEntryId && judgesByMovement === drafts.judgesByMovement) return state;
  return { ...state, drafts: { ...drafts, nextType, cursor, finerFaceId, madeEntryId, judgesByMovement } };
}

/** Not every study has loads, and only an assembly has connections. */
function settleStep(state: WorkspaceState, study: Study): WorkspaceState {
  const activeStep = shownStep(state.navigation.activeStep, study, state.viewer.modelBodies.length);
  return activeStep === state.navigation.activeStep ? state : { ...state, navigation: { ...state.navigation, activeStep } };
}

/** The pair ends with its step and its study, and an added connection used it. */
function settleConnectionPair(state: WorkspaceState, study: Study | null, previousStudy: Study | null): WorkspaceState {
  const used = study?.id === previousStudy?.id && (study?.contacts.length ?? 0) > (previousStudy?.contacts.length ?? 0);
  const known = state.drafts.connectionPair.every((ref) => ref === null || study?.namedSelections.some(({ id }) => id === ref));
  if (state.navigation.activeStep === "connections" && study?.id === previousStudy?.id && known && !used) return state;
  const selection = state.navigation.activeStep === "connections" ? EMPTY_SELECTION : state.selection;
  return { ...state, drafts: { ...state.drafts, connectionPair: EMPTY_CONNECTION_PAIR }, selection };
}

function settleStudySwitch(state: WorkspaceState): WorkspaceState {
  return {
    ...state,
    // A copied study has entries with the same ids.
    navigation: { ...state.navigation, openEntry: null },
    selection: EMPTY_SELECTION,
    viewer: { ...state.viewer, shownCaseId: null, judgeLine: null, pulled: null, markedElements: null, highlightedBodyId: null, pointedStep: null, captureViewMode: null, opensOnGoal: false, modeIndex: firstModeIndex(sessionOf(state)?.data) },
    playback: { ...state.playback, frameIndex: 0, framePosition: 0, ordinalPosition: 0, playing: false }
  };
}

/** A load case that is gone no longer takes the place of the result. */
function settleShownCase(state: WorkspaceState, study: Study | null): WorkspaceState {
  if (study && loadColumns(study).some(({ id }) => id === state.viewer.shownCaseId)) return state;
  const { [state.document.activeStudyId ?? ""]: _plain, ...plainViews } = state.viewer.plainViews;
  return { ...state, viewer: { ...state.viewer, shownCaseId: null, plainViews } };
}

/** An editor cannot outlive its entry, or its step. */
function settleOpenEntry(state: WorkspaceState, study: Study | null): WorkspaceState {
  const { activeStep, openEntry } = state.navigation;
  if (openEntry && study && STEP_OF[openEntry.kind] === activeStep && entryOf(study, openEntry)) return state;
  return { ...state, navigation: { ...state.navigation, openEntry: null } };
}

/** Results that appear without a chosen frame start at the one they were run for. */
function settleOpeningFrame(state: WorkspaceState): WorkspaceState {
  const data = sessionOf(state)?.data;
  if (!data || state.playback.frameIndex !== 0) return state;
  const frameIndex = openingResultFrameIndex(data.summary, data.fields);
  return frameIndex === 0 ? state : { ...state, playback: { ...state.playback, frameIndex, framePosition: frameIndex } };
}

/**
 * How the user was looking at results (measure, deformation, legend) outlives
 * the results themselves. Only choices the new results cannot show are changed.
 */
function settleResultView(state: WorkspaceState): WorkspaceState {
  const data = sessionOf(state)?.data ?? null;
  const resultMode = compatibleResultModeForSummary(data?.summary, state.viewer.resultMode);
  const components = data ? availableStressComponents(data.fields) : [];
  const stressComponent = components.length && !components.includes(state.viewer.stressComponent) ? "von_mises" : state.viewer.stressComponent;
  const hasShape = !data || !isModeShapeResultSummary(data.summary) || data.summary.modes.some((mode) => mode.modeIndex === state.viewer.modeIndex);
  const modeIndex = hasShape ? state.viewer.modeIndex : firstModeIndex(data);
  if (resultMode === state.viewer.resultMode && stressComponent === state.viewer.stressComponent && hasShape) return state;
  return { ...state, viewer: { ...state.viewer, resultMode, stressComponent, modeIndex } };
}

/** Why a file could not be made is about the result it was asked of. */
function settleExportErrors(state: WorkspaceState): WorkspaceState {
  const { report, png, html, data } = state.exports;
  if ([report, png, html, data].every(({ error }) => error === null)) return state;
  return patchSlice(state, "exports", { report: { ...report, error: null }, png: { ...png, error: null }, html: { ...html, error: null }, data: { ...data, error: null } });
}

/** The card stays until something is added on its faces, or its face or the result under it is gone. */
function settleCard(previous: WorkspaceState, state: WorkspaceState, study: Study | null, previousStudy: Study | null): WorkspaceState {
  const { card, primaryFaceId } = state.selection;
  if (!card) return state;
  const entryCount = (item: Study | null) => (item?.constraints.length ?? 0) + (item?.loads.length ?? 0);
  const added = study?.id === previousStudy?.id && entryCount(study) > entryCount(previousStudy);
  const fits = !added && Boolean(state.document.displayModel?.faces.some(({ id }) => id === primaryFaceId)) && !(card.probe && probeTopology(state) !== probeTopology(previous));
  return fits ? state : { ...state, selection: { ...state.selection, card: null } };
}

/** Probes resolve by index into one run's surface mesh, so they cannot outlive it. */
function probeTopology(state: WorkspaceState): string {
  const session = sessionOf(state);
  return resultProbeTopologySignature(state.document.project?.id, session?.runId ?? "", state.document.displayModel?.id, session?.data?.surfaceMesh, session?.data?.activeVariantId ?? "");
}

export function withMessage(state: WorkspaceState, message: string, at = Date.now()): WorkspaceState {
  return patchSlice(state, "messages", { status: message, logs: [{ message, at }, ...state.messages.logs].slice(0, WORKSPACE_LOG_LIMIT) });
}

/** For the log only. It goes below the last message, which stays in the status bar. */
export function withLogNote(state: WorkspaceState, message: string): WorkspaceState {
  const [latest, ...older] = state.messages.logs;
  return patchSlice(state, "messages", { logs: [...(latest ? [latest] : []), { message, at: Date.now() }, ...older].slice(0, WORKSPACE_LOG_LIMIT) });
}

/** For what the user would not see otherwise. */
export function withNews(state: WorkspaceState, message: string): WorkspaceState {
  const next = withMessage(state, message);
  return patchSlice(next, "messages", { news: next.messages.logs[0]! });
}

/** Changes one slice in place; the usual way to write a small update. */
export function patchSlice<Slice extends keyof WorkspaceState>(state: WorkspaceState, slice: Slice, patch: Partial<WorkspaceState[Slice]>): WorkspaceState {
  return { ...state, [slice]: { ...(state[slice] as object), ...patch } };
}

