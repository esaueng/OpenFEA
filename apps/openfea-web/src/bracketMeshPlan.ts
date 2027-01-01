// What our mesher is asked for on the bracket sample: the presets of a STEP
// part, with more elements around its holes. The mesh request and the Mesh panel
// both plan with this.
import type { MeshQuality, Study } from "@openfea/schema";
import { bracketMeasure } from "@openfea/mesh-intake/bracketGeo";
import { meshSizingForPart, type PartMeasure } from "@openfea/mesh-intake/meshSizing";
import { studySolver } from "@openfea/study-core";
import { BRACKET_CORE_CLOUD_GEOMETRY } from "./bracketGeometryMigration";
import type { StepMeshPlan } from "./stepMeshPlan";
import type { MesherName } from "./workers/meshProtocol";

const { base, upright, gusset, holes } = BRACKET_CORE_CLOUD_GEOMETRY.descriptor;
const { bores, ...shape } = bracketMeasure({
  base, upright, gusset,
  holes: holes.map(({ center, diameter }) => ({ center: center as [number, number, number], diameter }))
});
const PART: PartMeasure = { ...shape, thinnestSection: Math.min(base.height, upright.width, gusset.thickness) };

/**
 * Elements around each hole. From medium on, they bring the highest stress on
 * the wall of the upright's hole within 5% of its converged value. With those of
 * a STEP part it is 8 to 17% too low.
 */
const ELEMENTS_AROUND_HOLE: Record<MeshQuality, number> = { coarse: 12, medium: 24, fine: 28, ultra: 32 };

/** For our mesher, or for Gmsh where ours gave no mesh. */
export function planBracketMesh(study: Study, mesher: MesherName = "openfea"): StepMeshPlan {
  const { preset, targetSizeMm } = study.meshSettings;
  const solver = studySolver(study);
  return {
    structuralBodies: null,
    part: PART,
    mesher,
    gmshReason: null,
    solver,
    sizing: meshSizingForPart({
      part: PART,
      solver,
      preset,
      ...(targetSizeMm !== undefined ? { requestedSize: targetSizeMm } : {}),
      curvedFaces: bores,
      curvatureSegments: ELEMENTS_AROUND_HOLE[preset],
      mesher
    }),
    localSizing: null
  };
}
