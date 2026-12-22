import type { DisplayModel, Project } from "@openfea/schema";
import { blockSampleGeometry } from "./blockSampleGeometry";
import { BRACKET_GEOMETRY_MIGRATION_NOTE, BRACKET_RESULTS_OUTDATED, deepEquals, refreshBracketSampleGeometry } from "./bracketGeometryMigration";

export const BEAM_LOAD_AREA_NOTE =
  "Note: this Beam Demo project spread the weight of its payload over the whole beam. The weight now rests only under the payload, which bends the beam further: run its studies again.";

export interface SampleGeometryRefresh {
  project: Project;
  displayModel: DisplayModel | null;
  /** What was wrong with the saved sample. Callers must show `note`: a corrected model changes results. */
  correction: { note: string; resultsOutdatedBy: string } | null;
}

/** Sample projects store the geometry they are solved on, so a corrected sample reaches a saved project only through this. */
export function refreshSampleGeometry(project: Project, displayModel: DisplayModel | null = null): SampleGeometryRefresh {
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
