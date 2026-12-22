import type { DisplayModel } from "@openfea/schema";
import { isUploadedDisplayModel } from "./modelOrientation";
import { formatDisplayNumber, formatLength, lengthForUnits, type UnitSystem } from "./unitDisplay";

export interface DisplayDimensionValues {
  x: number;
  y: number;
  z: number;
  units: string;
}

export function dimensionValuesForDisplayModel(displayModel: DisplayModel): DisplayDimensionValues | undefined {
  const dimensions = displayModel.dimensions;
  if (!dimensions) return undefined;
  if (isUploadedDisplayModel(displayModel)) return dimensions;
  return {
    x: dimensions.x,
    y: dimensions.z,
    z: dimensions.y,
    units: dimensions.units
  };
}

/** "120 × 34 × 88 mm", along X, Y and Z. */
export function sizeLabel({ x, y, z, units }: DisplayDimensionValues, unitSystem: UnitSystem): string {
  const sides = [x, y, z].map((side) => lengthForUnits(side, units, unitSystem));
  return `${sides.map((side) => formatDisplayNumber(side.value)).join(" × ")} ${sides[0]!.units}`;
}

const SMALLEST_USUAL_PART_MM = 1;
const LARGEST_USUAL_PART_MM = 10_000;

/** What to check when an imported part is so small or so large that its file was probably exported in another unit. */
export function unusualSizeWarning({ x, y, z, units }: DisplayDimensionValues, unitSystem: UnitSystem): string | undefined {
  const longest = Math.max(x, y, z);
  const { value: longestMm } = lengthForUnits(longest, units, "SI");
  if (longestMm >= SMALLEST_USUAL_PART_MM && longestMm <= LARGEST_USUAL_PART_MM) return undefined;
  return `The longest side is ${formatLength(longest, units, unitSystem)}, which is unusual for a part. If it is wrong, export the part again from your CAD program in the right unit and replace it here.`;
}
