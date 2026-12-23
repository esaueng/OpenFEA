import type { AcceptedPoint, JudgedFromMm, MeshConvergenceRecord, StressCurve, StressRegion } from "@openfea/schema";
import { CONVERGED_WITHIN, inconclusiveAdvice } from "./meshConvergenceAnalysis";
import { moreLoaded } from "./peakStressSite";

type OpenRegion = AcceptedPoint["point"];
type Step = StressCurve["steps"][number];

/** Reads the values that lie beyond a distance. Between two steps, and past the last, it is the nearer one, which judges more. */
export function stressBeyond({ steps }: StressCurve, distanceMm: number): Step {
  // A distance typed as 4.8 is the step stored as 4.8, whatever its last digit.
  return steps.findLast(({ fromMm }) => fromMm <= distanceMm * (1 + 1e-9)) ?? steps[0]!;
}

interface Peak {
  stress: number;
  safetyFactor?: number;
  curve?: StressCurve;
}

const isWorse = (one: Peak, other: Peak) => moreLoaded(other, one) === one;

/**
 * The regions of a mesh with the rest of the part starting at the given
 * distances. The places named are the ones left out; any other keeps the
 * distance of the solve. Undefined where the solve did not keep the values.
 */
export function regionsBeyond<Regions extends Partial<Record<StressRegion, Peak>>>(regions: Regions, judgedFromMm: JudgedFromMm): Regions | undefined {
  const moved = (["corner", "held_edge"] as const).flatMap((region) => {
    const [peak, fromMm] = [regions[region], judgedFromMm[region]];
    return peak && fromMm !== undefined ? [{ region, curve: peak.curve, fromMm }] : [];
  });
  if (!moved.length) return regions;
  const read: Array<{ region: OpenRegion; isNearer: boolean; peak: Step }> = [];
  for (const { region, curve, fromMm } of moved) {
    if (!curve) return undefined;
    read.push({ region, isNearer: fromMm < curve.usualMm, peak: stressBeyond(curve, fromMm) });
  }
  // Each curve leaves out the usual band of the other place. Nearer than usual that has to
  // come back in, so the worse counts. Farther out each holds more than is judged, so the lesser does.
  const nearer = read.filter(({ isNearer }) => isNearer).map(({ peak }) => peak);
  const { rest: usualRest } = regions;
  // Without an element beyond the usual distance there is none farther out.
  if (!nearer.length && !usualRest) return regions;
  const rest = nearer.length
    ? nearer.reduce((left, right) => moreLoaded(left, right)!)
    : read.map(({ peak }) => peak).reduce((left, right) => (moreLoaded(left, right) === left ? right : left));
  // Farther out the highest stress of the rest can come to lie in what is left out, and then counts there.
  const leftOut = usualRest && isWorse(usualRest, rest)
    ? read.flatMap(({ region, peak }) => (isWorse(usualRest, peak) && isWorse(usualRest, regions[region]!) ? [[region, { ...regions[region], ...usualRest }]] : []))
    : [];
  return { ...regions, ...Object.fromEntries(leftOut), rest };
}

/** In shares of the usual distance. About as far as the wall is thick; what the meshes differ by beyond is not from this place. */
const AGREEMENT_REACH = 2.5;
/** An element leaves at another distance on each mesh. Meshes that take a step of the curve this close to each other tell the same. */
const STEP_SCATTER = 1.2;

/**
 * The smallest distance from a corner or held edge at which the last two meshes
 * of a check give the same stress and from which on they stay together.
 * Undefined where they do not, or cannot be compared.
 */
export function meshesAgreeFromMm(record: Pick<MeshConvergenceRecord, "rungs">, region: OpenRegion): number | undefined {
  const [coarser, finer] = record.rungs.slice(-2).map(({ regions }) => regions?.[region]?.curve);
  if (inconclusiveAdvice(record) || !coarser || !finer) return undefined;
  let agreeFrom: number | undefined;
  const distances = [...coarser.steps, ...finer.steps].map(({ fromMm }) => fromMm).filter((distance) => distance <= AGREEMENT_REACH * finer.usualMm).sort((left, right) => right - left);
  for (const distance of distances) {
    const [ofCoarser, ofFiner] = [stressBeyond(coarser, distance), stressBeyond(finer, distance)];
    const isAbove = (left: Step, right: Step) => left.stress - right.stress > CONVERGED_WITHIN.peak_stress * ofFiner.stress;
    if (!isAbove(ofCoarser, ofFiner) && !isAbove(ofFiner, ofCoarser)) agreeFrom = distance;
    else if (isAbove(stressBeyond(coarser, STEP_SCATTER * distance), ofFiner) || isAbove(stressBeyond(finer, STEP_SCATTER * distance), ofCoarser)) break;
  }
  return agreeFrom;
}
