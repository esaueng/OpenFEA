import {
  DisplayModelSchema,
  IMPORTED_PROJECT_SOLVER,
  MAX_RESULT_FIELDS,
  MAX_RESULT_VARIANTS,
  safeParseLocalProject,
  safeParseLocalPayload,
  ResultFieldSchema,
  RunVariantRefSchema,
  RunVariantResultSchema,
  ResultSummarySchema,
  assessResultFailure,
  isStructuralResultSummary,
  LOAD_TYPES,
  MAX_MODE_COUNT,
  RESULT_FIELD_TYPES,
  STUDY_ANALYSIS_TYPES,
  type DisplayModel,
  type Project,
  type ResultField,
  type ResultProvenance,
  type ResultSummary,
  type RunVariantResult
} from "@openfea/schema";
import { STUDY_STEPS } from "@openfea/study-core";
import { refreshSampleGeometry } from "./sampleGeometryMigration";
import { buildLocalProjectFile, type EmbeddedModelFile, type LocalProjectFile, type LocalResultBundle, type SolverSurfaceMesh, type StudyResultBundle } from "./projectFile";
import { withReadVolume } from "./resultVolumeFile";
import { LOAD_DIRECTION_LABELS, type LoadApplicationPoint, type LoadDirectionChoice, type LoadType } from "./loadPreview";
import { AUTOSAVE_STORAGE_KEY, AUTOSAVE_UI_STORAGE_KEY, getBrowserStorage, readStorageItem } from "./autosaveStorage";
import type { WorkspaceLogEntry } from "./runLog";
import type { StepId } from "./state/steps";
import type { SampleAnalysisType, SampleModelId } from "./lib/api";
import type { PayloadObjectSelection, ProjectionMode, ResultMode, StressComponent, ThemeMode } from "./workspaceViewTypes";
import type { ResultColorScaleSettings } from "./resultColorScale";
import { isDeformationFactor, type DeformationScaleMode } from "./resultDeformation";
import type { SectionPlaneState } from "./workspaceViewTypes";

export { AUTOSAVE_STORAGE_KEY, AUTOSAVE_UI_STORAGE_KEY } from "./autosaveStorage";
export type { ThemeMode } from "./workspaceViewTypes";
export const WORKSPACE_LOG_LIMIT = 100;
const MAX_IMPORTED_RESULT_NUMBERS = 8_000_000;
const MAX_IMPORTED_SURFACE_NODES = 500_000;
const MAX_IMPORTED_SURFACE_TRIANGLES = 1_000_000;
const IMPORTED_RESULT_DIAGNOSTIC_ID = "imported-result-provenance-unverified";

export interface WorkspaceUiSnapshot {
  activeStep: StepId;
  homeRequested: boolean;
  selectedFaceId: string | null;
  selectedLoadPoint: LoadApplicationPoint | null;
  selectedPayloadObject: PayloadObjectSelection | null;
  themeMode: ThemeMode;
  projectionMode?: ProjectionMode;
  resultMode: ResultMode;
  stressComponent?: StressComponent;
  resultColorScaleSettings?: ResultColorScaleSettings;
  scaleToLimit?: boolean;
  selectedModeIndex?: number;
  showDeformed: boolean;
  showDimensions: boolean;
  sectionPlane?: SectionPlaneState;
  stressExaggeration: number;
  deformationScaleMode?: DeformationScaleMode;
  showElementEdges?: boolean;
  resultFrameIndex?: number;
  resultPlaybackFps?: number;
  resultPlaybackReverseLoop?: boolean;
  draftLoadType: LoadType;
  draftLoadValue: number;
  draftLoadDirection: LoadDirectionChoice;
  sampleModel: SampleModelId;
  sampleAnalysisType: SampleAnalysisType;
  activeRunId: string;
  completedRunId: string;
  runProgress: number;
  /** The edit that made the current results outdated, kept across reloads so stale contours never restore as fresh (2026-09 review D4). */
  resultsOutdatedBy?: string | null;
  undoStack: Project[];
  redoStack: Project[];
  status: string;
  logs: WorkspaceLogEntry[];
}

export interface AutosavedWorkspace {
  version: 1;
  savedAt: string;
  projectFile: LocalProjectFile;
  ui: WorkspaceUiSnapshot;
}

export interface AutosavedWorkspaceUiSnapshot {
  version: 1;
  savedAt: string;
  ui: WorkspaceUiSnapshot;
}

const RESULT_MODES: readonly ResultMode[] = RESULT_FIELD_TYPES;
const STRESS_COMPONENTS: StressComponent[] = ["von_mises", "principal_max", "principal_min", "max_shear"];
const THEMES: ThemeMode[] = ["dark", "light"];
const PROJECTION_MODES: ProjectionMode[] = ["perspective", "orthographic"];
const SECTION_PLANE_AXES: SectionPlaneState["axis"][] = ["x", "y", "z"];
const SAMPLE_MODELS: SampleModelId[] = ["bracket", "plate", "cantilever", "column"];

export function buildAutosavedWorkspace({
  project,
  displayModel,
  savedAt = new Date().toISOString(),
  results,
  studyResults,
  activeStudyId,
  ui
}: {
  project: Project;
  displayModel: DisplayModel;
  savedAt?: string;
  results?: LocalResultBundle;
  studyResults?: StudyResultBundle[];
  activeStudyId?: string;
  ui: WorkspaceUiSnapshot;
}): AutosavedWorkspace {
  return {
    version: 1,
    savedAt,
    projectFile: buildLocalProjectFile(project, displayModel, savedAt, results?.fields.length ? results : undefined, { activeStudyId, studyResults }),
    ui: stripEmbeddedModelsFromUiSnapshot(normalizeUiRunState(ui))
  };
}

export function parseAutosavedWorkspacePayload(payload: string): AutosavedWorkspace | null {
  try {
    return parseAutosavedWorkspace(JSON.parse(payload) as unknown);
  } catch {
    return null;
  }
}

export function readAutosavedWorkspace(storage = getBrowserStorage()): AutosavedWorkspace | null {
  if (!storage) return null;
  const payload = readStorageItem(storage, AUTOSAVE_STORAGE_KEY);
  const workspace = payload ? parseAutosavedWorkspacePayload(payload) : null;
  if (!workspace) return null;
  const uiPayload = readStorageItem(storage, AUTOSAVE_UI_STORAGE_KEY);
  const uiSnapshot = uiPayload ? parseAutosavedWorkspaceUiSnapshotPayload(uiPayload) : null;
  const merged = uiSnapshot && isNewerOrSameTimestamp(uiSnapshot.savedAt, workspace.savedAt) ? { ...workspace, ui: uiSnapshot.ui } : workspace;
  const ui = reattachEmbeddedModelsToUiSnapshot(merged.ui, merged.projectFile.project);
  // Autosaved samples embed their solver geometry (and a mesh built from it);
  // refresh outdated descriptors so an old save stops solving the wrong shape
  // or load area, and say so - never silently.
  const { project, displayModel, correction } = refreshSampleGeometry(merged.projectFile.project, merged.projectFile.displayModel);
  if (!correction) return { ...merged, ui };
  return {
    ...merged,
    projectFile: {
      ...merged.projectFile,
      project,
      displayModel: displayModel ?? merged.projectFile.displayModel
    },
    ui: {
      ...ui,
      // Undo entries carry the same embedded geometry and stale mesh; refresh
      // them too so undo cannot bring the old one back.
      undoStack: ui.undoStack.map((item) => refreshSampleGeometry(item).project),
      redoStack: ui.redoStack.map((item) => refreshSampleGeometry(item).project),
      resultsOutdatedBy: ui.resultsOutdatedBy ?? correction.resultsOutdatedBy,
      status: correction.note,
      logs: [{ message: correction.note, at: Date.now() }, ...ui.logs].slice(0, WORKSPACE_LOG_LIMIT)
    }
  };
}

function stripEmbeddedModelsFromUiSnapshot(ui: WorkspaceUiSnapshot): WorkspaceUiSnapshot {
  const undoStack = ui.undoStack.map(stripEmbeddedModelsFromProject);
  const redoStack = ui.redoStack.map(stripEmbeddedModelsFromProject);
  const unchanged = undoStack.every((item, index) => item === ui.undoStack[index]) && redoStack.every((item, index) => item === ui.redoStack[index]);
  return unchanged ? ui : { ...ui, undoStack, redoStack };
}

function stripEmbeddedModelsFromProject(project: Project): Project {
  const withoutModels = project.geometryFiles.some((geometry) => geometry.metadata.embeddedModel)
    ? {
        ...project,
        geometryFiles: project.geometryFiles.map((geometry) => {
          if (!geometry.metadata.embeddedModel) return geometry;
          const { embeddedModel: _embeddedModel, ...metadata } = geometry.metadata;
          return { ...geometry, metadata };
        })
      }
    : project;
  // Undo/redo snapshots also carry each study's stored Core-model artifact
  // (hundreds of KB per real mesh); a handful of undo entries can exceed the
  // localStorage quota on their own. The artifact is regenerable (the run
  // flow re-meshes when it is absent), so history never needs it.
  return stripHeavyMeshArtifactsFromProject(withoutModels);
}

/** Drop regenerable multi-hundred-KB mesh artifacts (Core model / volume mesh) from every study. */
function stripHeavyMeshArtifactsFromProject(project: Project): Project {
  const studies = project.studies.map((study) => {
    const artifacts = study.meshSettings.summary?.artifacts as Record<string, unknown> | undefined;
    if (!artifacts || (!artifacts.actualCoreModel && !artifacts.coreModel && !artifacts.volumeMesh)) return study;
    const { actualCoreModel: _actual, coreModel: _core, volumeMesh: _volume, ...lightArtifacts } = artifacts;
    return {
      ...study,
      meshSettings: {
        ...study.meshSettings,
        summary: { ...study.meshSettings.summary!, artifacts: lightArtifacts }
      }
    };
  });
  return studies.every((study, index) => study === project.studies[index]) ? project : { ...project, studies };
}

function reattachEmbeddedModelsToUiSnapshot(ui: WorkspaceUiSnapshot, project: Project): WorkspaceUiSnapshot {
  const embeddedModelsByGeometryId = new Map<string, EmbeddedModelFile>(
    project.geometryFiles.flatMap((geometry) => {
      const embeddedModel = geometry.metadata.embeddedModel;
      return isEmbeddedModelFile(embeddedModel) ? [[geometry.id, embeddedModel] as const] : [];
    })
  );
  if (!embeddedModelsByGeometryId.size) return ui;
  const reattach = (stack: Project[]) => stack.map((item) => ({
    ...item,
    geometryFiles: item.geometryFiles.map((geometry) => {
      if (geometry.metadata.embeddedModel) return geometry;
      const embeddedModel = embeddedModelsByGeometryId.get(geometry.id);
      return embeddedModel ? { ...geometry, metadata: { ...geometry.metadata, embeddedModel } } : geometry;
    })
  }));
  return { ...ui, undoStack: reattach(ui.undoStack), redoStack: reattach(ui.redoStack) };
}

function isEmbeddedModelFile(value: unknown): value is EmbeddedModelFile {
  if (!isRecord(value)) return false;
  return (
    typeof value.filename === "string" &&
    typeof value.contentType === "string" &&
    typeof value.size === "number" &&
    typeof value.contentBase64 === "string" &&
    value.contentBase64.length > 0
  );
}

function parseAutosavedWorkspace(value: unknown): AutosavedWorkspace | null {
  if (!isRecord(value) || value.version !== 1 || typeof value.savedAt !== "string") return null;
  const projectFile = parseProjectFile(value.projectFile);
  const ui = parseUiSnapshot(value.ui);
  if (!projectFile || !ui) return null;
  return {
    version: 1,
    savedAt: value.savedAt,
    projectFile,
    ui
  };
}

function parseAutosavedWorkspaceUiSnapshotPayload(payload: string): AutosavedWorkspaceUiSnapshot | null {
  try {
    return parseAutosavedWorkspaceUiSnapshot(JSON.parse(payload) as unknown);
  } catch {
    return null;
  }
}

function parseAutosavedWorkspaceUiSnapshot(value: unknown): AutosavedWorkspaceUiSnapshot | null {
  if (!isRecord(value) || value.version !== 1 || typeof value.savedAt !== "string") return null;
  const ui = parseUiSnapshot(value.ui);
  if (!ui) return null;
  return {
    version: 1,
    savedAt: value.savedAt,
    ui
  };
}

function parseProjectFile(value: unknown): LocalProjectFile | null {
  if (!isRecord(value) || (value.format !== "openfea-local-project" && value.format !== "opencae-local-project") || value.version !== 2 || typeof value.savedAt !== "string") return null;
  const project = safeParseLocalProject(value.project);
  const displayModel = parseDisplayModel(value.displayModel);
  if (!project.success || !displayModel) return null;
  // This is the browser's own autosave, not a foreign file: the results were
  // computed here, so their provenance stands.
  const results = parseResultBundle(value.results, { provenance: "keep" });
  const studyResults = parseStudyResults(value.studyResults, project.data, { provenance: "keep" });
  return {
    format: "openfea-local-project",
    version: 2,
    savedAt: value.savedAt,
    project: project.data,
    displayModel,
    ...(typeof value.activeStudyId === "string" ? { activeStudyId: value.activeStudyId } : {}),
    ...(results ? { results } : {}),
    ...(studyResults.length ? { studyResults } : {})
  };
}

/** Results of the studies after the first. An entry that cannot be read, or whose study is gone, is left out. */
export function parseStudyResults(value: unknown, project: Project, options: ParseResultBundleOptions = {}): StudyResultBundle[] {
  if (!Array.isArray(value)) return [];
  const pending = new Set(project.studies.slice(1).map((study) => study.id));
  return value.flatMap((item: unknown): StudyResultBundle[] => {
    if (!isRecord(item) || typeof item.studyId !== "string" || !pending.delete(item.studyId)) return [];
    const bundle = parseResultBundle(item, options);
    return bundle ? [{ studyId: item.studyId, ...bundle }] : [];
  });
}

export interface ParseResultBundleOptions {
  /**
   * `imported` (default) marks the provenance as the claim of a project file,
   * whose solver we cannot vouch for. `keep` is for this browser's own autosave,
   * whose results were computed or marked here.
   */
  provenance?: "imported" | "keep";
}

export function parseResultBundle(value: unknown, options: ParseResultBundleOptions = {}): LocalResultBundle | undefined {
  if (!isRecord(value)) return undefined;
  const imported = options.provenance !== "keep";
  const normalizeSummary = imported ? normalizeImportedResultSummary : (summary: ResultSummary) => summary;
  const normalizeField = imported ? (field: ResultField) => ({ ...withFieldRange(field), provenance: importedResultProvenance(field.provenance) }) : withFieldRange;
  const summary = safeParseLocalPayload(ResultSummarySchema, value.summary);
  const fields = safeParseLocalPayload(ResultFieldSchema.array().max(MAX_RESULT_FIELDS), value.fields);
  const surfaceMesh = parseSolverSurfaceMesh(value.surfaceMesh);
  const solverMeshSummary = parseSolverMeshSummary(value.solverMeshSummary);
  const variants = safeParseLocalPayload(RunVariantResultSchema.array().max(MAX_RESULT_VARIANTS), value.variants);
  const variantRefs = safeParseLocalPayload(RunVariantRefSchema.array().max(MAX_RESULT_VARIANTS), value.variantRefs);
  if (!summary.success || !fields.success || fields.data.length === 0) return undefined;
  const normalizedFields = fields.data.map(normalizeField);
  const parsedVariants = variants.success
    ? variants.data.map((variant) => ({
        ...variant,
        summary: normalizeSummary(variant.summary),
        fields: variant.fields.map(normalizeField)
      }))
    : [];
  if (importedResultNumericCount(normalizedFields, parsedVariants) > MAX_IMPORTED_RESULT_NUMBERS) return undefined;
  const explicitVariantRefs = variantRefs.success ? variantRefs.data : [];
  const requestedActiveVariantId = typeof value.activeVariantId === "string" ? value.activeVariantId : undefined;
  const activeExplicitRef = explicitVariantRefs.find((reference) => reference.id === requestedActiveVariantId) ?? explicitVariantRefs[0];
  // Load cases belong to structural results; a modal or thermal run has none.
  const structuralVariants = parsedVariants.length
    ? parsedVariants
    : !isStructuralResultSummary(summary.data)
      ? []
      : [activeExplicitRef
        ? {
          id: activeExplicitRef.id,
          name: activeExplicitRef.name,
          kind: activeExplicitRef.kind,
          ...(activeExplicitRef.caseId ? { caseId: activeExplicitRef.caseId } : {}),
          ...(activeExplicitRef.combinationId ? { combinationId: activeExplicitRef.combinationId } : {}),
          summary: normalizeSummary(summary.data),
          fields: normalizedFields.map((field) => ({ ...field, variantId: field.variantId ?? activeExplicitRef.id }))
        }
        : {
          id: "case:default",
          name: "Default",
          kind: "case" as const,
          caseId: "case-default",
          summary: normalizeSummary(summary.data),
          fields: normalizedFields.map((field) => ({ ...field, variantId: field.variantId ?? "case:default" }))
        }];
  const parsedVariantRefs = explicitVariantRefs.length
    ? explicitVariantRefs
    : structuralVariants.map(({ id, name, kind, caseId, combinationId }) => ({ id, name, kind, caseId, combinationId }));
  const activeVariantId = requestedActiveVariantId && parsedVariantRefs.some((reference) => reference.id === requestedActiveVariantId)
    ? requestedActiveVariantId
    : structuralVariants[0]?.id;
  return withReadVolume({
    activeRunId: typeof value.activeRunId === "string" ? value.activeRunId : undefined,
    completedRunId: typeof value.completedRunId === "string" ? value.completedRunId : undefined,
    summary: normalizeSummary(summary.data),
    fields: normalizedFields,
    ...(structuralVariants.length ? { variants: structuralVariants } : {}),
    ...(parsedVariantRefs.length ? { variantRefs: parsedVariantRefs } : {}),
    ...(activeVariantId ? { activeVariantId } : {}),
    ...(surfaceMesh ? { surfaceMesh } : {}),
    ...(solverMeshSummary ? { solverMeshSummary } : {})
  }, value.volume);
}

function normalizeImportedResultSummary(summary: ResultSummary): ResultSummary {
  const diagnostics = summary.diagnostics?.some((diagnostic) => diagnostic.id === IMPORTED_RESULT_DIAGNOSTIC_ID)
    ? summary.diagnostics
    : [...(summary.diagnostics ?? []), {
        id: IMPORTED_RESULT_DIAGNOSTIC_ID,
        severity: "warning" as const,
        source: "validation" as const,
        message: "Imported result provenance is unverified. Re-run the study before using it for engineering decisions.",
        suggestedActions: ["Re-run the study locally"]
      }];
  const normalized = {
    ...summary,
    provenance: importedResultProvenance(summary.provenance),
    diagnostics
  };
  return isStructuralResultSummary(summary)
    ? { ...normalized, failureAssessment: assessResultFailure(summary) }
    : normalized;
}

/** The range of the values themselves, whatever range was stored with them. */
function withFieldRange(field: ResultField): ResultField {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  const consider = (value: number) => {
    if (value < min) min = value;
    if (value > max) max = value;
  };
  for (const value of field.values) consider(value);
  for (const sample of field.samples ?? []) consider(sample.value);
  return { ...field, ...(min <= max ? { min, max } : {}) };
}

function importedResultProvenance(original: ResultProvenance | undefined): ResultProvenance {
  const unrecorded: ResultProvenance = { kind: "local_estimate", solver: IMPORTED_PROJECT_SOLVER, meshSource: "unknown", resultSource: "generated", units: "unknown" };
  return { ...(original ?? unrecorded), importedFromFile: true };
}

function importedResultNumericCount(fields: ResultField[], variants: RunVariantResult[]): number {
  let count = 0;
  const addFields = (items: ResultField[]) => {
    for (const field of items) {
      count += field.values.length;
      count += field.tensorValues?.length ?? 0;
      count += (field.vectors?.length ?? 0) * 3;
      count += (field.samples?.length ?? 0) * 10;
      if (count > MAX_IMPORTED_RESULT_NUMBERS) return;
    }
  };
  addFields(fields);
  for (const variant of variants) {
    addFields(variant.fields);
    if (count > MAX_IMPORTED_RESULT_NUMBERS) break;
  }
  return count;
}

function parseSolverMeshSummary(value: unknown): LocalResultBundle["solverMeshSummary"] | undefined {
  if (!isRecord(value) || value.source !== "core_solver") return undefined;
  if (typeof value.nodes !== "number" || !Number.isInteger(value.nodes) || value.nodes <= 0) return undefined;
  if (typeof value.elements !== "number" || !Number.isInteger(value.elements) || value.elements <= 0) return undefined;
  return {
    nodes: value.nodes,
    elements: value.elements,
    warnings: Array.isArray(value.warnings) ? value.warnings.filter((warning): warning is string => typeof warning === "string") : [],
    source: "core_solver"
  };
}

function parseSurfaceDistances(value: unknown, nodes: number): { distancesMm?: SolverSurfaceMesh["distancesMm"] } {
  if (!isRecord(value)) return {};
  const kept = (["corner", "held_edge"] as const).flatMap((place) => {
    const distances = value[place];
    return Array.isArray(distances) && distances.length === nodes && distances.every((distance) => typeof distance === "number" && distance >= 0) ? [[place, distances]] : [];
  });
  return kept.length ? { distancesMm: Object.fromEntries(kept) } : {};
}

function parseSolverSurfaceMesh(value: unknown): LocalResultBundle["surfaceMesh"] | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== "string") return undefined;
  if (!Array.isArray(value.nodes) || !Array.isArray(value.triangles)) return undefined;
  if (value.nodes.length > MAX_IMPORTED_SURFACE_NODES || value.triangles.length > MAX_IMPORTED_SURFACE_TRIANGLES) return undefined;
  const nodes = value.nodes.filter(isVector3);
  const triangles = value.triangles.filter((triangle): triangle is [number, number, number] =>
    Array.isArray(triangle) &&
    triangle.length === 3 &&
    triangle.every((node) => Number.isInteger(node) && node >= 0)
  );
  if (nodes.length !== value.nodes.length || triangles.length !== value.triangles.length) return undefined;
  if (triangles.some((triangle) => triangle.some((node) => node >= nodes.length))) return undefined;
  const volumeNodeCount = value.volumeNodeCount;
  if (volumeNodeCount !== undefined && !Number.isSafeInteger(volumeNodeCount)) return undefined;
  // Without a map every surface node is its own volume node. A map may repeat
  // a volume node on a material interface, so only its entries are bounded.
  if (typeof volumeNodeCount === "number" && !Array.isArray(value.nodeMap) && volumeNodeCount < nodes.length) return undefined;
  // nodeMap maps surface-node ordinals to volume-node ids. Interior nodes
  // make those ids larger than nodes.length; they are not surface indices.
  if (Array.isArray(value.nodeMap) && (
    value.nodeMap.length !== nodes.length ||
    value.nodeMap.some((node) => !Number.isInteger(node) || node < 0 || (typeof volumeNodeCount === "number" && node >= volumeNodeCount))
  )) return undefined;
  return {
    id: value.id,
    nodes,
    triangles,
    coordinateSpace: typeof value.coordinateSpace === "string" ? value.coordinateSpace : undefined,
    source: typeof value.source === "string" ? value.source : undefined,
    nodeMap: Array.isArray(value.nodeMap) && value.nodeMap.every((node) => Number.isInteger(node) && node >= 0)
      ? value.nodeMap
      : undefined,
    volumeNodeCount: typeof volumeNodeCount === "number"
      ? volumeNodeCount
      : undefined,
    ...parseSurfaceDistances(value.distancesMm, nodes.length)
  };
}

function parseDeformationScaleMode(value: unknown): DeformationScaleMode {
  if (value === "true_scale") return value;
  return isRecord(value) && isDeformationFactor(value.factor) ? { factor: value.factor } : "fit";
}

export function parseUiSnapshot(value: unknown): WorkspaceUiSnapshot | null {
  if (!isRecord(value)) return null;
  return normalizeUiRunState({
    activeStep: readEnum(value.activeStep, STUDY_STEPS, "model"),
    homeRequested: value.homeRequested === true,
    selectedFaceId: typeof value.selectedFaceId === "string" ? value.selectedFaceId : null,
    selectedLoadPoint: isVector3(value.selectedLoadPoint) ? value.selectedLoadPoint : null,
    selectedPayloadObject: parsePayloadObject(value.selectedPayloadObject),
    themeMode: readEnum(value.themeMode, THEMES, "dark"),
    projectionMode: readEnum(value.projectionMode, PROJECTION_MODES, "perspective"),
    resultMode: readEnum(value.resultMode, RESULT_MODES, "stress"),
    selectedModeIndex: Math.max(1, Math.min(MAX_MODE_COUNT, Math.trunc(readFiniteNumber(value.selectedModeIndex, 1)))),
    stressComponent: readEnum(value.stressComponent, STRESS_COMPONENTS, "von_mises"),
    resultColorScaleSettings: parseResultColorScaleSettings(value.resultColorScaleSettings),
    scaleToLimit: value.scaleToLimit === true,
    showDeformed: value.showDeformed === true,
    showDimensions: value.showDimensions === true,
    sectionPlane: parseSectionPlane(value.sectionPlane),
    stressExaggeration: readFiniteNumber(value.stressExaggeration, 1.8),
    deformationScaleMode: parseDeformationScaleMode(value.deformationScaleMode),
    showElementEdges: value.showElementEdges === true,
    resultFrameIndex: Math.max(0, Math.trunc(readFiniteNumber(value.resultFrameIndex, 0))),
    resultPlaybackFps: clamp(readFiniteNumber(value.resultPlaybackFps, 12), 1, 60),
    resultPlaybackReverseLoop: value.resultPlaybackReverseLoop === true,
    draftLoadType: readEnum(value.draftLoadType, LOAD_TYPES, "force"),
    draftLoadValue: readFiniteNumber(value.draftLoadValue, 500),
    draftLoadDirection: isVector3(value.draftLoadDirection) ? value.draftLoadDirection : readEnum(value.draftLoadDirection, LOAD_DIRECTION_LABELS, "-Z"),
    sampleModel: readEnum(value.sampleModel, SAMPLE_MODELS, "bracket"),
    sampleAnalysisType: readEnum(value.sampleAnalysisType, STUDY_ANALYSIS_TYPES, "static_stress"),
    activeRunId: typeof value.activeRunId === "string" ? value.activeRunId : "",
    completedRunId: typeof value.completedRunId === "string" ? value.completedRunId : "",
    runProgress: clamp(readFiniteNumber(value.runProgress, 0), 0, 100),
    resultsOutdatedBy: typeof value.resultsOutdatedBy === "string" ? value.resultsOutdatedBy : null,
    undoStack: parseProjectArray(value.undoStack),
    redoStack: parseProjectArray(value.redoStack),
    status: typeof value.status === "string" ? value.status : "Ready",
    logs: parseLogEntries(value.logs)
  });
}

function parseResultColorScaleSettings(value: unknown): ResultColorScaleSettings {
  if (!isRecord(value)) return {};
  const settings: ResultColorScaleSettings = {};
  for (const [key, candidate] of Object.entries(value)) {
    if (!key || !isRecord(candidate)) continue;
    const rangeMode = candidate.rangeMode === "manual" ? "manual" : "auto";
    const bands = candidate.bands === "bands8" ? "bands8" : "continuous";
    const manualMin = typeof candidate.manualMin === "number" && Number.isFinite(candidate.manualMin) ? candidate.manualMin : undefined;
    const manualMax = typeof candidate.manualMax === "number" && Number.isFinite(candidate.manualMax) ? candidate.manualMax : undefined;
    settings[key] = {
      rangeMode,
      bands,
      ...(manualMin !== undefined ? { manualMin } : {}),
      ...(manualMax !== undefined ? { manualMax } : {})
    };
  }
  return settings;
}

function parseSectionPlane(value: unknown): SectionPlaneState | undefined {
  if (!isRecord(value)) return undefined;
  return {
    enabled: value.enabled === true,
    axis: readEnum(value.axis, SECTION_PLANE_AXES, "x"),
    offset: clamp(readFiniteNumber(value.offset, 0.5), 0, 1),
    flipped: value.flipped === true
  };
}

function normalizeUiRunState(ui: WorkspaceUiSnapshot): WorkspaceUiSnapshot {
  const runProgress = ui.runProgress > 0 && ui.runProgress < 100 ? 0 : ui.runProgress;
  const logs = ui.logs.slice(0, WORKSPACE_LOG_LIMIT);
  return runProgress === ui.runProgress && logs.length === ui.logs.length ? ui : { ...ui, runProgress, logs };
}

export function parseDisplayModel(value: unknown): DisplayModel | null {
  const parsed = safeParseLocalPayload(DisplayModelSchema, value);
  return parsed.success ? parsed.data : null;
}

function parseLogEntries(value: unknown): WorkspaceLogEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): WorkspaceLogEntry[] => {
    if (typeof item === "string") return [{ message: item, at: Date.now() }];
    if (isRecord(item) && typeof item.message === "string") {
      return [{ message: item.message, at: readFiniteNumber(item.at, Date.now()) }];
    }
    return [];
  }).slice(0, WORKSPACE_LOG_LIMIT);
}

function parseProjectArray(value: unknown): Project[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = safeParseLocalProject(item);
    return parsed.success ? [parsed.data] : [];
  }).slice(-30);
}

function readEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function readFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isVector3(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === "number" && Number.isFinite(item));
}

function parsePayloadObject(value: unknown): PayloadObjectSelection | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.label !== "string" || !isVector3(value.center)) return null;
  return {
    id: value.id,
    label: value.label,
    center: value.center,
    ...(typeof value.volumeM3 === "number" && Number.isFinite(value.volumeM3) && value.volumeM3 > 0 ? { volumeM3: value.volumeM3 } : {}),
    ...(value.volumeSource === "mesh" || value.volumeSource === "step" || value.volumeSource === "bounds-fallback" || value.volumeSource === "manual" ? { volumeSource: value.volumeSource } : {}),
    ...(value.volumeStatus === "available" || value.volumeStatus === "estimated" || value.volumeStatus === "unknown" ? { volumeStatus: value.volumeStatus } : {})
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function isNewerOrSameTimestamp(candidate: string, baseline: string): boolean {
  const candidateTime = Date.parse(candidate);
  const baselineTime = Date.parse(baseline);
  if (!Number.isFinite(candidateTime) || !Number.isFinite(baselineTime)) return true;
  return candidateTime >= baselineTime;
}
