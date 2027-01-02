// The bracket sample on a mesh by Gmsh, as the app made it before its own mesher
// did. For tests that judge a given mesh, and for comparing the two meshers.
import * as intake from "@openfea/mesh-intake";
import { meshGeoScriptToMshV2 } from "@openfea/mesh-intake/gmsh";
import type { MeshQuality, Study } from "@openfea/schema";
import { bracketGeoScript, bracketGeometrySourceMetadata, type BracketScript } from "../../../../libs/openfea-mesh-intake/src/bracketScriptFixture";
import { BRACKET_CORE_CLOUD_GEOMETRY } from "../bracketGeometryMigration";
import { studyWithWasmMeshSummary } from "../workers/stepProofScenario";

export async function bracketMeshByGmsh(sizeMm: number, aroundHole: number) {
  const script = bracketGeoScript({ ...BRACKET_CORE_CLOUD_GEOMETRY.descriptor, meshSize: sizeMm, boreSegments: aroundHole } as unknown as BracketScript);
  const { msh } = await meshGeoScriptToMshV2(script, { elementOrder: 2 });
  return intake.parseGmshMeshToCoreVolumeMesh(msh, { units: "mm", sourceSelectionRefs: bracketGeometrySourceMetadata() });
}

/** Element size in mm and elements around each hole of the presets then. */
const PRESETS: Record<MeshQuality, [number, number]> = { coarse: [12.5, 12], medium: [7.5, 16], fine: [5, 20], ultra: [3.5, 24] };

export async function bracketStudyByGmsh<S extends Study>(study: S, preset: MeshQuality): Promise<S> {
  return studyWithWasmMeshSummary({ study: { ...study, meshSettings: { ...study.meshSettings, preset } }, artifact: await bracketMeshByGmsh(...PRESETS[preset]) }) as S;
}
