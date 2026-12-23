import type { DisplayModel, Project, Study, SupportedStudyType } from "@openfea/schema";
import { STUDY_ANALYSIS_TYPES, safeParseLocalProject } from "@openfea/schema";
import { bracketDemoProject, bracketDisplayModel } from "@openfea/samples";
import { createStudy, STUDY_TYPES } from "@openfea/study-core";
import { stlDimensionsFromBase64 } from "@openfea/units";
import { parseDisplayModel, parseResultBundle, parseStudyResults } from "./appPersistence";
import { BRACKET_DISPLAY_FACES } from "./bracketDisplayGeometry";
import { BLOCK_SAMPLE_DIMENSIONS, BLOCK_SAMPLE_FACES, blockSampleGeometry } from "./blockSampleGeometry";
import { BRACKET_CORE_CLOUD_GEOMETRY } from "./bracketGeometryMigration";
import type { EmbeddedModelFile } from "./projectFile";
import { meshSettingsWithoutMesh } from "./meshLocalSizing";
import { refreshSampleGeometry } from "./sampleGeometryMigration";
import { sampleStudySetup } from "./sampleStudies";
import type { SampleAnalysisType, SampleModelId, SampleProjectResponse } from "./lib/api";

const SAMPLE_ANALYSIS_TYPES: readonly SampleAnalysisType[] = STUDY_ANALYSIS_TYPES;
const SAMPLE_BODY_ID = "body-bracket";

const SAMPLE_META: Record<SampleModelId, { projectName: string; modelName: string; filename: string; displayName: string }> = {
  bracket: { projectName: "Bracket Demo", modelName: "Bracket", filename: "bracket-demo.step", displayName: "bracket demo body" },
  plate: { projectName: "Beam Demo", modelName: "Beam", filename: "end-loaded-beam.step", displayName: "end loaded beam assembly" },
  cantilever: { projectName: "Cantilever Demo", modelName: "Cantilever", filename: "cantilever-beam.step", displayName: "cantilever demo body" },
  column: { projectName: "Column Demo", modelName: "Column", filename: "slender-column.step", displayName: "column demo body" }
};

/** Every sample names its faces the same way, whichever of its faces they are. */
const SAMPLE_SELECTION_IDS: Record<string, string> = {
  "face-base-left": "selection-fixed-face",
  "face-load-top": "selection-load-face",
  "face-web-front": "selection-web-face",
  "face-base-bottom": "selection-base-face"
};

export async function createLocalSampleProject(sample: SampleModelId = "bracket", analysisTypeOrNow: SampleAnalysisType | string = "static_stress", maybeNow?: string): Promise<SampleProjectResponse> {
  const hasAnalysisType = isSampleAnalysisType(analysisTypeOrNow);
  const analysisType: SampleAnalysisType = hasAnalysisType ? analysisTypeOrNow : "static_stress";
  const now = hasAnalysisType ? maybeNow ?? new Date().toISOString() : analysisTypeOrNow;
  const meta = SAMPLE_META[sample];
  const displayModel = sampleDisplayModelFor(sample);
  const displayModelRef = `${bracketDemoProject.id}/geometry/${sample}-display.json`;

  const project: Project = {
    ...bracketDemoProject,
    name: sampleProjectName(meta.modelName, analysisType),
    unitSystem: "SI",
    geometryFiles: [{
      id: `geom-${sample}-${bracketDemoProject.id}`,
      projectId: bracketDemoProject.id,
      filename: meta.filename,
      localPath: `samples/${meta.filename}`,
      artifactKey: displayModelRef,
      status: "ready",
      metadata: {
        source: "sample",
        sampleModel: sample,
        sampleAnalysisType: analysisType,
        displayModelRef,
        bodyCount: displayModel.bodyCount,
        faceCount: displayModel.faces.length,
        coreCloudGeometry: displayModel.coreCloudGeometry
      }
    }],
    studies: [createSampleStudy(sample, analysisType, displayModel)],
    createdAt: now,
    updatedAt: now
  };
  return { project, displayModel, message: sampleProjectMessage(meta.projectName, analysisType) };
}

function createSampleStudy(sample: SampleModelId, analysisType: SampleAnalysisType, displayModel: DisplayModel): Study {
  const { modelName } = SAMPLE_META[sample];
  const setup = sampleStudySetup(sample, analysisType);
  const study = createStudy(analysisType, {
    id: "study-bracket-static",
    projectId: bracketDemoProject.id,
    geometryScope: [{ bodyId: SAMPLE_BODY_ID, entityType: "body", entityId: SAMPLE_BODY_ID, label: modelName }],
    namedSelections: sampleSelections(sample, modelName, displayModel)
  });
  return {
    ...study,
    materialAssignments: [{ id: "assign-sample-material", materialId: setup.materialId, selectionRef: "selection-body-bracket", status: "complete" }],
    constraints: setup.constraints,
    loads: setup.loads,
    ...("loadCases" in study ? { loadCases: [defaultLoadCase(setup.loads.map((load) => load.id))] } : {}),
    // Ready to run: the run builds the mesh it needs.
    meshSettings: { preset: "medium", status: "complete" },
    solverSettings: { ...study.solverSettings, ...setup.solverSettings }
  } as Study;
}

function sampleSelections(sample: SampleModelId, modelName: string, displayModel: DisplayModel): Study["namedSelections"] {
  return [
    {
      id: "selection-body-bracket",
      name: `${modelName} body`,
      entityType: "body",
      geometryRefs: [{ bodyId: SAMPLE_BODY_ID, entityType: "body", entityId: SAMPLE_BODY_ID, label: modelName }],
      fingerprint: "body-bracket-v1"
    },
    ...displayModel.faces.map((face) => ({
      id: SAMPLE_SELECTION_IDS[face.id] ?? `selection-${face.id}`,
      name: face.label,
      entityType: "face" as const,
      geometryRefs: [{ bodyId: SAMPLE_BODY_ID, entityType: "face" as const, entityId: face.id, label: face.label }],
      fingerprint: `${face.id}-${sample}-v1`
    }))
  ];
}

function isSampleAnalysisType(value: string): value is SampleAnalysisType {
  return SAMPLE_ANALYSIS_TYPES.some((analysisType) => analysisType === value);
}

function sampleProjectName(modelName: string, analysisType: SampleAnalysisType): string {
  return analysisType === "static_stress" ? `${modelName} Demo` : `${modelName} ${STUDY_TYPES[analysisType].label} Demo`;
}

function sampleProjectMessage(projectName: string, analysisType: SampleAnalysisType): string {
  return analysisType === "static_stress" ? `${projectName} loaded.` : `${projectName} ${STUDY_TYPES[analysisType].label.toLowerCase()} sample loaded.`;
}

export function createLocalBlankProject(now = new Date().toISOString()): SampleProjectResponse {
  const projectId = `project-${newLocalId()}`;
  return {
    project: {
      id: projectId,
      name: "Untitled Project",
      schemaVersion: bracketDemoProject.schemaVersion,
      unitSystem: "SI",
      geometryFiles: [],
      studies: [],
      createdAt: now,
      updatedAt: now
    },
    displayModel: {
      id: "display-blank",
      name: "No model loaded",
      bodyCount: 0,
      faces: []
    },
    message: "Blank project created."
  };
}

/** An empty study of `type` on the project's model, with a selection for its body and each of its faces. */
export function createLocalStudy<Type extends SupportedStudyType>(type: Type, project: Project, displayModel: DisplayModel, studyId = `study-${newLocalId()}`): Extract<Study, { type: Type }> {
  const geometry = project.geometryFiles[0];
  const bodyLabel = `${geometry ? baseNameForModel(geometry.filename) : displayModel.name || "model"} body`;
  return createStudy(type, {
    id: studyId,
    projectId: project.id,
    geometryScope: displayModel.bodyCount > 0
      ? [{ bodyId: "body-uploaded", entityType: "body", entityId: "body-uploaded", label: bodyLabel }]
      : [],
    namedSelections: displayModel.bodyCount > 0 ? namedSelectionsForDisplayModel(bodyLabel, displayModel) : []
  });
}

export function openLocalProjectPayload(payload: unknown): SampleProjectResponse {
  const candidate = hasObjectKey(payload, "project") ? payload.project : payload;
  const parsed = safeParseLocalProject(candidate);
  if (!parsed.success) throw new Error("The selected file is not a valid OpenFEA project JSON.");

  const displayModel = (hasObjectKey(payload, "displayModel") ? parseDisplayModel(payload.displayModel) : null)
    ?? displayModelForProject(parsed.data);
  const results = hasObjectKey(payload, "results") ? parseResultBundle(payload.results) : undefined;
  const studyResults = hasObjectKey(payload, "studyResults") ? parseStudyResults(payload.studyResults, parsed.data) : [];
  const activeStudyId = hasObjectKey(payload, "activeStudyId") && typeof payload.activeStudyId === "string" ? payload.activeStudyId : undefined;
  // One-time migration diagnostic (B5): the schema silently normalizes the
  // retired cloud backend to "auto" at parse time, so detect it on the RAW
  // payload and tell the user honestly instead of migrating in silence.
  const migrationNote = carriesRetiredCloudBackend(candidate) ? ` ${RETIRED_CLOUD_BACKEND_MIGRATION_NOTE}` : "";
  // Core mesh artifacts are an in-memory optimization produced by the local
  // mesher, not a trusted part of an imported project.  Never let a project
  // file supply the model that will be solved and reported as computed FEA.
  // Clearing the mesh state makes the normal run flow regenerate it from the
  // imported geometry and the current study inputs.
  const importedProject = discardImportedCoreMeshArtifacts(parsed.data);
  const { project, displayModel: refreshedModel, correction } = refreshSampleGeometry(importedProject, displayModel);
  const meshDiscarded = importedProject !== parsed.data;
  return {
    project: markRecordsFromFile(project),
    displayModel: refreshedModel ?? displayModel,
    ...(activeStudyId ? { activeStudyId } : {}),
    ...(results ? { results } : {}),
    ...(studyResults.length ? { studyResults } : {}),
    ...(correction ? { resultsOutdatedBy: correction.resultsOutdatedBy } : {}),
    message: `${parsed.data.name} opened from local file.${migrationNote}${correction ? ` ${correction.note}` : ""}${meshDiscarded ? ` ${IMPORTED_MESH_DISCARDED_NOTE}` : ""}`,
    ...(meshDiscarded ? { notice: IMPORTED_MESH_DISCARDED_NOTE } : {})
  };
}

/** Its convergence checks and runs are the file's own word, like its results, whatever it says about them. */
function markRecordsFromFile(project: Project): Project {
  const marked = <Entry extends object>(record: Entry) => ({ ...record, importedFromFile: true });
  return {
    ...project,
    ...(project.convergenceRecords ? { convergenceRecords: project.convergenceRecords.map(marked) } : {}),
    ...(project.runHistory ? { runHistory: project.runHistory.map(({ keptAs: _keptAs, ...record }) => marked(record)) } : {})
  };
}

/** Surfaced as a workspace notice on open (2026-09 review F13); it used to be silent. */
export const IMPORTED_MESH_DISCARDED_NOTE =
  "The saved mesh was not restored: meshes from files are made again here, so results are always solved on this browser's own mesh. The next run makes it.";

function discardImportedCoreMeshArtifacts(project: Project): Project {
  const studies = project.studies.map((study) => {
    const artifacts = study.meshSettings.summary?.artifacts as Record<string, unknown> | undefined;
    if (!artifacts || (!artifacts.actualCoreModel && !artifacts.coreModel && !artifacts.volumeMesh)) return study;
    return {
      ...study,
      meshSettings: meshSettingsWithoutMesh(study.meshSettings)
    };
  });
  return studies.every((study, index) => study === project.studies[index]) ? project : { ...project, studies };
}

export const RETIRED_CLOUD_BACKEND_MIGRATION_NOTE =
  "Note: this project was saved with the retired OpenCAE Core Cloud backend; simulations now run locally in your browser.";

/** True when any study in the raw (pre-parse) payload pinned the retired cloud backend. */
function carriesRetiredCloudBackend(candidate: unknown): boolean {
  if (!hasObjectKey(candidate, "studies") || !Array.isArray(candidate.studies)) return false;
  return candidate.studies.some((studyValue) =>
    hasObjectKey(studyValue, "solverSettings") &&
    hasObjectKey(studyValue.solverSettings, "backend") &&
    studyValue.solverSettings.backend === "opencae_core_cloud"
  );
}

export type UploadDisplayOptions = {
  /**
   * Bounding size of a STEP import measured from its face registry at upload,
   * so the run gate never waits on the viewer's first frame to learn the
   * model's dimensions (2026-09 review D27).
   */
  stepDimensions?: NonNullable<DisplayModel["dimensions"]>;
  /**
   * Real B-rep faces derived from the STEP face registry (plan A-M3). When
   * present for a native CAD upload they replace the generic box-face
   * placeholders, so supports/loads target real faces.
   */
  stepDisplayFaces?: DisplayModel["faces"];
};

export function createLocalUploadResponse(project: Project, embeddedModel: EmbeddedModelFile, now = new Date().toISOString(), options: UploadDisplayOptions = {}): SampleProjectResponse {
  const displayModel = uploadedDisplayModelFor(embeddedModel.filename, embeddedModel.contentBase64, options);
  const artifactKey = `${project.id}/geometry/uploaded-display.json`;
  const nextProject = attachUploadedModelToProject(project, {
    geometryId: `geom-upload-${newLocalId()}`,
    filename: embeddedModel.filename,
    artifactKey,
    now,
    displayModel
  });
  const geometry = nextProject.geometryFiles[0];
  if (geometry) {
    geometry.metadata = {
      ...geometry.metadata,
      embeddedModel,
      originalSize: embeddedModel.size,
      contentType: embeddedModel.contentType
    };
  }
  const previewMessage = displayModel.visualMesh
    ? "Previewing the uploaded mesh in the viewport."
    : displayModel.nativeCad
      ? "Previewing a selectable STEP import body in the viewport."
      : "Preview is not available for this file.";
  return {
    project: nextProject,
    displayModel,
    message: `${embeddedModel.filename} opened. ${previewMessage}`
  };
}

function sampleDisplayModelFor(sample: SampleModelId): DisplayModel {
  return {
    ...bracketDisplayModel,
    id: `display-${sample}`,
    name: SAMPLE_META[sample].displayName,
    ...(sample === "bracket"
      ? { faces: BRACKET_DISPLAY_FACES, coreCloudGeometry: BRACKET_CORE_CLOUD_GEOMETRY }
      : { dimensions: BLOCK_SAMPLE_DIMENSIONS[sample], faces: BLOCK_SAMPLE_FACES[sample], coreCloudGeometry: blockSampleGeometry(sample) })
  };
}

export function uploadedDisplayModelFor(filename: string, contentBase64?: string, options: UploadDisplayOptions = {}): DisplayModel {
  const modelName = baseNameForModel(filename);
  const nativeFormat = nativeCadFormatForFilename(filename);
  const previewFormat = previewFormatForFilename(filename);
  const dimensions = previewFormat === "stl" ? stlDimensionsFromBase64(contentBase64) : undefined;
  if (nativeFormat) {
    const faces = options.stepDisplayFaces ?? [];
    return {
      id: "display-uploaded",
      name: faces.length ? `${modelName} imported body` : `${modelName} uploaded model`,
      bodyCount: faces.length ? 1 : 0,
      dimensions: options.stepDimensions ?? dimensions,
      faces,
      nativeCad: {
        format: nativeFormat,
        filename,
        contentBase64
      }
    };
  }

  if (!previewFormat || !contentBase64) {
    return {
      id: "display-uploaded",
      name: `${modelName} uploaded model`,
      bodyCount: 0,
      faces: []
    };
  }

  return {
    id: "display-uploaded",
    name: `${modelName} imported body`,
    bodyCount: 1,
    dimensions,
    faces: uploadedBoxFaces(),
    visualMesh: {
      format: previewFormat,
      filename,
      contentBase64
    }
  };
}

export function attachUploadedModelToProject(
  project: Project,
  options: { geometryId: string; filename: string; artifactKey: string; now: string; displayModel: DisplayModel }
): Project {
  const modelName = baseNameForModel(options.filename);
  const bodyLabel = `${modelName} body`;
  const studies = project.studies.map((study) => ({
    ...study,
    geometryScope: [{ bodyId: "body-uploaded", entityType: "body" as const, entityId: "body-uploaded", label: bodyLabel }],
    materialAssignments: [],
    namedSelections: namedSelectionsForDisplayModel(bodyLabel, options.displayModel),
    // Connections and local mesh sizes name faces of the replaced model.
    contacts: [],
    constraints: [],
    loads: [],
    ...((study.type === "static_stress" || study.type === "dynamic_structural")
      ? { loadCases: [defaultLoadCase()], loadCombinations: [] }
      : {}),
    meshSettings: {
      ...study.meshSettings,
      status: "not_started" as const,
      localSizing: undefined,
      meshRef: undefined,
      summary: undefined
    },
    runs: []
  }));
  return {
    ...project,
    name: projectNameForUploadedModel(project, options.filename),
    geometryFiles: [{
      id: options.geometryId,
      projectId: project.id,
      filename: options.filename,
      localPath: `uploads/${options.filename}`,
      artifactKey: options.artifactKey,
      status: "ready",
      metadata: {
        source: "local-upload",
        nativeCadImport: Boolean(options.displayModel.nativeCad),
        displayModelRef: options.artifactKey,
        previewFormat: options.displayModel.visualMesh?.format ?? options.displayModel.nativeCad?.format,
        bodyCount: options.displayModel.bodyCount,
        faceCount: options.displayModel.faces.length
      }
    }],
    studies,
    convergenceRecords: undefined,
    updatedAt: options.now
  };
}

function projectNameForUploadedModel(project: Project, filename: string): string {
  const modelName = baseNameForModel(filename);
  const projectName = normalizeProjectName(project.name);
  if (!projectName || projectName === "Untitled Project") return modelName;

  const previousUpload = project.geometryFiles.find((geometry) => geometry.metadata.source === "local-upload");
  if (previousUpload && projectName === normalizeProjectName(baseNameForModel(previousUpload.filename))) return modelName;

  return project.name;
}

function normalizeProjectName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

function defaultLoadCase(loadIds: string[] = []) {
  return { id: "case-default", name: "Default", enabled: true, loadIds };
}

function namedSelectionsForDisplayModel(bodyLabel: string, displayModel: DisplayModel) {
  const bodySelection = {
    id: "selection-body-uploaded",
    name: bodyLabel,
    entityType: "body" as const,
    geometryRefs: [{ bodyId: "body-uploaded", entityType: "body" as const, entityId: "body-uploaded", label: bodyLabel }],
    fingerprint: `body-uploaded-${bodyLabel}`
  };
  const faceSelections = displayModel.faces.map((face) => ({
    id: `selection-${face.id}`,
    name: face.label,
    entityType: "face" as const,
    geometryRefs: [{ bodyId: "body-uploaded", entityType: "face" as const, entityId: face.id, label: face.label }],
    fingerprint: `${face.id}-${face.label}`
  }));
  return [bodySelection, ...faceSelections];
}

function uploadedBoxFaces(): DisplayModel["faces"] {
  return [
    { id: "face-upload-top", label: "Top face", color: "#f59e0b", center: [0, 0.72, 0], normal: [0, 1, 0], stressValue: 72 },
    { id: "face-upload-bottom", label: "Bottom face", color: "#4da3ff", center: [0, -0.72, 0], normal: [0, -1, 0], stressValue: 48 },
    { id: "face-upload-front", label: "Front face", color: "#22c55e", center: [0, 0, 0.52], normal: [0, 0, 1], stressValue: 64 },
    { id: "face-upload-back", label: "Back face", color: "#64748b", center: [0, 0, -0.52], normal: [0, 0, -1], stressValue: 54 },
    { id: "face-upload-left", label: "Left face", color: "#8b949e", center: [-1.1, 0, 0], normal: [-1, 0, 0], stressValue: 58 },
    { id: "face-upload-right", label: "Right face", color: "#8b949e", center: [1.1, 0, 0], normal: [1, 0, 0], stressValue: 84 }
  ];
}

function displayModelForProject(project: Project): DisplayModel {
  const sample = normalizeSampleId(project.geometryFiles[0]?.metadata.sampleModel);
  if (project.geometryFiles.length) return sampleDisplayModelFor(sample);
  return { id: "display-blank", name: "No model loaded", bodyCount: 0, faces: [] };
}

function normalizeSampleId(value: unknown): SampleModelId {
  return typeof value === "string" && Object.hasOwn(SAMPLE_META, value) ? value as SampleModelId : "bracket";
}

function nativeCadFormatForFilename(filename: string): "step" | undefined {
  const extension = filename.trim().split(".").pop()?.toLowerCase();
  if (extension === "step" || extension === "stp") return "step";
  return undefined;
}

function previewFormatForFilename(filename: string): "stl" | "obj" | undefined {
  const extension = filename.trim().split(".").pop()?.toLowerCase();
  if (extension === "stl" || extension === "obj") return extension;
  return undefined;
}

function baseNameForModel(filename: string): string {
  const safeName = filename.trim().split(/[\\/]/).pop() || "Uploaded model";
  const withoutExtension = safeName.replace(/\.[^.]+$/, "");
  return withoutExtension || "Uploaded model";
}

function hasObjectKey<Key extends string>(value: unknown, key: Key): value is Record<Key, unknown> {
  return Boolean(value && typeof value === "object" && key in value);
}

function newLocalId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
