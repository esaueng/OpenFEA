import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { VALIDATION_BENCHMARKS, metricAcceptanceLabel, metricPercentError } from "./benchmarkRegistry";

/** Widest tolerance an accuracy benchmark may pass at. */
const WIDEST_TOLERANCE_PERCENT = 3;

const gallerySource = readFileSync(resolve(__dirname, "../components/ValidationGallery.tsx"), "utf8");

describe("metricAcceptanceLabel", () => {
  test("states the tolerance a metric passed or failed against", () => {
    expect(metricAcceptanceLabel({ id: "stress", label: "Bending stress", value: 19.51, units: "MPa", reference: 19.53, tolerancePercent: 2 }))
      .toEqual({ text: "Tolerance ±2% · within", within: true });
    expect(metricAcceptanceLabel({ id: "tip", label: "Tip", value: 0.2, units: "mm", reference: 0.1782, tolerancePercent: 3 }))
      .toEqual({ text: "Tolerance ±3% · outside", within: false });
    expect(metricAcceptanceLabel({ id: "time", label: "Solve time", value: 1200, units: "ms" })).toBeNull();
  });

  test("accuracy benchmarks pass at tolerances an engineer would accept", () => {
    for (const benchmark of VALIDATION_BENCHMARKS) {
      for (const metric of benchmark.releaseBaseline.metrics) {
        if (metric.reference === undefined) continue;
        expect(metric.tolerancePercent, `${benchmark.id}/${metric.id}`).toBeLessThanOrEqual(WIDEST_TOLERANCE_PERCENT);
        expect(metricPercentError(metric), `${benchmark.id}/${metric.id}`).toBeLessThanOrEqual(metric.tolerancePercent!);
      }
    }
  });

  test("every release-baseline reference metric carries a tolerance to show", () => {
    for (const benchmark of VALIDATION_BENCHMARKS) {
      for (const metric of benchmark.releaseBaseline.metrics) {
        if (metric.reference !== undefined && Math.abs(metric.reference) > 0) expect(metricAcceptanceLabel(metric), `${benchmark.id}/${metric.id}`).not.toBeNull();
      }
    }
    expect(gallerySource).toContain("metricAcceptanceLabel(metric)");
    expect(gallerySource).toContain("validation-metric-tolerance");
  });
});
