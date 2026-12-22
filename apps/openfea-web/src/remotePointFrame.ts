/*
 * A remote point is stored in the viewer's frame, which has no length unit; the
 * solver maps it onto the part. This is that map in millimetres, in both
 * directions, so the form shows the lengths the solver uses.
 */
import type { DisplayModel } from "@openfea/schema";
import { displayModelUsesUprightSolverFrame, displayPointToSolverFrame, type DisplayFrameTransform } from "@openfea/core-adapter";

type Point = [number, number, number];

export type RemotePointFrame = {
  /** From the stored point to millimetres in the global axes. */
  toMm: (point: Point) => Point;
  fromMm: (pointMm: Point) => Point;
};

/** `normalization` is how the viewer scaled a STEP part. Null when the part's scale is not known. */
export function remotePointFrame(displayModel: DisplayModel, normalization?: DisplayFrameTransform | null): RemotePointFrame | null {
  if (normalization) {
    const { scale, offset } = normalization;
    return {
      toMm: (point) => point.map((value, axis) => (value - offset[axis]!) / scale) as Point,
      fromMm: (pointMm) => pointMm.map((value, axis) => value * scale + offset[axis]!) as Point
    };
  }
  return displayModelUsesUprightSolverFrame(displayModel) ? sampleFrame(displayModel) : null;
}

/** The samples are drawn Y up and solved Z up: each viewer axis is scaled onto one solver axis. */
function sampleFrame(displayModel: DisplayModel): RemotePointFrame | null {
  if (!displayPointToSolverFrame([0, 0, 0], displayModel)) return null;
  const toMm = (point: Point) => displayPointToSolverFrame(point, displayModel)!.map((metres) => metres * 1000) as Point;
  const origin = toMm([0, 0, 0]);
  const axes = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Point[]).map((unit) => {
    const steps = toMm(unit).map((value, axis) => value - origin[axis]!);
    const solverAxis = steps.findIndex((step) => step !== 0);
    return { solverAxis, step: steps[solverAxis]! };
  });
  return {
    toMm,
    fromMm: (pointMm) => axes.map(({ solverAxis, step }) => (pointMm[solverAxis]! - origin[solverAxis]!) / step) as Point
  };
}
