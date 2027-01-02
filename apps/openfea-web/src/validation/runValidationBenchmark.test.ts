import occtimportjs from "occt-import-js";
import { describe, expect, test, vi } from "vitest";
import { buildStepFaceRegistry } from "../stepFaces";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { validationBenchmark } from "./benchmarkRegistry";
import { PLATE_FACE_IDS, PLATE_STEP } from "./plateWithHole";
import { runValidationBenchmark } from "./runValidationBenchmark";

// OpenCASCADE finds its own file in Node.
vi.mock("./validationWasmRuntime", () => ({ validationOcctImportOptions: () => undefined }));
// Our own mesher makes the meshes, and nothing takes over where it can not.
vi.mock("@loumalouomega/gmsh-wasm", () => { throw new Error("A check of the validation page loaded Gmsh."); });

/** The checked-in baselines have to be what this build measures, not what an older one did. */
const BASELINE_DRIFT_PERCENT = 0.5;
/** How long a solve takes depends on the computer. */
const NOT_COMPARED = ["solve-time"];

describe("validation benchmarks", () => {
  for (const id of ["cantilever-static", "plate-with-hole", "scale-100k"] as const) {
    test(`${id} passes and its release baseline is current`, { timeout: 300_000 }, async () => {
      const measured = await runValidationBenchmark(id, loadCadReaderFromDisk);
      const { releaseBaseline } = validationBenchmark(id);
      expect(measured.passed, JSON.stringify(measured.metrics)).toBe(true);
      expect(measured.metrics.map((metric) => metric.id)).toEqual(releaseBaseline.metrics.map((metric) => metric.id));
      for (const [index, metric] of measured.metrics.entries()) {
        const baseline = releaseBaseline.metrics[index]!;
        expect(baseline).toMatchObject({ label: metric.label, units: metric.units, ...(metric.tolerancePercent !== undefined ? { tolerancePercent: metric.tolerancePercent } : {}) });
        if (NOT_COMPARED.includes(metric.id)) continue;
        expect(Math.abs(metric.value - baseline.value) / Math.abs(metric.value) * 100, metric.id).toBeLessThan(BASELINE_DRIFT_PERCENT);
      }
      expect(measured.details).toEqual(releaseBaseline.details);
    });
  }

  test("the large case has at least the 100,000 unknowns of its title", () => {
    expect(validationBenchmark("scale-100k").releaseBaseline.metrics.find(({ id }) => id === "dofs")!.value).toBeGreaterThanOrEqual(100_000);
  });

  test("the plate is the one that the reference is for, and its faces have the right names", async () => {
    const occt = await occtimportjs();
    const { faces } = buildStepFaceRegistry(occt.ReadStepFile(new TextEncoder().encode(PLATE_STEP), null).meshes ?? []);
    const [length, width, thickness, radius] = [120, 60, 6, 7.5];
    const flat = (area: number, center: number[], normal: number[]) => ({ area, center, normal });
    const sheet = length * width - Math.PI * radius ** 2;
    const expected: Record<string, ReturnType<typeof flat> | null> = {
      "face-fixed": flat(width * thickness, [0, 30, 3], [-1, 0, 0]),
      "face-load": flat(width * thickness, [120, 30, 3], [1, 0, 0]),
      "face-side-1": flat(length * thickness, [60, 0, 3], [0, -1, 0]),
      "face-side-2": flat(length * thickness, [60, 60, 3], [0, 1, 0]),
      "face-bottom": flat(sheet, [60, 30, 0], [0, 0, -1]),
      "face-top": flat(sheet, [60, 30, 6], [0, 0, 1]),
      "face-hole": null
    };
    expect([...PLATE_FACE_IDS].sort()).toEqual(Object.keys(expected).sort());
    expect(faces).toHaveLength(PLATE_FACE_IDS.length);
    PLATE_FACE_IDS.forEach((name, index) => {
      const { area, centroid, avgNormal, cylinder } = faces[index]!;
      const face = expected[name];
      if (!face) {
        expect(cylinder).toMatchObject({ interior: true });
        expect(cylinder!.radius).toBeCloseTo(radius, 2);
        return;
      }
      expect(Math.abs(area / face.area - 1), name).toBeLessThan(1e-3);
      face.center.forEach((value, axis) => expect(centroid[axis], name).toBeCloseTo(value, 2));
      face.normal.forEach((value, axis) => expect(avgNormal[axis], name).toBeCloseTo(value, 6));
    });
  });
});
