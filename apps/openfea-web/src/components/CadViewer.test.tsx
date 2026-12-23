import { bracketDisplayModel } from "@openfea/samples";
import type { CanvasProps } from "@react-three/fiber";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { CadViewer } from "./CadViewer";

const canvas = vi.hoisted(() => ({ props: undefined as CanvasProps | undefined }));
vi.mock("@react-three/fiber", async (original) => ({
  ...(await original<typeof import("@react-three/fiber")>()),
  Canvas: (props: CanvasProps) => {
    canvas.props = props;
    return null;
  }
}));

type Props = ComponentProps<typeof CadViewer>;
const noop = () => {};
const props: Props = {
  displayModel: bracketDisplayModel, activeStep: "model", selectedFaceId: null, payloadObjectSelectionMode: false, selectedPayloadObject: null,
  onViewerMiss: noop, onSelectFace: noop, onOpenEntry: noop, viewMode: "model", resultMode: "stress", showDeformed: false, resultPlaybackPlaying: false, showDimensions: false,
  sectionPlane: { enabled: false, axis: "x", offset: 0.5, flipped: false }, stressExaggeration: 1, resultFields: [], unitSystem: "SI", themeMode: "dark",
  fitSignal: 0, viewAxis: null, viewAxisSignal: 0, loadMarkers: [], supportMarkers: [], printLayerOrientation: null
};
const markup = (overrides: Partial<Props> = {}) => renderToStaticMarkup(<CadViewer {...props} {...overrides} />);

describe("viewer shell", () => {
  test("draws only on demand, with the stencil buffer the section cap needs", () => {
    markup();
    expect(canvas.props?.frameloop).toBe("demand");
    expect(canvas.props?.gl).toMatchObject({ stencil: true });
  });

  test("lowers the pixel ratio while a result plays", () => {
    markup();
    const idle = canvas.props?.dpr as [number, number];
    markup({ resultPlaybackPlaying: true });
    const playing = canvas.props?.dpr as [number, number];

    expect(playing[1]).toBeLessThan(idle[1]);
    expect(playing[0]).toBe(1);
  });

  test("announces a model import over the viewport", () => {
    const html = markup({ importingModelFilename: "housing.step" });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('class="viewer-import-overlay" role="status"');
    expect(html).toContain("housing.step");
    expect(html).toContain("Large files may take a while.");
    expect(markup()).not.toContain("aria-busy");
  });

  test("shows the legend only for eligible results", () => {
    const results = { activeStep: "results", viewMode: "results" } as const;
    expect(markup({ ...results, resultsEligible: true })).toContain('class="analysis-legend"');
    expect(markup({ ...results, resultsEligible: false })).not.toContain('class="analysis-legend"');
    expect(markup({ ...results, activeStep: "loads", resultsEligible: true })).toContain('class="analysis-legend"');
  });

  test("says why a run without its surface shows no contours", () => {
    expect(markup({ activeStep: "results", viewMode: "results", resultsEligible: true })).toContain("This run has no stored result surface.");
  });
});
