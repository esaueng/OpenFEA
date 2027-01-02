// What a check or a repair of a STEP part found, as the app keeps and says it.
// Gmsh and our own reader both answer in these words, so that nobody else has
// to know which of them it was.

export type StepGeometryInspection = {
  status: "solid" | "open_shell" | "invalid";
  volumeCount: number;
  surfaceCount: number;
  orphanSurfaceCount: number;
  openBoundaryCurveCount: number;
  surfaceMeshValid: boolean;
  repairable: boolean;
  issue?: "no_solid_volume" | "open_boundaries" | "orphan_surfaces" | "degenerate_volume" | "inside_out" | "mixed_sides" | "invalid_surface_loop" | "import_failed";
  message?: string;
};

/**
 * Renderable surface tessellation produced by the same import that was used
 * for STEP topology inspection. Face ranges use inclusive triangle ordinals,
 * matching occt-import-js' `brep_faces` contract.
 */
export type StepSurfacePreviewMesh = {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  faceRanges: Array<{ first: number; last: number }>;
};

export type StepSurfacePreview = {
  meshes: StepSurfacePreviewMesh[];
};

export type StepGeometryInspectionWithPreview = {
  inspection: StepGeometryInspection;
  surfacePreview?: StepSurfacePreview;
};

export type StepGeometryRepairReport = {
  method: "heal" | "heal_and_cap";
  profile: "automatic" | "quality" | "explicit";
  toleranceMm: number;
  cappedSurfaceCount: number;
  originalVolumeCount: number;
  repairedVolumeCount: number;
  originalOpenBoundaryCurveCount: number;
  repairedOpenBoundaryCurveCount: number;
  originalOrphanSurfaceCount: number;
  repairedOrphanSurfaceCount: number;
  originalVolumeMm3?: number;
  repairedVolumeMm3?: number;
  relativeVolumeChange?: number;
  relativeBoundsChange: number;
  /** Why the closed part may not be the one that was meant. Only our own repair says it. */
  doubts?: string[];
};

export type StepGeometryRepairResult = {
  stepContent: Uint8Array;
  inspection: StepGeometryInspection;
  repair: StepGeometryRepairReport;
};

export class StepGeometryError extends Error {
  override name = "StepGeometryError";
}

/** Stable marker for the repair path that starts with a volume but loses it while sewing. */
export const STEP_GEOMETRY_REPAIR_LOST_VOLUME_ERROR_NAME = "StepGeometryRepairLostVolume";

const MAX_STEP_INPUT_BYTES = 32 * 1024 * 1024;

export function assertBoundedStepInput(stepContent: Uint8Array | string): void {
  const byteLength = typeof stepContent === "string" ? stepContent.length : stepContent.byteLength;
  if (byteLength <= 0 || byteLength > MAX_STEP_INPUT_BYTES) throw new StepGeometryError("STEP input must be between 1 byte and 32 MiB.");
}

/** What was counted in a file. "unreadable" says that nothing could be. */
export type StepGeometryFindings = "unreadable" | {
  volumeCount: number;
  surfaceCount: number;
  orphanSurfaceCount: number;
  openBoundaryCurveCount: number;
  /** Faces that the file names without holding all of them. They are in no other count. */
  unreadSurfaceCount?: number;
  /** What is wrong with a face that cannot be meshed. */
  surfaceFault?: string;
  hasBodyWithoutVolume: boolean;
  /** Bodies whose faces all point inwards, which a repair turns round. */
  insideOutVolumeCount?: number;
  /** Bodies of which only some do. */
  mixedVolumeCount?: number;
};

/** Whether the part is a closed solid. The first thing that is wrong counts. */
export function stepGeometryInspection(findings: StepGeometryFindings): StepGeometryInspection {
  if (findings === "unreadable") return notImported("This STEP file could not be read. It may be damaged; export it again.");
  const { volumeCount, surfaceCount, orphanSurfaceCount, openBoundaryCurveCount, unreadSurfaceCount = 0, surfaceFault, hasBodyWithoutVolume, insideOutVolumeCount = 0, mixedVolumeCount = 0 } = findings;
  if (volumeCount === 0 && surfaceCount === 0) return notImported("The STEP file has no solid body and no faces.");
  const counted = { volumeCount, surfaceCount, orphanSurfaceCount, openBoundaryCurveCount, surfaceMeshValid: surfaceFault === undefined, repairable: false };
  const unread = unreadSurfaceCount === 0 ? "" : `${unreadSurfaceCount.toLocaleString()} ${unreadSurfaceCount === 1 ? "face is" : "faces are"} not complete in the file. It may be damaged; export it again if you can.`;
  if (surfaceFault !== undefined) {
    return { status: "open_shell", ...counted, issue: "invalid_surface_loop", message: `The part has an open or damaged face: ${surfaceFault}` };
  }
  if (volumeCount === 0) {
    return { status: "open_shell", ...counted, issue: "no_solid_volume", message: ["The part has gaps between its faces, so it is not a closed solid yet.", unread].filter(Boolean).join(" ") };
  }
  if (mixedVolumeCount > 0) {
    return {
      status: "invalid", ...counted, issue: "mixed_sides",
      message: "Some faces of this part point inwards and others outwards, so nobody knows on which side it is solid. Export it again from your CAD program as a solid body."
    };
  }
  if (hasBodyWithoutVolume) {
    return { status: "invalid", ...counted, issue: "degenerate_volume", message: "The STEP file has a solid body without volume." };
  }
  if (orphanSurfaceCount > 0 || unread) {
    const loose = orphanSurfaceCount === 0 ? "" : `The STEP file has ${orphanSurfaceCount.toLocaleString()} open ${orphanSurfaceCount === 1 ? "surface that belongs" : "surfaces that belong"} to no solid body.`;
    return {
      status: "open_shell",
      ...counted,
      issue: "orphan_surfaces",
      message: [loose, unread].filter(Boolean).join(" ")
    };
  }
  if (insideOutVolumeCount > 0) {
    const what = insideOutVolumeCount === volumeCount ? "this part" : `${insideOutVolumeCount.toLocaleString()} of the ${volumeCount.toLocaleString()} bodies`;
    return { status: "invalid", ...counted, repairable: true, issue: "inside_out", message: `The faces of ${what} point inwards, as if turned inside out. Close the gaps turns them round.` };
  }
  // Seams on otherwise valid solids do not always cancel out in Gmsh. A real
  // volume whose faces can be meshed decides; the open edges are only reported.
  return { status: "solid", ...counted };
}

function notImported(message: string): StepGeometryInspection {
  return {
    status: "invalid", volumeCount: 0, surfaceCount: 0, orphanSurfaceCount: 0, openBoundaryCurveCount: 0,
    surfaceMeshValid: false, repairable: false, issue: "import_failed", message
  };
}

/** A part before and after its gaps were closed. Lengths in millimetres. */
export type StepRepairMeasures = {
  profile: StepGeometryRepairReport["profile"];
  toleranceMm: number;
  cappedSurfaceCount: number;
  before: { volumeCount: number; openBoundaryCurveCount: number; orphanSurfaceCount: number; volumeMm3?: number; diagonalMm: number };
  after: { volumeCount: number; openBoundaryCurveCount: number; orphanSurfaceCount: number; volumeMm3?: number; diagonalMm: number; hasBodyWithoutVolume: boolean };
};

/** The report of a repair. Throws when it left no closed solid, or another part than before. */
export function acceptedStepRepair({ profile, toleranceMm, cappedSurfaceCount, before, after }: StepRepairMeasures): StepGeometryRepairReport {
  if (after.volumeCount === 0) throw stepGeometryNoRepairedVolumeError(before.volumeCount, toleranceMm);
  if (after.orphanSurfaceCount > 0) {
    throw new StepGeometryError(`Closing the gaps left ${after.orphanSurfaceCount.toLocaleString()} open ${after.orphanSurfaceCount === 1 ? "surface" : "surfaces"} outside the solid body.`);
  }
  if (after.hasBodyWithoutVolume) throw new StepGeometryError("Closing the gaps left a solid body without volume.");
  if (after.volumeMm3 === undefined || after.volumeMm3 <= leastVolumeMm3(after.diagonalMm)) {
    throw new StepGeometryError("Closing the gaps left a solid body without volume, so the part cannot be used.");
  }
  const relativeBoundsChange = relativeChange(before.diagonalMm, after.diagonalMm);
  const relativeVolumeChange = before.volumeMm3 !== undefined ? relativeChange(before.volumeMm3, after.volumeMm3) : undefined;
  const isAutomatic = profile !== "explicit";
  const maxBoundsChange = isAutomatic ? 0.005 : 0.02;
  const maxVolumeChange = isAutomatic ? 0.01 : 0.05;
  if (relativeBoundsChange > maxBoundsChange || (relativeVolumeChange !== undefined && relativeVolumeChange > maxVolumeChange)) {
    throw new StepGeometryError(
      `Closing the gaps changed the part too much (size ${(relativeBoundsChange * 100).toFixed(2)}%` +
        `${relativeVolumeChange !== undefined ? `, volume ${(relativeVolumeChange * 100).toFixed(2)}%` : ""}). ` +
        "Close the gaps in your CAD program and upload the part again."
    );
  }
  return {
    method: cappedSurfaceCount > 0 ? "heal_and_cap" : "heal",
    profile,
    toleranceMm,
    cappedSurfaceCount,
    originalVolumeCount: before.volumeCount,
    repairedVolumeCount: after.volumeCount,
    originalOpenBoundaryCurveCount: before.openBoundaryCurveCount,
    repairedOpenBoundaryCurveCount: after.openBoundaryCurveCount,
    originalOrphanSurfaceCount: before.orphanSurfaceCount,
    repairedOrphanSurfaceCount: after.orphanSurfaceCount,
    ...(before.volumeMm3 !== undefined ? { originalVolumeMm3: before.volumeMm3 } : {}),
    repairedVolumeMm3: after.volumeMm3,
    ...(relativeVolumeChange !== undefined ? { relativeVolumeChange } : {}),
    relativeBoundsChange
  };
}

/** A body with less than this has no volume worth the name. */
export function leastVolumeMm3(diagonalMm: number): number {
  return Math.max(diagonalMm ** 3 * 1e-12, 1e-12);
}

export function stepGeometryNoRepairedVolumeError(originalVolumeCount: number, toleranceMm: number): StepGeometryError {
  if (originalVolumeCount <= 0) {
    return new StepGeometryError("The part still has open faces after its gaps were closed, so it is not a solid body.");
  }
  const error = new StepGeometryError(
    `The faces of this part could not be joined within ${formatToleranceMm(toleranceMm)} mm, so it was left as it was.`
  );
  error.name = STEP_GEOMETRY_REPAIR_LOST_VOLUME_ERROR_NAME;
  return error;
}

export function formatToleranceMm(toleranceMm: number): string {
  return Number(toleranceMm.toPrecision(6)).toString();
}

function relativeChange(before: number, after: number): number {
  if (!Number.isFinite(before) || !Number.isFinite(after)) return Infinity;
  return Math.abs(after - before) / Math.max(Math.abs(before), 1e-12);
}
