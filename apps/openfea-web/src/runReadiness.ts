import { boundaryEntryName, diagnostic, LOAD_DEFINITIONS, STUDY_TYPES, validateStudy, type StudyDiagnostic, type StudyValidationContext } from "@openfea/study-core";
import type { Constraint, CustomMaterial, DisplayModel, Load, Project, Study } from "@openfea/schema";
import { bearingProblem } from "./bearingFaces";
import { isPreviewOnlyGeometry, PREVIEW_ONLY_GEOMETRY_NOTICE } from "./geometryFormats";
import { storedLoadDirectionVector } from "./loadPreview";
import { hasCountedMesh } from "./meshMaker";
import { stepGeometryMetadataForProject, stepGeometryNeedsRepair } from "./stepGeometryState";
import { displayFacesForEntry } from "./supportDescriptions";
import { loadDisplayLabels, storedEntryLabel, supportDisplayLabels } from "./supportLabels";

/**
 * Whether a real mesh exists for the study's current inputs. A study can carry
 * `status: "complete"` with only a preset estimate or a seeded sample summary
 * (no counts from a mesher), which is no mesh. Only a mesher-produced summary
 * (structured Core grid, our own mesher, or Gmsh in an older project) or a stored volume mesh counts.
 */
export function studyHasGeneratedMesh(study: Pick<Study, "meshSettings">): boolean {
  if (study.meshSettings.status !== "complete") return false;
  const summary = study.meshSettings.summary;
  if (hasCountedMesh(summary)) return true;
  const artifacts = summary?.artifacts as Record<string, unknown> | undefined;
  return Boolean(artifacts?.actualCoreModel);
}

export interface PartContext extends StudyValidationContext {
  displayModel?: DisplayModel | null;
}

/** Samples and older files store no labels, and a problem names its entry by the one on screen. */
function withEntryLabels(study: Study): Study {
  if ([...study.constraints, ...study.loads].every(storedEntryLabel)) return study;
  const labelled = <Entry extends Constraint | Load>(entries: Entry[], labels: Map<string, string>) => entries.map((entry) => ({ ...entry, parameters: { ...entry.parameters, label: labels.get(entry.id) } }));
  return { ...study, constraints: labelled(study.constraints, supportDisplayLabels(study.constraints)), loads: labelled(study.loads, loadDisplayLabels(study.loads)) } as Study;
}

/**
 * What keeps a study from running: what the study says itself, and what only
 * the faces of the part show. Every problem a user can put right before a run
 * belongs here. The solver throws for the rest, which a run reports.
 */
export function studyDiagnostics(stored: Study, customMaterials: readonly CustomMaterial[] = [], { displayModel, ...context }: PartContext = {}): StudyDiagnostic[] {
  const study = withEntryLabels(stored);
  const partFaces = displayModel?.faces ?? [];
  return [...validateStudy(study, customMaterials, context), ...study.loads.flatMap((load) => {
    // Any other load of this kind is refused for its study already.
    if (!LOAD_DEFINITIONS[load.type].acrossCylinder || !STUDY_TYPES[study.type].loadTypes.some((type) => type === load.type)) return [];
    const problem = bearingProblem(displayFacesForEntry(study, displayModel ?? undefined, load), storedLoadDirectionVector(load), partFaces);
    return problem ? [diagnostic("loads", `bearing-load-face-${load.id}`, `Bearing load ${boundaryEntryName(load)}: ${problem}`, load.id)] : [];
  })];
}

/** Why the part cannot be meshed or solved as it is. A part that has a mesh is judged by that. */
export function geometryProblems(project: Pick<Project, "geometryFiles">, displayModel: DisplayModel, study: Pick<Study, "meshSettings"> | null): string[] {
  if ((study?.meshSettings.summary?.artifacts as Record<string, unknown> | undefined)?.actualCoreModel) return [];
  return [
    ...(stepGeometryNeedsRepair(project)
      ? [stepGeometryMetadataForProject(project)?.message ?? "The STEP file has open or damaged faces, so it is not a solid body."]
      : []),
    ...(isPreviewOnlyGeometry(displayModel) ? [PREVIEW_ONLY_GEOMETRY_NOTICE] : [])
  ];
}
