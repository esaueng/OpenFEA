// Checks a STEP part and closes its gaps, for all callers. What is wrong with
// the part itself is an answer. What the reader can not tell is a `CadRefusal`,
// and then nobody says that the file is bad.
import type { CadReader, StepCheck, StepRepair } from "@openfea/cad";
import type { StepGeometryInspectionWithPreview, StepGeometryRepairResult, StepSurfacePreview } from "@openfea/mesh-intake";

type Intake = typeof import("@openfea/mesh-intake");
type LoadCadReader = () => Promise<CadReader>;

export async function inspectStep(intake: Intake, content: Uint8Array, withPreview: boolean, loadCadReader: LoadCadReader): Promise<StepGeometryInspectionWithPreview> {
  intake.assertBoundedStepInput(content);
  const reader = await loadCadReader();
  return inspectionOf(intake, reader.checkStep(content, { triangles: withPreview }), withPreview);
}

export async function repairStep(intake: Intake, content: Uint8Array, loadCadReader: LoadCadReader): Promise<StepGeometryRepairResult> {
  intake.assertBoundedStepInput(content);
  const reader = await loadCadReader();
  return repairOf(intake, reader.repairStep(content));
}

function inspectionOf(intake: Intake, check: StepCheck, withPreview: boolean): StepGeometryInspectionWithPreview {
  const inspection = intake.stepGeometryInspection({
    volumeCount: check.solids,
    surfaceCount: check.faces,
    orphanSurfaceCount: check.looseFaces,
    openBoundaryCurveCount: check.openEdges,
    unreadSurfaceCount: check.unreadFaces,
    hasBodyWithoutVolume: check.hasSolidWithoutVolume,
    insideOutVolumeCount: check.insideOutSolids,
    mixedVolumeCount: check.mixedSolids
  });
  return { inspection, ...(withPreview && check.bodies.length ? { surfacePreview: previewOf(check) } : {}) };
}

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
