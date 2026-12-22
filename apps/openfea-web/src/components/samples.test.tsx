// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { SampleChooser } from "./panels/SampleChooser";
import { StartScreen } from "./StartScreen";

afterEach(cleanup);

const renderStart = () => {
  const onLoadSample = vi.fn();
  render(<StartScreen onLoadSample={onLoadSample} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} files={{ list: async () => [], remove: async () => undefined } as never} />);
  return onLoadSample;
};
const analysis = (name: string) => within(screen.getByRole("group", { name: "Analysis type" })).getByRole("button", { name: new RegExp(`^${name}`) });

test("the start screen opens a sample with one click", () => {
  const onLoadSample = renderStart();
  fireEvent.click(screen.getByRole("button", { name: "Open Beam Demo sample" }));
  expect(onLoadSample).toHaveBeenCalledWith("plate", "static_stress");
});

test("Try a sample follows the chosen analysis, and opens a part that is offered for it", () => {
  const onLoadSample = renderStart();
  fireEvent.click(analysis("Buckling"));
  expect(analysis("Buckling").getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("button", { name: "Open Bracket Demo sample" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /Try a sample.*Column · buckling/ }));
  expect(onLoadSample).toHaveBeenCalledWith("column", "linear_buckling");
});

test("the panel's chooser moves to an offered part when the analysis has no sample of the current one", () => {
  const onLoadSample = vi.fn();
  render(<SampleChooser sampleModel="bracket" analysisType="static_stress" onLoadSample={onLoadSample} />);
  expect(screen.getByRole("button", { name: "Select Bracket Demo sample" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(analysis("Buckling"));
  expect(screen.getByRole("button", { name: "Select Column Demo sample" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Open column sample" }));
  expect(onLoadSample).toHaveBeenCalledWith("column", "linear_buckling");

  // Back to an analysis that has the bracket, the first choice still stands.
  fireEvent.click(analysis("Modal"));
  expect(screen.getByRole("button", { name: "Select Bracket Demo sample" }).getAttribute("aria-pressed")).toBe("true");
});
