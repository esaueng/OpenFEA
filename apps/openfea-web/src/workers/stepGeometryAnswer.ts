// Decides who checks a STEP part and who closes its gaps, for all callers: our
// own reader first, and Gmsh only when ours can not tell. What ours finds
// wrong with the part itself is an answer, and Gmsh is not asked again. Only
// that a file is damaged is asked twice: it ends the upload, and Gmsh reads
// some files in which a few statements are missing.
// docs/architecture/mesher.md lists what still goes to Gmsh.
import { CadRefusal, type CadReader, type StepCheck, type StepRepair } from "@openfea/cad";
import type { StepGeometryInspectionWithPreview, StepGeometryRepairResult, StepSurfacePreview } from "@openfea/mesh-intake";
import type { MeshMaker } from "@openfea/schema";
import { refusalOf } from "../meshMaker";

type Intake = typeof import("@openfea/mesh-intake");
type LoadCadReader = () => Promise<CadReader>;
type Answered<Answer> = Answer & { answeredBy: MeshMaker };

export async function inspectStep(intake: Intake, content: Uint8Array, withPreview: boolean, loadCadReader?: LoadCadReader): Promise<Answered<StepGeometryInspectionWithPreview>> {
  intake.assertBoundedStepInput(content);
  return oursOrGmsh(
    async () => inspectionOf(intake, await checked(content, withPreview, loadCadReader), withPreview),
    async () => withPreview ? intake.inspectStepGeometryWithPreview(content) : { inspection: await intake.inspectStepGeometry(content) }
  );
}

export async function repairStep(intake: Intake, content: Uint8Array, loadCadReader?: LoadCadReader): Promise<Answered<StepGeometryRepairResult>> {
  intake.assertBoundedStepInput(content);
  return oursOrGmsh(
    async () => {
      const reader = await loadCadReader?.();
      if (!reader?.repairStep) throw new CadRefusal("unsupported", "it can not repair a part");
      return repairOf(intake, reader.repairStep(content));
    },
    () => intake.repairStepGeometry(content)
  );
}

async function oursOrGmsh<Answer extends object>(ours: () => Promise<Answer>, gmsh: () => Promise<Answer>): Promise<Answered<Answer>> {
  try {
    return { ...await ours(), answeredBy: { name: "openfea" } };
  } catch (error) {
    // The part is at fault, not the reader.
    if (Object(error).name === "StepGeometryError") throw error;
    return { ...await gmsh(), answeredBy: { name: "gmsh", reason: refusalOf(error) } };
  }
}

async function checked(content: Uint8Array, triangles: boolean, loadCadReader?: LoadCadReader): Promise<StepCheck> {
  const reader = await loadCadReader?.();
  if (!reader?.checkStep) throw new CadRefusal("unsupported", "it can not check a part");
  return reader.checkStep(content, { triangles });
}

function inspectionOf(intake: Intake, check: StepCheck, withPreview: boolean): StepGeometryInspectionWithPreview {
  const inspection = intake.stepGeometryInspection({
    volumeCount: check.solids,
    surfaceCount: check.faces,
    orphanSurfaceCount: check.looseFaces,
    openBoundaryCurveCount: check.openEdges,
    unreadSurfaceCount: check.unreadFaces,
    hasBodyWithoutVolume: check.hasSolidWithoutVolume
  });
  return { inspection, ...(withPreview && check.bodies.length ? { surfacePreview: previewOf(check) } : {}) };
}

/** Named as Gmsh names them. */
function previewOf({ bodies, solids }: StepCheck): StepSurfacePreview {
  return {
    meshes: bodies.map(({ positions, indices, faceOffsets }, body) => ({
      name: body < solids ? `STEP body ${body + 1}` : solids ? "STEP surfaces" : "STEP body",
      positions,
      indices,
      faceRanges: Array.from({ length: faceOffsets.length - 1 }, (_, face) => ({ first: faceOffsets[face]! / 3, last: faceOffsets[face + 1]! / 3 - 1 }))
    }))
  };
}

function repairOf(intake: Intake, { step, tolerance, caps, doubts, before, after }: StepRepair): StepGeometryRepairResult {
  const measures = ({ solids, openEdges, looseFaces, volume, diagonal }: StepRepair["before"]) => ({
    volumeCount: solids,
    openBoundaryCurveCount: openEdges,
    orphanSurfaceCount: looseFaces,
    ...(volume !== null ? { volumeMm3: volume } : {}),
    diagonalMm: diagonal
  });
  const repair = intake.acceptedStepRepair({
    profile: "explicit",
    toleranceMm: tolerance,
    cappedSurfaceCount: caps,
    before: measures(before),
    after: { ...measures(after), hasBodyWithoutVolume: after.hasSolidWithoutVolume }
  });
  return {
    stepContent: step,
    repair: { ...repair, ...(doubts.length ? { doubts } : {}) },
    inspection: intake.stepGeometryInspection({
      volumeCount: repair.repairedVolumeCount,
      surfaceCount: after.faces,
      orphanSurfaceCount: repair.repairedOrphanSurfaceCount,
      openBoundaryCurveCount: repair.repairedOpenBoundaryCurveCount,
      hasBodyWithoutVolume: false
    })
  };
}
