import type { ResultField } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import type { UnitSystem } from "../unitDisplay";
import { outOfRangeKey, outOfRangeSide, RESULT_ABOVE_RANGE_COLOR } from "../resultColorScale";
import { resultColorScaleFor } from "./colorScale";

const YIELD = { name: "Yield strength", pascals: 276e6, exceeded: false };

/** A stress field with its highest averaged value in MPa, stored in `units`. */
function scaleOf({ highest = 40, units = "MPa" as "MPa" | "Pa", unitSystem = "SI" as UnitSystem, limit = YIELD as Parameters<typeof resultColorScaleFor>[0]["limit"], scaleToLimit = true, component = undefined as ResultField["component"], isLive = false }) {
  const max = units === "Pa" ? highest * 1e6 : highest;
  const field: ResultField = { id: "s", runId: "run", type: "stress", location: "node", values: [0, max], min: 0, max, units, ...(component ? { component } : {}) };
  return resultColorScaleFor({
    field,
    automaticRange: { min: 0, max },
    setting: { rangeMode: "auto", bands: "continuous" },
    limit,
    scaleToLimit,
    displayUnits: unitSystem === "US" ? "ksi" : "MPa",
    unitSystem,
    resultMode: "stress",
    stressComponent: component === "max_shear" ? "max_shear" : "von_mises",
    isLive
  });
}

describe("a scale that ends at the limit of the material", () => {
  test("ends there in the units on screen, also where the result is in Pa", () => {
    expect(scaleOf({}).scale).toMatchObject({ min: 0, max: 276 });
    expect(scaleOf({ units: "Pa" }).scale.max).toBeCloseTo(276e6, 0);
    expect(scaleOf({ unitSystem: "US" }).scale.max).toBeCloseTo(40.03, 2);
    expect(scaleOf({ units: "Pa", unitSystem: "US" }).scale.max).toBeCloseTo(276e6, 0);
    expect(scaleOf({ units: "Pa" }).control?.limit).toEqual({ name: "Yield strength", label: "Yield strength 276 MPa" });
  });

  test("marks what other loads take past the highest value of the run, and keeps its ends", () => {
    const { scale } = scaleOf({ scaleToLimit: false, isLive: true });
    expect(scale).toMatchObject({ min: 0, max: 40 });
    expect([-1, 40, 41].map((value) => outOfRangeSide(value, scale))).toEqual([null, null, "above"]);
    expect(outOfRangeKey(scale)).toEqual({ below: null, above: RESULT_ABOVE_RANGE_COLOR });
    expect(outOfRangeSide(41, scaleOf({ scaleToLimit: false }).scale)).toBeNull();
    // The run says nothing of what is over the limit now.
    expect(scaleOf({ isLive: true }).control?.overLimit).toBe("colors");
  });

  test("tells what is over it: colors, or only the element peak, whose neighbors average below", () => {
    const failing = { ...YIELD, exceeded: true };
    expect(scaleOf({}).control?.overLimit).toBeNull();
    expect(scaleOf({ highest: 233, limit: failing }).control?.overLimit).toBe("peak");
    expect(scaleOf({ highest: 300, limit: failing }).control?.overLimit).toBe("colors");
    expect(scaleOf({ highest: 300, limit: failing, scaleToLimit: false }).control?.overLimit).toBeNull();
  });

  test("says why it does not, only where it was asked for", () => {
    const limit = { missing: "this result has no safety factor" };
    expect(scaleOf({ limit }).control).toMatchObject({ range: "result", limit: null, limitMissing: limit.missing });
    expect(scaleOf({ limit, scaleToLimit: false }).control?.limitMissing).toBeNull();
    // Another stress measure never has one.
    expect(scaleOf({ limit, component: "max_shear" }).control?.limitMissing).toBeNull();
  });
});
