// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ResultField } from "@openfea/schema";
import { afterEach, describe, expect, test, vi } from "vitest";
import { resolveResultColorScale } from "../../../resultColorScale";
import type { ResultColorScaleControl } from "../../../state/colorScale";
import { ResultColorScaleContext } from "../viewerContexts";
import { ResultLegend } from "./ResultLegend";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const field: ResultField = { id: "s", runId: "run", type: "stress", component: "von_mises", location: "face", values: [0, 40], min: 0, max: 40, units: "MPa" };
const automatic: ResultColorScaleControl = { setting: { rangeMode: "auto", bands: "continuous" }, range: "result", limit: { name: "Yield strength", label: "Yield strength 276 MPa" }, limitMissing: null, overLimit: null, displayMin: 0, displayMax: 40, units: "MPa" };

function show(control: Partial<ResultColorScaleControl> = {}, { busy = false, singleKeys = true, resultMode = "stress" as "stress" | "safety_factor", peakLabel = undefined as string | undefined } = {}) {
  const onColorScaleChange = vi.fn();
  const onScaleEnd = vi.fn();
  const current = { ...automatic, ...control };
  const scale = resolveResultColorScale({ type: resultMode, automaticRange: { min: 0, max: 40 }, limit: current.range === "limit" ? 276 : undefined, setting: current.setting });
  render(
    <ResultColorScaleContext.Provider value={scale}>
      <ResultLegend resultMode={resultMode} resultFields={[{ ...field, type: resultMode }]} unitSystem="SI" peakLabel={peakLabel} scaleControls={{ control: current, busy, singleKeys, onColorScaleChange, onScaleEnd }} />
    </ResultColorScaleContext.Provider>
  );
  return { onColorScaleChange, onScaleEnd };
}

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
function type(end: "Lowest" | "Highest", text: string) {
  if (!screen.queryByRole("spinbutton")) {
    const opener = button(new RegExp(`^${end} value of the scale`));
    opener.focus();
    fireEvent.click(opener);
  }
  fireEvent.change(screen.getByRole("spinbutton", { name: `${end} value of the scale` }), { target: { value: text } });
}
const enter = (key: string) => fireEvent.keyDown(screen.getByRole("spinbutton"), { key });

describe("what the scale ends at", () => {
  test("is chosen between the limit, by name and value, and this result", () => {
    const { onScaleEnd } = show();
    expect(button("This result").getAttribute("aria-pressed")).toBe("true");
    expect(button("Yield strength 276 MPa").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button("Yield strength 276 MPa"));
    fireEvent.click(button("This result"));
    expect(onScaleEnd.mock.calls).toEqual([["limit"], ["result"]]);
  });

  test("at the limit the scale lists the color of what is over it, once something is", () => {
    show({ range: "limit", displayMax: 276 });
    expect(button("Highest value of the scale: 276 MPa")).toBeTruthy();
    expect(screen.queryByText(/^Over the limit|^Below|^Above/)).toBeNull();
    cleanup();
    show({ range: "limit", displayMax: 276, overLimit: "colors" });
    expect(screen.getByText("Over the limit")).toBeTruthy();
    expect(screen.queryByText(/^Below/)).toBeNull();
  });

  test("a peak over the limit is named where the averaged colors stay below it", () => {
    show({ range: "limit", displayMax: 276, overLimit: "peak" }, { peakLabel: "Peak 317.7 MPa" });
    expect(screen.getByText("Peak 317.7 MPa, over the limit (element, unaveraged)")).toBeTruthy();
    expect(screen.getByText("Over the limit, only the peak")).toBeTruthy();
    expect(screen.getByText(/, none over the limit$/)).toBeTruthy();
  });

  test("is no choice where no limit is known, and says why when one was asked for", () => {
    show({ limit: null });
    expect(screen.queryByRole("group", { name: "What the scale ends at" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^This result|^Back to|strength/ })).toBeNull();
    cleanup();
    show({ limit: null, limitMissing: "this result has no safety factor" });
    expect(screen.getByText("No limit shown: this result has no safety factor.")).toBeTruthy();
  });

  test.each([["stress", "Back to this result"], ["safety_factor", "Back to the fixed scale"]] as const)("after a typed end of the %s there is one way back, which leaves the focus on the scale", (resultMode, label) => {
    const { onScaleEnd } = show({ limit: null, range: "typed" }, { resultMode });
    fireEvent.click(button(label));
    expect(onScaleEnd).toHaveBeenCalledWith("result");
    expect(document.activeElement).toBe(button(/^Highest value/));
  });

  test("names its key only while single keys are on", () => {
    show();
    expect(button("This result").title).toMatch(/ \(R\)$/);
    expect(button("This result").getAttribute("aria-keyshortcuts")).toBe("R");
    cleanup();
    show({}, { singleKeys: false });
    expect(button("This result").title).not.toContain("(R)");
    expect(button("This result").hasAttribute("aria-keyshortcuts")).toBe(false);
  });
});

describe("a typed end", () => {
  test("is converted from the unit that was typed", () => {
    const { onColorScaleChange } = show();
    type("Highest", "20 mm");
    enter("Enter");
    expect(onColorScaleChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("mm measures length");
    type("Highest", "20 psi");
    enter("Enter");
    expect(onColorScaleChange.mock.calls[0]![0]).toMatchObject({ rangeMode: "manual", manualMin: 0 });
    expect(onColorScaleChange.mock.calls[0]![0].manualMax).toBeCloseTo(0.137895, 6);
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(document.activeElement).toBe(button(/^Highest value/));
  });

  test("has to leave the lowest below the highest", () => {
    const { onColorScaleChange } = show();
    type("Lowest", "40");
    enter("Enter");
    expect(screen.getByRole("alert").textContent).toBe("The lowest value has to be below the highest.");
    expect(onColorScaleChange).not.toHaveBeenCalled();
  });

  test("changes nothing when it is left as it was, or by Escape", () => {
    const { onColorScaleChange } = show();
    fireEvent.click(button(/^Highest value/));
    expect((document.activeElement as HTMLInputElement).value).toBe("40");
    fireEvent.blur(screen.getByRole("spinbutton"));
    type("Highest", "12");
    enter("Escape");
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(onColorScaleChange).not.toHaveBeenCalled();
  });
});

test("the menu of the scale chooses continuous colors or 8 bands", () => {
  const { onColorScaleChange } = show();
  fireEvent.click(button("Colors of the scale"));
  expect(screen.getByRole("menuitemradio", { name: "Continuous" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "8 bands" }));
  expect(onColorScaleChange).toHaveBeenCalledWith({ rangeMode: "auto", bands: "bands8" });
});

test("an end of a small range is named by its value and unit, not by the digits left of the power of ten", () => {
  const small = { min: 0, max: 0.0021 };
  const scale = resolveResultColorScale({ type: "displacement", automaticRange: small });
  render(
    <ResultColorScaleContext.Provider value={scale}>
      <ResultLegend resultMode="displacement" resultFields={[{ ...field, type: "displacement", component: undefined, values: [0, 0.0021], ...small, units: "mm" }]} unitSystem="SI" scaleControls={{ control: { ...automatic, limit: null, displayMax: 0.0021, units: "mm" }, busy: false, singleKeys: true, onColorScaleChange: vi.fn(), onScaleEnd: vi.fn() }} />
    </ResultColorScaleContext.Provider>
  );
  expect(button("Highest value of the scale: 0.0021 mm").textContent).toBe("2.1");
});

describe("on a narrow screen", () => {
  const narrow = () => vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width"), addEventListener: vi.fn(), removeEventListener: vi.fn() }));

  test("the scale is a band without title, counts or grip, and its menu has the ends too", () => {
    narrow();
    const { onScaleEnd } = show({ range: "limit", displayMax: 276, overLimit: "peak" }, { peakLabel: "Peak 317.7 MPa" });
    expect(document.querySelector(".analysis-legend")).toBeNull();
    expect(document.querySelector(".legend-band .legend-words")!.textContent).toBe("MPaOver the limitYield strength 276 MPa");
    expect(screen.queryByRole("button", { name: "Resize results legend" })).toBeNull();
    fireEvent.click(button("Colors of the scale"));
    expect(screen.getAllByRole("menuitemradio").map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([["Yield strength 276 MPa", "true"], ["This result", "false"], ["Continuous", "true"], ["8 bands", "false"]]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "This result" }));
    expect(onScaleEnd).toHaveBeenCalledWith("result");
  });

  test("the fixed scale of the safety factor has a menu only to leave typed ends", () => {
    narrow();
    show({ limit: null }, { resultMode: "safety_factor" });
    expect(screen.queryByRole("button", { name: "Colors of the scale" })).toBeNull();
    cleanup();
    show({ limit: null, range: "typed" }, { resultMode: "safety_factor" });
    fireEvent.click(button("Colors of the scale"));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Back to the fixed scale"]);
  });
});

test("the scale is held while the figures of a report are captured", () => {
  show({}, { busy: true });
  for (const name of [/^Lowest value/, /^Highest value/, "Yield strength 276 MPa", "This result", "Colors of the scale"]) expect(button(name).disabled).toBe(true);
});
