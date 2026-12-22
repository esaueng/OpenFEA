import { describe, expect, test } from "vitest";
import { RESULT_LEGEND_NO_VALUE, displayedLegendTickLabels, legendMeshStats, legendTickExponent, legendTickLabels, legendTickMultiplier, resultLegendBasis, resultLegendContentScale, resultLegendKeyboardResize, resultLegendRange, resultLegendResizeDimensions, resultLegendTicks, resultLegendTitle } from "./legendMath";

describe("legend scale", () => {
  test("keeps result legend extrema labels separate from numeric ticks", () => {
    expect(legendTickLabels(88.3, 156.6)).toEqual(["88.3", "105.4", "122.4", "139.5", "156.6"]);
  });

  test("labels the legend at its quarters, not only min, middle and max", () => {
    expect(displayedLegendTickLabels(88.3, 156.6)).toEqual(["88.3", "105.4", "122.4", "139.5", "156.6"]);
    expect(resultLegendTicks({ type: "stress", min: 88.3, max: 156.6 }).map((tick) => tick.position)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    // The two quarter labels are the ones a narrow legend may drop.
    expect(resultLegendTicks({ type: "stress", min: 0, max: 1 }).map((tick) => Boolean(tick.minor))).toEqual([false, true, false, true, false]);
  });

  test("factors a shared engineering exponent out of tiny or huge ranges", () => {
    // "0.00003152" beside "0.0007165" read as different precisions. Three significant
    // figures against one factored power of ten, shown with the unit.
    expect(legendTickExponent(0, 0.00143293)).toBe(-3);
    expect(displayedLegendTickLabels(0, 0.00143293)).toEqual(["0", "0.358", "0.716", "1.07", "1.43"]);
    expect(legendTickExponent(0.00003152, 0.0006)).toBe(-6);
    expect(displayedLegendTickLabels(0.00003152, 0.0006)).toEqual(["31.5", "174", "316", "458", "600"]);
    expect(legendTickExponent(0, 2.5e7)).toBe(6);
    expect(legendTickMultiplier(-3)).toBe("×10⁻³");
    expect(legendTickMultiplier(6)).toBe("×10⁶");
    expect(legendTickMultiplier(0)).toBe("");
    // Ordinary engineering ranges keep the KPI formatter the cards use.
    expect(legendTickExponent(0.05, 156.6)).toBe(0);
    expect(displayedLegendTickLabels(0, 0.0143293)).toEqual(["0", "0.003582", "0.007165", "0.01075", "0.01433"]);
  });

  test("ticks the fixed safety-factor scale at its band edges", () => {
    expect(resultLegendTicks({ type: "safety_factor", min: 0, max: 3 })).toEqual([
      { position: 0, label: "0" },
      { position: 1 / 3, label: "1" },
      { position: 2 / 3, label: "2" },
      { position: 1, label: "≥ 3" }
    ]);
    // A manual safety-factor range is labelled like any other scale.
    expect(resultLegendTicks({ type: "safety_factor", min: 1, max: 5 }).map((tick) => tick.label)).toEqual(["1", "2", "3", "4", "5"]);
  });

  test("shows a dash instead of inventing a range when no field backs the legend", () => {
    // The legend used to fall back to 28-142 MPa (or the 0-1 placeholder scale).
    expect(RESULT_LEGEND_NO_VALUE).toBe("—");
    expect(resultLegendRange(undefined, { min: 0, max: 1 })).toBeNull();
    expect(resultLegendRange({ min: 2, max: 9 }, { min: 2, max: 9 })).toEqual({ min: 2, max: 9 });
    expect(resultLegendRange({ min: 2, max: 9 }, { min: Number.NaN, max: 9 })).toBeNull();
  });

  test("names the contour basis so the bar and the element peak can differ honestly", () => {
    expect(resultLegendBasis(true, { min: 0.2, max: 1.746 }, "stress")).toBe("Nodal-averaged surface values");
    expect(resultLegendBasis(false, { min: 0.2, max: 1.746 }, "stress")).toBe("Face-sampled values");
    // The fixed safety-factor bar cannot show the field's own extent, so the line does.
    expect(resultLegendBasis(true, { min: 158, max: 10000 }, "safety_factor")).toBe("Nodal-averaged surface values: 158 to 10,000");
  });

  test("labels thermal fields with their actual engineering quantities", () => {
    expect(resultLegendTitle("temperature", "principal_max")).toBe("Temperature");
    expect(resultLegendTitle("heat_flux", "principal_max")).toBe("Heat flux");
    // Sentence case everywhere; uppercase is reserved for CSS-transformed eyebrows.
    expect(resultLegendTitle("stress", "von_mises")).toBe("Von Mises stress");
    expect(resultLegendTitle("stress", "principal_max")).toBe("Principal stress σ₁");
    expect(resultLegendTitle("stress", "max_shear")).toBe("Maximum shear stress");
    expect(resultLegendTitle("safety_factor", "von_mises")).toBe("Safety factor");
  });

  test("names the safety-factor basis in the legend title and limit note (plan 036 R3.4)", () => {
    expect(resultLegendTitle("safety_factor", "von_mises", { shortLabel: "yield, von Mises" })).toBe("Safety factor (yield, von Mises)");
    expect(resultLegendTitle("safety_factor", "von_mises", { shortLabel: "ultimate, von Mises" })).toBe("Safety factor (ultimate, von Mises)");
    // Other modes are not qualified by the basis.
    expect(resultLegendTitle("stress", "von_mises", { shortLabel: "yield, von Mises" })).toBe("Von Mises stress");
  });
});

describe("legend mesh statistics", () => {
  test("labels preset mesh summary values as estimates in the result legend", () => {
    expect(legendMeshStats({ nodes: 182400, elements: 119808, warnings: [], analysisSampleCount: 45000, quality: "ultra" })).toEqual({
      nodes: "182,400 (est.)",
      elements: "119,808 (est.)"
    });
  });

  test("shows solver-reported mesh statistics without an estimate marker", () => {
    expect(legendMeshStats({ nodes: 5132, elements: 18345, warnings: [], source: "core_solver" })).toEqual({
      nodes: "5,132",
      elements: "18,345"
    });
  });

  test("shows placeholders when no mesh summary exists instead of fabricated counts", () => {
    expect(legendMeshStats(undefined)).toEqual({ nodes: "--", elements: "--" });
  });
});

describe("legend resizing", () => {
  test("resizes the legend from the keyboard within the drag limits", () => {
    const limits = { maxHeight: 400, maxWidth: 500, minHeight: 154, minWidth: 280 };
    expect(resultLegendKeyboardResize({ width: 360, height: 154 }, "ArrowRight", false, limits)).toEqual({ width: 376, height: 154 });
    expect(resultLegendKeyboardResize({ width: 360, height: 154 }, "ArrowDown", true, limits)).toEqual({ width: 360, height: 218 });
    expect(resultLegendKeyboardResize({ width: 290, height: 154 }, "ArrowLeft", false, limits)).toEqual({ width: 280, height: 154 });
    expect(resultLegendKeyboardResize({ width: 490, height: 154 }, "ArrowRight", true, limits)).toEqual({ width: 500, height: 154 });
    expect(resultLegendKeyboardResize({ width: 360, height: 154 }, "Enter", false, limits)).toBeNull();
  });

  test("resizes the result legend from a bottom-right handle", () => {

    expect(resultLegendResizeDimensions({
      currentClientX: 520,
      currentClientY: 240,
      maxHeight: 576,
      maxWidth: 976,
      minHeight: 154,
      minWidth: 280,
      startClientX: 460,
      startClientY: 180,
      startHeight: 154,
      startWidth: 360
    })).toEqual({ width: 420, height: 214 });
  });

  test("clamps result legend resize to viewport-safe dimensions", () => {
    expect(resultLegendResizeDimensions({
      currentClientX: 80,
      currentClientY: 980,
      maxHeight: 576,
      maxWidth: 976,
      minHeight: 154,
      minWidth: 280,
      startClientX: 460,
      startClientY: 180,
      startHeight: 154,
      startWidth: 360
    })).toEqual({ width: 280, height: 576 });
  });

  test("scales result legend content as the legend is resized", () => {
    expect(resultLegendContentScale({ width: 360, height: 154 })).toBe(1);
    expect(resultLegendContentScale({ width: 720, height: 308 })).toBe(1.75);
    expect(resultLegendContentScale({ width: 280, height: 154 })).toBe(0.78);
    expect(resultLegendContentScale({ width: 1240, height: 720 })).toBe(2.4);
  });
});
