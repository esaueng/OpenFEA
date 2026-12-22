import type { DisplayModel, Project } from "@openfea/schema";
import { BLOCK_SAMPLE_FACES, blockSampleGeometry } from "./blockSampleGeometry";
import { BRACKET_DISPLAY_FACES } from "./bracketDisplayGeometry";
import { BRACKET_GEOMETRY_MIGRATION_NOTE, BRACKET_RESULTS_OUTDATED, deepEquals, refreshBracketSampleGeometry } from "./bracketGeometryMigration";
import { isManagedNamedSelection } from "./namedSelections";
import { selectionPatchForFace } from "./state/studyEdit";

export const BEAM_LOAD_AREA_NOTE =
  "Note: this Beam Demo project spread the weight of its payload over the whole beam. The weight now rests only under the payload, which bends the beam further: run its studies again.";

export interface SampleGeometryRefresh {
  project: Project;
  displayModel: DisplayModel | null;
  /** What was wrong with the saved sample. Callers must show `note`: a corrected model changes results. */
  correction: { note: string; resultsOutdatedBy: string } | null;
}

const SAMPLE_FACES: Record<string, DisplayModel["faces"]> = { bracket: BRACKET_DISPLAY_FACES, ...BLOCK_SAMPLE_FACES };

/** Sample projects store the geometry they are solved on, so a corrected sample reaches a saved project only through this. */
export function refreshSampleGeometry(project: Project, displayModel: DisplayModel | null = null): SampleGeometryRefresh {
  return refreshSolvedGeometry(withCurrentSelections(project), displayModel && withCurrentFaces(displayModel));
}

/**
 * Samples used to list only some of their faces, and some with a wrong normal,
 * which would turn "Into face" into another direction. The faces describe the
 * drawn sample, so the current ones replace them; loads and supports go by id
 * and keep their stored direction.
 */
function withCurrentFaces(displayModel: DisplayModel): DisplayModel {
  const current = SAMPLE_FACES[displayModel.id.replace(/^display-|-demo$/g, "")];
  if (!current) return displayModel;
  const faces = [...current, ...displayModel.faces.filter(({ id }) => !current.some((face) => face.id === id))];
  return deepEquals(faces, displayModel.faces) ? displayModel : { ...displayModel, faces };
}

/** A support can only be put on a face the study has a selection for, so every face needs one in every study, under its current name. */
function withCurrentSelections(project: Project): Project {
  const sample = project.geometryFiles.map(({ metadata }) => SAMPLE_FACES[String(metadata.sampleModel)]).find((faces) => faces !== undefined);
  if (!sample) return project;
  const studies = project.studies.map((study) => {
    const named = study.namedSelections.map((selection) => {
      const [ref, second] = selection.geometryRefs;
      const face = !isManagedNamedSelection(selection) && !second && ref?.entityType === "face" && sample.find(({ id }) => id === ref.entityId);
      return face && ref.label !== face.label ? { ...selection, name: face.label, geometryRefs: [{ ...ref, label: face.label }] } : selection;
    });
    const namedSelections = sample.reduce((selections, face) => selectionPatchForFace({ ...study, namedSelections: selections }, face).namedSelections, named);
    return namedSelections.length === study.namedSelections.length && namedSelections.every((selection, index) => selection === study.namedSelections[index]) ? study : { ...study, namedSelections };
  });
  return studies.every((study, index) => study === project.studies[index]) ? project : { ...project, studies };
}

function refreshSolvedGeometry(project: Project, displayModel: DisplayModel | null): SampleGeometryRefresh {
  const bracket = refreshBracketSampleGeometry(project, displayModel);
  if (bracket.migrated) {
    return { ...bracket, correction: { note: BRACKET_GEOMETRY_MIGRATION_NOTE, resultsOutdatedBy: BRACKET_RESULTS_OUTDATED } };
  }
  return refreshBeamSampleGeometry(project, displayModel);
}

function refreshBeamSampleGeometry(project: Project, displayModel: DisplayModel | null): SampleGeometryRefresh {
  const current = blockSampleGeometry("plate");
  const isStaleBeam = ({ metadata }: Project["geometryFiles"][number]) => metadata.sampleModel === "plate" && !deepEquals(metadata.coreCloudGeometry, current);
  const displayStale = displayModel?.id === "display-plate" && !deepEquals(displayModel.coreCloudGeometry, current);
  if (!displayStale && !project.geometryFiles.some(isStaleBeam)) return { project, displayModel, correction: null };
  return {
    project: {
      ...project,
      geometryFiles: project.geometryFiles.map((geometry) => (isStaleBeam(geometry) ? { ...geometry, metadata: { ...geometry.metadata, coreCloudGeometry: current } } : geometry))
    },
    displayModel: displayStale && displayModel ? { ...displayModel, coreCloudGeometry: current } : displayModel,
    correction: { note: BEAM_LOAD_AREA_NOTE, resultsOutdatedBy: "The payload's weight now rests only under the payload." }
  };
}
