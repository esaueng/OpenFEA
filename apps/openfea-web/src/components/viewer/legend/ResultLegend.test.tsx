import type { ResultField } from "@openfea/schema";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { type ResolvedResultColorScale, resolveResultColorScale, RESULT_ABOVE_RANGE_COLOR, RESULT_BELOW_RANGE_COLOR, resultScaleCssGradient } from "../../../resultColorScale";
import { ResultColorScaleContext } from "../viewerContexts";
import { displayedLegendTickLabels, legendDeformationLabel } from "./legendMath";
import { ResultLegend } from "./ResultLegend";

const stressField: ResultField = { id: "s", runId: "run", type: "stress", location: "face", values: [2, 80], min: 2, max: 80, units: "MPa" };

function markup(props: Partial<Parameters<typeof ResultLegend>[0]> = {}, scale?: ResolvedResultColorScale): string {
  const wrap = (node: ReactNode) => (scale ? <ResultColorScaleContext.Provider value={scale}>{node}</ResultColorScaleContext.Provider> : node);
  return renderToStaticMarkup(<>{wrap(<ResultLegend resultMode="stress" resultFields={[stressField]} unitSystem="SI" {...props} />)}</>);
}

describe("result legend", () => {
  test("paints its bar with the renderer's colour scale", () => {
    const scale = resolveResultColorScale({ type: "stress", automaticRange: { min: 2, max: 80 } });
    expect(markup({ flat: true }, scale)).toContain(`background:${resultScaleCssGradient(scale)}`);
    // Upright the highest value is at the top.
    expect(markup({}, scale)).toContain(`background:${resultScaleCssGradient(scale).replace("90deg", "0deg")}`);
  });

  test("keys the out-of-range colours of a manual range, and only then", () => {
    const manual = resolveResultColorScale({ type: "stress", automaticRange: { min: 2, max: 80 }, setting: { rangeMode: "manual", bands: "continuous", manualMin: 10, manualMax: 50 } });
    const html = markup({}, manual);

    expect(html).toContain(`background:${RESULT_BELOW_RANGE_COLOR}"></i>Below 10`);
    expect(html).toContain(`background:${RESULT_ABOVE_RANGE_COLOR}"></i>Above 50`);
    expect(markup()).not.toContain("Below ");
  });

  test("places each value along the scale, whichever way it runs", () => {
    for (const flat of [true, false]) expect([...markup({ flat }).matchAll(/<span style="--at:([^"]+)">/g)].map(([, at]) => at)).toEqual(["0%", "25%", "50%", "75%", "100%"]);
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

  test("marks the value that counts, which stays in sight while the rest of the scale does not", () => {
    const field: ResultField = { ...stressField, type: "safety_factor", units: "", values: [0.5, 9], min: 0.5, max: 9 };
    const html = markup({ resultMode: "safety_factor", resultFields: [field] });
    expect(html.match(/class="at-limit"[^>]*>([^<]+)/)?.[1]).toBe("1");
    expect(markup()).not.toContain("at-limit");
    expect(markup({ notJudged: ["corner"] } as never)).toContain("legend-hatch-key");
  });

  test("shows the deformation it is given", () => {
    expect(markup({ deformationLabel: "Bent shape: ×200 (exaggerated)" })).toContain("Bent shape: ×200 (exaggerated)");
  });

  test("leaves out the values at the quarters where they would run into the ends", () => {
    const quarters = (max: number) => markup({ flat: true, resultFields: [{ ...stressField, values: [20, max], min: 20, max }] }).match(/--at:(25|75)%">\d/g)?.length ?? 0;
    expect(quarters(80)).toBe(2);
    expect(quarters(16079.3)).toBe(0);
  });
});

describe("legend wording", () => {
  test("names the deformation actually drawn", () => {
    expect(legendDeformationLabel({ vectorScale: 0, factor: null, capped: false }, "stress", 1)).toBeNull();
    expect(legendDeformationLabel({ vectorScale: 0.2, factor: 200, capped: false }, "stress", 1)).toBe("Bent shape: ×200 (exaggerated)");
    expect(legendDeformationLabel({ vectorScale: 0.0005, factor: 0.5, capped: false }, "stress", 1)).toBe("Bent shape: ×0.5 (reduced)");
    expect(legendDeformationLabel({ vectorScale: 0.001, factor: 1, capped: false }, "stress", 1)).toBe("Bent shape: true scale (1:1)");
    expect(legendDeformationLabel({ vectorScale: 0.04, factor: null, capped: false }, "mode_shape", 1.5)).toBe("Drawn × 1.5");
    expect(legendDeformationLabel({ vectorScale: 0.04, factor: null, capped: false }, "stress", 1)).toBe("Bent shape, scale unknown");
  });
});
