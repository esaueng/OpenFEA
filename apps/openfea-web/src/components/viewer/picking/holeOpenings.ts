import type { StepFaceRegistry } from "../../../stepFaces";

export interface HoleOpeningDisk {
  faceId: string;
  center: [number, number, number];
  normal: [number, number, number];
  radius: number;
}

/** The disk stays inside the rim, so that the flat face around the hole can still be clicked. */
const SHARE_OF_RADIUS = 0.82;
const EPSILON = 1e-9;

/** Both openings of every recognized cylindrical hole, in display coordinates. They make its narrow wall easy to pick. */
export function holeOpenings({ faces, normalization: { scale, offset } }: Pick<StepFaceRegistry, "faces" | "normalization">): HoleOpeningDisk[] {
  if (!(scale > EPSILON)) return [];
  return faces.flatMap(({ faceId, centroid, cylinder }): HoleOpeningDisk[] => {
    if (!cylinder?.interior || !(cylinder.radius > EPSILON) || !(cylinder.length > EPSILON)) return [];
    const { axis, length, radius } = cylinder;
    return [-1, 1].map((end) => ({
      faceId,
      center: [0, 1, 2].map((index) => (centroid[index]! + axis[index]! * end * length / 2) * scale + offset[index]!) as [number, number, number],
      normal: [...axis],
      radius: radius * scale * SHARE_OF_RADIUS
    }));
  });
}
