import { starterMaterials } from "@openfea/materials";
import { describe, expect, test } from "vitest";
import { BLOCK_SAMPLE_DIMENSIONS } from "../../blockSampleGeometry";
import { sampleStudySetup } from "../../sampleStudies";
import { ACRYLIC, afterPush, ALUMINUM, bending, CANTILEVER, COLUMN, crushesAt, farthestAfterPush, foldsAt, shakesFree, shaking, vibratesAt, vibrationShape, warmerBy } from "./barFormulas";

describe("the bars of the start screen", () => {
  test("have the sizes and the materials of the samples", () => {
    const metres = (sample: "cantilever" | "column") => Object.values(BLOCK_SAMPLE_DIMENSIONS[sample]).filter((size) => typeof size === "number").map((size) => size / 1000);
    expect([CANTILEVER.length, CANTILEVER.height, CANTILEVER.width]).toEqual(metres("cantilever"));
    // It stands, and bends the thin way.
    expect([COLUMN.height, COLUMN.length, COLUMN.width]).toEqual(metres("column"));
    for (const [id, own] of [["mat-aluminum-6061", ALUMINUM], ["mat-acrylic", ACRYLIC]] as const) {
      const { youngsModulus, poissonRatio, density, yieldStrength, thermalConductivity } = starterMaterials.find((material) => material.id === id)!;
      expect(own).toEqual({ stiffness: youngsModulus, poisson: poissonRatio, density, yieldsAt: yieldStrength, conducts: thermalConductivity });
    }
    expect(sampleStudySetup("cantilever", "static_stress").materialId).toBe("mat-aluminum-6061");
    expect(sampleStudySetup("column", "linear_buckling").materialId).toBe("mat-aluminum-6061");
    expect(sampleStudySetup("column", "dynamic_structural").materialId).toBe("mat-acrylic");
  });
});

/** What the solver finds for the samples, each opened and run once on 2026-12-30. */
describe("the formulas agree with a run", () => {
  test("bending: 40.2 MPa under 500 N", () => {
    const { stress, safetyFactor, sag } = bending(CANTILEVER, ALUMINUM, 500);
    expect(stress / 1e6).toBeCloseTo(39.06, 2);
    expect(safetyFactor).toBeCloseTo(7.07, 2);
    expect(sag * 1000).toBeCloseTo(0.51, 2);
  });

  test("folding: 11,130 N", () => {
    expect(foldsAt(COLUMN, ALUMINUM) / 11_130).toBeCloseTo(1, 1);
    expect(crushesAt(COLUMN, ALUMINUM)).toBeCloseTo(124_200, 0);
  });

  test("vibration: near 600 and 3,500 Hz, and 31 Hz for the post", () => {
    expect(vibratesAt(CANTILEVER, ALUMINUM, 0)).toBeCloseTo(598, -1);
    expect(vibratesAt(CANTILEVER, ALUMINUM, 1) / 3_500).toBeCloseTo(1, 1);
    expect(vibratesAt(COLUMN, ACRYLIC, 0)).toBeCloseTo(31, 0);
  });
});

describe("a shaken bar", () => {
  const goes = (frequency: number) => shakesFree(shaking(CANTILEVER, ALUMINUM, frequency));
  test("follows slow shaking like a steady force, goes 25 times as far at its own frequency, and hardly moves above it", () => {
    expect(goes(0)).toBeCloseTo(1, 6);
    expect(goes(vibratesAt(CANTILEVER, ALUMINUM, 0))).toBeGreaterThan(23);
    expect(goes(vibratesAt(CANTILEVER, ALUMINUM, 0))).toBeLessThan(26);
    expect(goes(2_000)).toBeLessThan(0.2);
  });

  test("each shape is held at one end, is 1 at the other and has one still point more than the one before", () => {
    for (const shape of [0, 1, 2]) {
      const along = Array.from({ length: 101 }, (_, index) => vibrationShape(shape, index / 100));
      expect(along[0]).toBeCloseTo(0, 9);
      expect(along[100]).toBeCloseTo(1, 9);
      expect(along.slice(2).filter((aside, index) => aside * along[index + 1]! < 0)).toHaveLength(shape);
    }
  });
});

describe("a push", () => {
  test("that is sudden goes almost twice as far, one that takes as long as a swing or longer hardly farther than a slow one", () => {
    expect(farthestAfterPush(0)).toBeCloseTo(1.94, 1);
    expect(farthestAfterPush(1)).toBeLessThan(1.07);
    expect(farthestAfterPush(3)).toBeLessThan(1.05);
    expect(afterPush(200, 0)).toBeCloseTo(1, 3);
    expect(afterPush(0, 0)).toBe(0);
  });
});

test("heat goes through a bar in a straight line: 10 kW/m² make its end 10.8 °C warmer", () => {
  expect(warmerBy(CANTILEVER, ALUMINUM, 10_000)).toBeCloseTo(10.78, 2);
});
