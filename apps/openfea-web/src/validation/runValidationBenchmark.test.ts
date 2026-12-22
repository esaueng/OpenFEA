import { describe, expect, test } from "vitest";
import { validationBenchmark } from "./benchmarkRegistry";
import { runValidationBenchmark } from "./runValidationBenchmark";

/** The checked-in baselines have to be what this build measures, not what an older one did. */
const BASELINE_DRIFT_PERCENT = 0.5;

describe("validation benchmarks", () => {
  for (const id of ["cantilever-static", "plate-with-hole"] as const) {
    test(`${id} passes and its release baseline is current`, { timeout: 300_000 }, async () => {
      const measured = await runValidationBenchmark(id);
      const { releaseBaseline } = validationBenchmark(id);
      expect(measured.passed, JSON.stringify(measured.metrics)).toBe(true);
      expect(measured.metrics.map((metric) => metric.id)).toEqual(releaseBaseline.metrics.map((metric) => metric.id));
      for (const [index, metric] of measured.metrics.entries()) {
        const baseline = releaseBaseline.metrics[index]!;
        expect(baseline).toMatchObject({ label: metric.label, units: metric.units, ...(metric.tolerancePercent !== undefined ? { tolerancePercent: metric.tolerancePercent } : {}) });
        expect(Math.abs(metric.value - baseline.value) / Math.abs(metric.value) * 100, metric.id).toBeLessThan(BASELINE_DRIFT_PERCENT);
      }
      expect(measured.details).toEqual(releaseBaseline.details);
    });
  }
});
