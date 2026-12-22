import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { STUDY_ANALYSIS_TYPES } from "@openfea/schema";
import { sampleStudiesFor, sampleStudyFor } from "./sampleOptions";
import { SampleOptionCard } from "./SampleOptionCard";
import type { SampleAnalysisType } from "../lib/api";

describe("SampleOptionCard", () => {
  test("renders every sample option with accessible card labels", () => {
    const html = renderToStaticMarkup(
      <div>
        {sampleStudiesFor("static_stress").map((option) => (
          <SampleOptionCard key={option.id} option={option} selected={option.id === "bracket"} onSelect={vi.fn()} onOpen={vi.fn()} />
        ))}
      </div>
    );

    expect(html).toContain("Bracket Demo");
    expect(html).toContain("Beam Demo");
    expect(html).toContain("Cantilever Demo");
    expect(html).toContain('aria-label="Select Bracket Demo sample"');
    expect(html).toContain('aria-label="Select Beam Demo sample"');
    expect(html).toContain('aria-label="Select Cantilever Demo sample"');
    expect(html).toContain("sample-thumbnail");
  });

  test("wires single click, double click, and keyboard selection handlers", () => {
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    const element = SampleOptionCard({
      option: sampleStudyFor("plate", "static_stress"),
      selected: false,
      onSelect,
      onOpen
    });

    element.props.onClick();
    element.props.onDoubleClick();
    element.props.onKeyDown({ key: " ", preventDefault: vi.fn() });
    element.props.onKeyDown({ key: "Enter", preventDefault: vi.fn() });

    expect(onSelect).toHaveBeenCalledTimes(3);
    expect(onSelect).toHaveBeenCalledWith("plate");
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("plate");
  });

  test("opens on a single click or key press when openOnClick is set", () => {
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    const element = SampleOptionCard({ option: sampleStudyFor("cantilever", "static_stress"), selected: false, openOnClick: true, onSelect, onOpen });

    element.props.onClick();
    element.props.onKeyDown({ key: "Enter", preventDefault: vi.fn() });

    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(onOpen).toHaveBeenCalledWith("cantilever");
    expect(onSelect).not.toHaveBeenCalled();
    expect(element.props.onDoubleClick).toBeUndefined();
    expect(element.props["aria-pressed"]).toBeUndefined();
    expect(element.props["aria-label"]).toBe("Open Cantilever Demo sample");
  });

  test("describes modal and thermal sample setup instead of structural loads", () => {
    const modalHtml = renderToStaticMarkup(
      <SampleOptionCard option={sampleStudyFor("bracket", "modal_analysis")} selected onSelect={vi.fn()} onOpen={vi.fn()} />
    );
    const thermalHtml = renderToStaticMarkup(
      <SampleOptionCard option={sampleStudyFor("bracket", "steady_state_thermal")} selected onSelect={vi.fn()} onOpen={vi.fn()} />
    );

    expect(modalHtml).toContain("6 natural modes");
    expect(modalHtml).not.toContain("1,000 N");
    expect(modalHtml).not.toContain("sample-load");
    expect(thermalHtml).toContain("20 °C reference");
    expect(thermalHtml).toContain("10 kW/m² heat flux");
  });

  test("draws every sample on offer and says what it teaches", () => {
    for (const analysisType of STUDY_ANALYSIS_TYPES) {
      for (const option of sampleStudiesFor(analysisType)) {
        const html = renderToStaticMarkup(<SampleOptionCard option={option} selected={false} onSelect={vi.fn()} onOpen={vi.fn()} />);
        expect(html, `${option.id} ${analysisType}`).toContain('class="sample-face"');
        expect(html).toContain(`id="sample-${analysisType}-${option.id}-lesson"`);
        expect(html).toContain(`aria-describedby="sample-${analysisType}-${option.id}-setup sample-${analysisType}-${option.id}-lesson"`);
      }
    }
  });

  test("draws a two-way arrow only for a load that shakes", () => {
    const arrowHeads = (analysisType: SampleAnalysisType) =>
      renderToStaticMarkup(<SampleOptionCard option={sampleStudyFor("cantilever", analysisType)} selected={false} onSelect={vi.fn()} onOpen={vi.fn()} />)
        .match(/<g class="sample-load">.*?<\/g>/)?.[0].match(/<path/g)?.length;
    expect(arrowHeads("harmonic_response")).toBe(2);
    expect(arrowHeads("dynamic_structural")).toBe(1);
    expect(arrowHeads("static_stress")).toBe(1);
  });

  test("points the bracket's load sideways, the way it is applied", () => {
    const html = renderToStaticMarkup(<SampleOptionCard option={sampleStudyFor("bracket", "static_stress")} selected={false} onSelect={vi.fn()} onOpen={vi.fn()} />);
    expect(html).toMatch(/class="sample-load" transform="rotate\(/);
  });
});
