// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ResultField } from "@openfea/schema";
import { afterEach, describe, expect, test, vi } from "vitest";
import { resolveResultColorScale } from "../../../resultColorScale";
import type { ResultColorScaleControl } from "../../../state/colorScale";
import { ResultColorScaleContext } from "../viewerContexts";
import { ResultLegend } from "./ResultLegend";

afterEach(cleanup);

const field: ResultField = { id: "s", runId: "run", type: "stress", component: "von_mises", location: "face", values: [0, 40], min: 0, max: 40, units: "MPa" };
const automatic: ResultColorScaleControl = { setting: { rangeMode: "auto", bands: "continuous" }, range: "result", limitLabel: "Yield strength 276 MPa", displayMin: 0, displayMax: 40, units: "MPa" };

function show(control: Partial<ResultColorScaleControl> = {}, { busy = false, resultMode = "stress" as "stress" | "safety_factor" } = {}) {
  const onColorScaleChange = vi.fn();
  const onScaleEnd = vi.fn();
  const current = { ...automatic, ...control };
  const scale = resolveResultColorScale({ type: resultMode, automaticRange: { min: 0, max: 40 }, limit: current.range === "limit" ? 276 : undefined, setting: current.setting });
  render(
    <ResultColorScaleContext.Provider value={scale}>
      <ResultLegend resultMode={resultMode} resultFields={[{ ...field, type: resultMode }]} unitSystem="SI" scaleControls={{ control: current, busy, onColorScaleChange, onScaleEnd }} />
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

  test("at the limit the scale lists the color of what is over it", () => {
    show({ range: "limit", displayMax: 276 });
    expect(button("Highest value of the scale: 276")).toBeTruthy();
    expect(screen.getByText("Over the limit")).toBeTruthy();
    expect(screen.queryByText(/^Below/)).toBeNull();
  });

  test("is only this result where no limit is known, and fixed for the safety factor", () => {
    show({ limitLabel: null });
    expect(screen.queryByRole("button", { name: /strength/ })).toBeNull();
    expect(button("This result")).toBeTruthy();
    cleanup();
    show({ limitLabel: null }, { resultMode: "safety_factor" });
    expect(button("Fixed scale").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Colors of the scale" })).toBeNull();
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

test("the scale is held while the figures of a report are captured", () => {
  show({}, { busy: true });
  for (const name of [/^Lowest value/, /^Highest value/, "Yield strength 276 MPa", "This result", "Colors of the scale"]) expect(button(name).disabled).toBe(true);
});
