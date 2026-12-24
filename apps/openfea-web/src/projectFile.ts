import { projectForStorage } from "@openfea/schema";
import type { DisplayModel, Project, ResultField, ResultSummary, ResultVolumeMesh, ResultVolumeState, RunVariantRef, RunVariantResult } from "@openfea/schema";
import { withoutVolume } from "./resultVolume";
import { withFileVolume, type FileResultVolume } from "./resultVolumeFile";

export interface SolverSurfaceMesh {
  id: string;
  nodes: [number, number, number][];
  triangles: [number, number, number][];
  coordinateSpace?: string;
  source?: string;
  nodeMap?: number[];
  volumeNodeCount?: number;
  /** For each node the distances past which its stress is left out around the places where it belongs to the mesh. Absent in results of earlier versions. */
  distancesMm?: { corner?: number[]; held_edge?: number[] };
}

export interface EmbeddedModelFile {
  filename: string;
  contentType: string;
  size: number;
  contentBase64: string;
}

export interface SolverMeshStatistics {
  nodes: number;
  elements: number;
  warnings: string[];
  source: "core_solver";
}

export interface LocalResultBundle {
  activeRunId?: string;
  completedRunId?: string;
  summary: ResultSummary;
  fields: ResultField[];
  variants?: RunVariantResult[];
  variantRefs?: RunVariantRef[];
  activeVariantId?: string;
  surfaceMesh?: SolverSurfaceMesh;
  /** The solid mesh and the values of the shown variant on it. In memory and in browser storage only. */
  volumeMesh?: ResultVolumeMesh;
  volumeStates?: ResultVolumeState[];
  /** The same values, for every variant, in a project file. */
  volume?: FileResultVolume;
  solverMeshSummary?: SolverMeshStatistics;
}

export interface LocalProjectFile {
  format: "openfea-local-project";
  version: 2;
  savedAt: string;
  project: Project;
  displayModel: DisplayModel;
  /** The study that was open. Absent in files from before projects could hold several. */
  activeStudyId?: string;
  /** Results of the project's first study. */
  results?: LocalResultBundle;
  /** Results of its other studies. */
  studyResults?: StudyResultBundle[];
}

export interface StudyResultBundle extends LocalResultBundle {
  studyId: string;
}

/** A project's results as a file holds them, from results by study id. */
export function projectFileResults(project: Project, bundles: Readonly<Record<string, LocalResultBundle | undefined>>): Pick<LocalProjectFile, "results" | "studyResults"> {
  const [first, ...others] = project.studies;
  const results = first && bundles[first.id];
  const studyResults = others.flatMap((study): StudyResultBundle[] => {
    const bundle = bundles[study.id];
    return bundle ? [{ studyId: study.id, ...bundle }] : [];
  });
  return { ...(results ? { results } : {}), ...(studyResults.length ? { studyResults } : {}) };
}

export function resultBundlesByStudy({ project, results, studyResults }: Pick<LocalProjectFile, "project" | "results" | "studyResults">): Record<string, LocalResultBundle> {
  const bundles: Record<string, LocalResultBundle> = {};
  if (results && project.studies[0]) bundles[project.studies[0].id] = results;
  for (const { studyId, ...bundle } of studyResults ?? []) bundles[studyId] = bundle;
  return bundles;
}

export async function portableResultBundle(
  results: LocalResultBundle,
  loadVariant: (runId: string, variantId: string) => Promise<RunVariantResult>
): Promise<LocalResultBundle> {
  if (!results.variantRefs?.length) return results;
  const variants = new Map((results.variants ?? []).map((variant) => [variant.id, variant]));
  const runId = results.completedRunId || results.activeRunId;
  // Resolve sequentially to avoid concurrent IndexedDB copies of large transient cases.
  for (const reference of results.variantRefs) {
    if (variants.has(reference.id)) continue;
    if (!runId) throw new Error(`Cannot save ${reference.name}: its results are missing. Run the simulation again.`);
    const variant = await loadVariant(runId, reference.id);
    if (variant.id !== reference.id) throw new Error(`Cannot save ${reference.name}: the stored result belongs to a different case.`);
    variants.set(reference.id, variant);
  }
  return {
    ...results,
    variants: [...variants.values()],
    // Portable cases must remain available in memory when switching cases after import.
    variantRefs: results.variantRefs.map(({ persistedSeparately: _persistedSeparately, summary: _summary, ...reference }) => reference)
  };
}

export function buildLocalProjectFile(
  project: Project,
  displayModel: DisplayModel,
  savedAt = new Date().toISOString(),
  results?: LocalResultBundle,
  { activeStudyId, studyResults, volumes = "omit" }: Pick<LocalProjectFile, "activeStudyId" | "studyResults"> & { volumes?: "omit" | "include" } = {}
): LocalProjectFile {
  const projectWithEmbeddedModel = embedDisplayModelFileIfNeeded(project, displayModel);
  const asJson = volumes === "include" ? withFileVolume : withoutVolume;
  return {
    format: "openfea-local-project",
    version: 2,
    savedAt,
    project: { ...projectForStorage(projectWithEmbeddedModel), updatedAt: savedAt },
    displayModel,
    ...(activeStudyId ? { activeStudyId } : {}),
    ...(results ? { results: asJson(results) } : {}),
    ...(studyResults?.length ? { studyResults: studyResults.map((bundle) => asJson(bundle)) } : {})
  };
}

export function embedUploadedModelFile(project: Project, embeddedModel: EmbeddedModelFile): Project {
  const targetIndex = project.geometryFiles.findIndex((geometry) =>
    geometry.filename === embeddedModel.filename && geometry.metadata.source === "local-upload"
  );
  const fallbackIndex = project.geometryFiles.findIndex((geometry) => geometry.metadata.source === "local-upload");
  const geometryIndex = targetIndex >= 0 ? targetIndex : fallbackIndex;
  if (geometryIndex < 0) return project;

  return {
    ...project,
    geometryFiles: project.geometryFiles.map((geometry, index) =>
      index === geometryIndex
        ? {
            ...geometry,
            metadata: {
              ...geometry.metadata,
              embeddedModel
            }
          }
        : geometry
    )
  };
}

function embedDisplayModelFileIfNeeded(project: Project, displayModel: DisplayModel): Project {
  const sourceFile = displayModel.visualMesh ?? (displayModel.nativeCad?.contentBase64 ? displayModel.nativeCad : undefined);
  if (!sourceFile?.contentBase64) return project;

  const geometry = project.geometryFiles.find((item) => item.filename === sourceFile.filename && item.metadata.source === "local-upload")
    ?? project.geometryFiles.find((item) => item.metadata.source === "local-upload");
  if (!geometry || hasEmbeddedModelFile(geometry.metadata.embeddedModel)) return project;

  return embedUploadedModelFile(project, {
    filename: sourceFile.filename,
    contentType: typeof geometry.metadata.contentType === "string" ? geometry.metadata.contentType : contentTypeForFilename(sourceFile.filename),
    size: typeof geometry.metadata.originalSize === "number" ? geometry.metadata.originalSize : decodedBase64ByteLength(sourceFile.contentBase64),
    contentBase64: sourceFile.contentBase64
  });
}

function hasEmbeddedModelFile(value: unknown): value is EmbeddedModelFile {
  if (!value || typeof value !== "object") return false;
  const embedded = value as Partial<EmbeddedModelFile>;
  return (
    typeof embedded.filename === "string" &&
    typeof embedded.contentType === "string" &&
    typeof embedded.size === "number" &&
    typeof embedded.contentBase64 === "string" &&
    embedded.contentBase64.length > 0
  );
}

function contentTypeForFilename(filename: string): string {
  const extension = filename.trim().split(".").pop()?.toLowerCase();
  if (extension === "stl") return "model/stl";
  if (extension === "obj") return "model/obj";
  if (extension === "step" || extension === "stp") return "model/step";
  return "application/octet-stream";
}

function decodedBase64ByteLength(contentBase64: string): number {
  const normalized = contentBase64.trim();
  if (!normalized) return 0;
  const padding = normalized.endsWith("==") ? 2 : normalized.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((normalized.length * 3) / 4) - padding);
}

export function suggestedProjectFilename(projectName: string): string {
  const slug = projectName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "openfea-project"}.openfea.json`;
}
