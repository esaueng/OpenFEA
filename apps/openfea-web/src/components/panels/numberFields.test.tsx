// @vitest-environment happy-dom
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { resolveSafetyFactorBasis } from "../../safetyFactorBasis";
import { computedResults, sampleProject } from "../../state/testSupport";
import { MaterialPanel } from "./MaterialPanel";
import { ResultsPanel } from "./ResultsPanels";
import type { RightPanelProps } from "./RightPanelProps";
import { SafetyFactorBasisControl } from "./SafetyFactorBasisControl";
import { LoadsPanel } from "./SupportsLoadsPanels";

afterEach(cleanup);

const { project, displayModel, study } = await sampleProject();
const { summary, fields } = computedResults("run-1", 40);
const panelProps = (overrides: Partial<RightPanelProps>) => ({ project, displayModel, study, selectedFace: null, ...overrides }) as RightPanelProps;
/** Also in a section that is folded away. */
const number = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("spinbutton", { name, hidden: true });
function enter(name: string | RegExp, text: string) {
  fireEvent.change(number(name), { target: { value: text } });
  fireEvent.blur(number(name));
}

test("no field is a number box of the browser, which drops a typed unit without a word", () => {
  const source = resolve(__dirname, "../..");
  const offenders = readdirSync(source, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
    .filter((file) => /type=(\{\s*)?["'`]number["'`]/.test(readFileSync(join(source, file), "utf8")));
  expect(offenders).toEqual([]);
});

test("infill and walls take their own unit and refuse another one", () => {
  const onAssignMaterial = vi.fn();
  const printed = { ...study, materialAssignments: [{ ...study.materialAssignments[0]!, materialId: "mat-pla", parameters: { manufacturingProcessId: "fdm", infillDensity: 80, wallCount: 3, layerOrientation: "z" } }] } as typeof study;
  render(<MaterialPanel {...panelProps({ study: printed, onAssignMaterial })} />);
  enter(/^Infill density/, "35 %");
  enter(/^Wall count/, "4 mm");
  expect(screen.getByRole("alert", { hidden: true }).textContent).toContain("mm measures length");
  enter(/^Wall count/, "4 walls");
  fireEvent.click(screen.getByRole("button", { name: /^Apply material/ }));
  expect(onAssignMaterial.mock.calls[0]![1]).toMatchObject({ infillDensity: 35, wallCount: 4 });
});

test("the factor of a load case in a combination is one step, and no unit is dropped from it", () => {
  const onLoadCasesChange = vi.fn();
  const loads = study.loads;
  const loadCases = [{ id: "a", name: "Dead load", enabled: true, loadIds: loads.map(({ id }) => id) }];
  const loadCombinations = [{ id: "c", name: "Service", enabled: true, factors: [{ caseId: "a", factor: 1 }] }];
  render(<LoadsPanel {...panelProps({ study: { ...study, loadCases, loadCombinations } as typeof study, draftLoadType: "force", draftLoadValue: 500, draftLoadDirection: "-Z", onLoadCasesChange })} />);
  enter("Dead load", "1.5 kN");
  expect(onLoadCasesChange).not.toHaveBeenCalled();
  expect(screen.getByRole("alert", { hidden: true }).textContent).toContain("kN measures force");
  enter("Dead load", "1.35");
  expect(onLoadCasesChange.mock.calls).toEqual([[loadCases, [{ ...loadCombinations[0]!, factors: [{ caseId: "a", factor: 1.35 }] }]]]);
});

test("an allowable stress is converted from the unit that was typed", () => {
  const onChange = vi.fn();
  const basis = resolveSafetyFactorBasis({ study: { ...study, safetyFactorBasis: { strength: "allowable", allowableStress: 1e8 } } as typeof study, displayModel, unitSystem: "SI" });
  render(<SafetyFactorBasisControl basis={basis} unitSystem="SI" onChange={onChange} />);
  expect(number("Allowable stress").value).toBe("100");
  enter("Allowable stress", "20 mm");
  expect(screen.getByRole("alert", { hidden: true }).textContent).toContain("mm measures length");
  enter("Allowable stress", "-5");
  expect(screen.getByRole("alert", { hidden: true }).textContent).toBe("Enter a positive allowable stress in MPa.");
  expect(onChange).not.toHaveBeenCalled();
  enter("Allowable stress", "20 ksi");
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.calls[0]![0].allowableStress / 1e6).toBeCloseTo(137.895, 3);
});

describe("in the results", () => {
  const show = (overrides: Partial<RightPanelProps> = {}) => {
    const onResultColorScaleSettingChange = vi.fn();
    const onDeformationScaleModeChange = vi.fn();
    render(<ResultsPanel {...panelProps({
      resultSummary: summary, resultFields: fields, resultMode: "stress", showDeformed: true, deformationScaleMode: { factor: 10 },
      resultColorScaleControl: { setting: { rangeMode: "manual", bands: "continuous", manualMin: 0, manualMax: 40 }, automaticMin: 0, automaticMax: 40, displayMin: 0, displayMax: 40, units: "MPa" },
      onResultColorScaleSettingChange, onDeformationScaleModeChange, ...overrides
    })} />);
    return { onResultColorScaleSettingChange, onDeformationScaleModeChange };
  };

  test("the color range is converted from the unit that was typed", () => {
    const { onResultColorScaleSettingChange } = show();
    enter("Color scale maximum", "20 mm");
    expect(onResultColorScaleSettingChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert", { hidden: true }).textContent).toContain("mm measures length");
    enter("Color scale maximum", "20 psi");
    expect(onResultColorScaleSettingChange.mock.calls[0]![0].manualMax).toBeCloseTo(0.137895, 6);
  });

  test("the deformation factor keeps the last number that could be read", () => {
    const { onDeformationScaleModeChange } = show();
    enter(/^Times the real movement/, "20 mm");
    expect(onDeformationScaleModeChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert", { hidden: true }).textContent).toContain("mm measures length");
    enter(/^Times the real movement/, "20×");
    expect(onDeformationScaleModeChange.mock.calls).toEqual([[{ factor: 20 }]]);
  });

  test("the target safety factor says what it cannot read, and does not turn into 1.5", () => {
    show();
    const capacity = () => document.querySelector(".capacity-readout strong")!.textContent;
    enter(/^Target factor of safety/, "3");
    const atThree = capacity();
    enter(/^Target factor of safety/, "4 N");
    expect(screen.getByRole("alert", { hidden: true }).textContent).toContain("N measures force");
    expect(capacity()).toBe(atThree);
    enter(/^Target factor of safety/, "1.5");
    expect(capacity()).not.toBe(atThree);
  });
});
