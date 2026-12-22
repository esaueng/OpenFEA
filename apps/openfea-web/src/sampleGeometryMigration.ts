import type { DisplayModel, Project } from "@openfea/schema";
import { BLOCK_SAMPLE_FACES, blockSampleGeometry } from "./blockSampleGeometry";
import { BRACKET_DISPLAY_FACES } from "./bracketDisplayGeometry";
import { BRACKET_GEOMETRY_MIGRATION_NOTE, BRACKET_RESULTS_OUTDATED, deepEquals, refreshBracketSampleGeometry } from "./bracketGeometryMigration";

export const BEAM_LOAD_AREA_NOTE =
  "Note: this Beam Demo project spread the weight of its payload over the whole beam. The weight now rests only under the payload, which bends the beam further: run its studies again.";

export interface SampleGeometryRefresh {
  project: Project;
  displayModel: DisplayModel | null;
  /** What was wrong with the saved sample. Callers must show `note`: a corrected model changes results. */
  correction: { note: string; resultsOutdatedBy: string } | null;
}

const SAMPLE_FACES: Record<string, DisplayModel["faces"]> = {
  "display-bracket": BRACKET_DISPLAY_FACES,
  "display-plate": BLOCK_SAMPLE_FACES.plate,
  "display-cantilever": BLOCK_SAMPLE_FACES.cantilever,
  "display-column": BLOCK_SAMPLE_FACES.column
};

/** Sample projects store the geometry they are solved on, so a corrected sample reaches a saved project only through this. */
export function refreshSampleGeometry(project: Project, displayModel: DisplayModel | null = null): SampleGeometryRefresh {
  return refreshSolvedGeometry(project, displayModel && withEveryFace(displayModel));
}

/** Samples used to list only some of their faces, so the others could not be picked. The listed ones stay as they were saved: loads and supports sit on them. */
function withEveryFace(displayModel: DisplayModel): DisplayModel {
  const missing = SAMPLE_FACES[displayModel.id]?.filter(({ id }) => !displayModel.faces.some((face) => face.id === id));
  return missing?.length ? { ...displayModel, faces: [...displayModel.faces, ...missing] } : displayModel;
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
