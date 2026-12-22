import { describe, expect, test } from "vitest";
import type { DisplayModel } from "@openfea/schema";
import { dimensionValuesForDisplayModel, sizeLabel, unusualSizeWarning } from "./modelDimensions";

const sampleModel: DisplayModel = {
  id: "display-bracket",
  name: "Bracket",
  bodyCount: 1,
  dimensions: { x: 120, y: 88, z: 34, units: "mm" },
  faces: []
};

const uploadedModel: DisplayModel = {
  id: "display-uploaded",
  name: "Imported",
  bodyCount: 1,
  dimensions: { x: 120, y: 88, z: 34, units: "mm" },
  faces: [],
  nativeCad: {
    format: "step",
    filename: "part.step"
  }
};

describe("model dimension values", () => {
  test("keeps legacy sample Y/Z display mapping", () => {
    expect(dimensionValuesForDisplayModel(sampleModel)).toEqual({
      x: 120,
      y: 34,
      z: 88,
      units: "mm"
    });
  });

  test("preserves uploaded model dimensions in source axes", () => {
    expect(dimensionValuesForDisplayModel(uploadedModel)).toEqual({
      x: 120,
      y: 88,
      z: 34,
      units: "mm"
    });
  });
});

describe("part size", () => {
  const inches = { x: 10, y: 2, z: 1, units: "in" };

  test("reads in either unit", () => {
    expect(sizeLabel(inches, "US")).toBe("10 × 2 × 1 in");
    expect(sizeLabel(inches, "SI")).toBe("254 × 50.8 × 25.4 mm");
  });

  test("is unusual below 1 mm and above 10 m, whichever unit it is stored in", () => {
    const longest = (x: number, units: string) => unusualSizeWarning({ x, y: x / 2, z: x / 4, units }, "SI");
    expect(longest(1, "mm")).toBeUndefined();
    expect(longest(10_000, "mm")).toBeUndefined();
    expect(longest(0.99, "mm")).toContain("0.99 mm");
    expect(longest(10_001, "mm")).toContain("10,001 mm");
    expect(longest(0.03, "in")).toContain("0.762 mm");
    expect(longest(300, "in")).toBeUndefined();
  });
});
