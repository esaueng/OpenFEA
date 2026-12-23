import type { ResultField } from "@openfea/schema";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { type ResolvedResultColorScale, resolveResultColorScale, RESULT_ABOVE_RANGE_COLOR, RESULT_BELOW_RANGE_COLOR, resultScaleCssGradient } from "../../../resultColorScale";
import { ResultColorScaleContext } from "../viewerContexts";
import { displayedLegendTickLabels, legendDeformationLabel, legendPeakText, resultLegendBasis } from "./legendMath";
import { ResultLegend } from "./ResultLegend";

const stressField: ResultField = { id: "s", runId: "run", type: "stress", location: "face", values: [2, 80], min: 2, max: 80, units: "MPa" };

function markup(props: Partial<Parameters<typeof ResultLegend>[0]> = {}, scale?: ResolvedResultColorScale): string {
  const wrap = (node: ReactNode) => (scale ? <ResultColorScaleContext.Provider value={scale}>{node}</ResultColorScaleContext.Provider> : node);
  return renderToStaticMarkup(<>{wrap(<ResultLegend resultMode="stress" resultFields={[stressField]} unitSystem="SI" {...props} />)}</>);
}

describe("result legend", () => {
  test("paints its bar with the renderer's colour scale", () => {
    const scale = resolveResultColorScale({ type: "stress", automaticRange: { min: 2, max: 80 } });
    expect(markup({}, scale)).toContain(`background:${resultScaleCssGradient(scale)}`);
  });

  test("keys the out-of-range colours of a manual range, and only then", () => {
    const manual = resolveResultColorScale({ type: "stress", automaticRange: { min: 2, max: 80 }, setting: { rangeMode: "manual", bands: "continuous", manualMin: 10, manualMax: 50 } });
    const html = markup({}, manual);

    expect(html).toContain(`background:${RESULT_BELOW_RANGE_COLOR}"></i>Below 10`);
    expect(html).toContain(`background:${RESULT_ABOVE_RANGE_COLOR}"></i>Above 50`);
    expect(markup()).not.toContain("Below ");
  });

  test("resizes from the keyboard with instructions a screen reader can reach", () => {
    const html = markup();
    const describedBy = html.match(/aria-label="Resize results legend" aria-describedby="([^"]+)"/)?.[1];

    expect(describedBy).toBeTruthy();
    expect(html).toContain(`<span id="${describedBy}" class="legend-resize-help">Arrow keys resize the legend`);
    expect(html).toContain('title="Double-click to reset legend size"');
  });

  test("writes a value far below the scale short, so it does not run into the next label", () => {
    expect(displayedLegendTickLabels(0.00004291, 1.692)).toEqual(["4.3e-5", "0.423", "0.846", "1.269", "1.692"]);
    expect(displayedLegendTickLabels(4.3e-13, 8.476)[0]).toBe("0");
    expect(displayedLegendTickLabels(0, 1.692)[0]).toBe("0");
    expect(displayedLegendTickLabels(0.05, 276)[0]).toBe("0.05");
  });

  test("shows a dash when no field backs it", () => {
    const html = markup({ resultFields: [] });
    expect(html).toContain('aria-label="No result range"><span>—</span>');
    expect(html).not.toMatch(/class="legend-basis"/);
  });

  test("says of a shape that only the shape is known", () => {
    const shape: ResultField = { ...stressField, type: "mode_shape", location: "node", values: [0, 1], min: 0, max: 1, units: "normalized" };
    const html = markup({ resultMode: "mode_shape", shownState: { shape: "Vibration shape" }, resultFields: [{ ...shape, frequencyHz: 80 }], deformationLabel: "Drawn × 1.8" });
    for (const words of ["Vibration shape", "share of the largest", "Drawn × 1.8", "Only the shape is known, not how far it moves."]) expect(html).toContain(words);
    expect(markup({ flat: true, resultMode: "mode_shape", resultFields: [shape] })).toContain("Shape only, no size");
  });

  test("says at which frequency the part is drawn, also on the band above it", () => {
    for (const flat of [false, true]) expect(markup({ flat, resultMode: "displacement", resultFields: [], shownState: { frequency: "at 373.5 Hz, where it moves most" } })).toContain("At 373.5 Hz, where it moves most");
  });

  test("states the safety-factor basis beside the limit mark", () => {
    const field: ResultField = { ...stressField, type: "safety_factor", units: "", min: 0.5, max: 9 };
    const html = markup({ resultMode: "safety_factor", resultFields: [field], safetyFactorBasis: { shortLabel: "ultimate, von Mises", limitNote: "below it the part breaks" } });

    expect(html).toContain("Safety factor (ultimate, von Mises)");
    expect(html).toContain("Line marks SF = 1: below it the part breaks");
  });

  test("shows the deformation it is given", () => {
    expect(markup({ deformationLabel: "Deformation: x200 (exaggerated)" })).toContain("Deformation: x200 (exaggerated)");
  });

  test("leaves out the values at the quarters where they would run into the ends", () => {
    const quarters = (max: number) => markup({ resultFields: [{ ...stressField, values: [20, max], min: 20, max }] }).match(/legend-tick-quarter/g)?.length ?? 0;
    expect(quarters(80)).toBe(2);
    expect(quarters(16079.3)).toBe(0);
  });
});

describe("legend wording", () => {
  test("names the deformation actually drawn", () => {
    expect(legendDeformationLabel({ vectorScale: 0, factor: null, capped: false }, "stress", 1)).toBeNull();
    expect(legendDeformationLabel({ vectorScale: 0.2, factor: 200, capped: false }, "stress", 1)).toBe("Deformation: x200 (exaggerated)");
    expect(legendDeformationLabel({ vectorScale: 0.0005, factor: 0.5, capped: false }, "stress", 1)).toBe("Deformation: x0.5 (reduced)");
    expect(legendDeformationLabel({ vectorScale: 0.001, factor: 1, capped: false }, "stress", 1)).toBe("Deformation: true scale (1:1)");
    expect(legendDeformationLabel({ vectorScale: 0.04, factor: null, capped: false }, "mode_shape", 1.5)).toBe("Drawn × 1.5");
    expect(legendDeformationLabel({ vectorScale: 0.04, factor: null, capped: false }, "stress", 1)).toBe("Deformed shape, scale unknown");
  });

  test("calls a displacement peak nodal: it was never averaged inside elements", () => {
    expect(legendPeakText("Peak 0.2 mm", "displacement")).toBe("Peak 0.2 mm (nodal)");
    expect(legendPeakText("Peak 80 MPa", "stress")).toBe("Peak 80 MPa (element, unaveraged)");
    expect(resultLegendBasis(true, { min: 0, max: 1 }, "displacement")).toBe("Nodal surface values");
  });
});
