import type { OpenFEAModelJson } from "@openfea/core";
import { afterAll, expect, vi } from "vitest";
import { solveStaticNonlinear } from "../src";
import { ContactForces } from "../src/contact";

/** What each point of the contact holds, which the results only have as sums. */
type Held = { pairs: Array<{ friction?: number }>; points: { count: number; pair: Int32Array; area: Float64Array }; pressure: Float64Array; shear: Float64Array };
let held: Held;
const original = ContactForces.prototype.results;
const spy = vi.spyOn(ContactForces.prototype, "results").mockImplementation(function (this: ContactForces, displacement) {
  held = this as unknown as Held;
  return original.call(this, displacement);
});
afterAll(() => spy.mockRestore());

/** Solves, and asserts that no point holds more friction than its pressure allows. */
export function expectWithinLimits(model: OpenFEAModelJson, label: string, loadSteps = 1) {
  const result = solveStaticNonlinear(model, { boundaryConditions: model.boundaryConditions.map(({ name }) => name), loads: model.loads.map(({ name }) => name), loadSteps });
  if (!result.ok) throw new Error(`${label}: ${result.error.code}`);
  expect(result.diagnostics.nonlinear.warning, label).toBeUndefined();
  let [allowed, beyond, loose] = [0, 0, 0];
  for (let point = 0; point < held.points.count; point += 1) {
    const area = held.points.area[point];
    const limit = area * held.pairs[held.points.pair[point]].friction! * held.pressure[point];
    const friction = area * Math.hypot(...held.shear.subarray(3 * point, 3 * point + 3));
    allowed += limit;
    beyond += Math.max(0, friction - limit);
    if (!(held.pressure[point] > 0)) loose += friction;
  }
  expect(allowed, label).toBeGreaterThan(0);
  expect(loose / allowed, label).toBeLessThan(1.001e-6);
  // The solver takes friction as settled when all of it together changes by less than 1%.
  expect(beyond / allowed, label).toBeLessThan(0.01001);
  return result;
}
