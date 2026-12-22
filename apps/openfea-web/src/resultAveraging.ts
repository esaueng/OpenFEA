import type { ResultField } from "@openfea/schema";
import { reciprocalSafetyFactor } from "./resultSelection";

/** Converts the values of a field to what may be averaged between points or times, and a mean back to a value. */
export interface ResultAveraging {
  toMean: (value: number) => number;
  fromMean: (mean: number) => number;
}

export const DIRECT_AVERAGING: ResultAveraging = { toMean: (value) => value, fromMean: (mean) => mean };

const NODE_SAFETY_FACTOR: ResultAveraging = {
  toMean: (value) => Number.isNaN(value) ? value : reciprocalSafetyFactor(value),
  fromMean: (mean) => 1 / mean
};

/** Only a node stores the display cap where there is no stress; an element stores 0. */
const ELEMENT_SAFETY_FACTOR: ResultAveraging = {
  toMean: (value) => value === 0 ? 0 : NODE_SAFETY_FACTOR.toMean(value),
  fromMean: (mean) => mean === 0 ? 0 : 1 / mean
};

/**
 * Halfway between factors of 0.5 and 2 the stress is the mean of the two stresses, so the
 * factor is 0.8 and not 1.25. The contour and the probes read between nodes in the same way.
 */
export function averagingFor({ type, location }: Pick<ResultField, "type" | "location">): ResultAveraging {
  if (type !== "safety_factor") return DIRECT_AVERAGING;
  return location === "node" ? NODE_SAFETY_FACTOR : ELEMENT_SAFETY_FACTOR;
}
