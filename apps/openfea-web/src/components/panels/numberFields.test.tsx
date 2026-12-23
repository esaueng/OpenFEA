// @vitest-environment happy-dom
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { resolveSafetyFactorBasis } from "../../safetyFactorBasis";
import { sampleProject } from "../../state/testSupport";
import { GoalPanel } from "./GoalPanel";
import { MaterialPanel } from "./MaterialPanel";
import { LoadCasesEditor } from "./boundary/LoadCasesEditor";
import type { RightPanelProps } from "./RightPanelProps";
import { SafetyFactorBasisControl } from "./SafetyFactorBasisControl";

afterEach(cleanup);

const { project, displayModel, study } = await sampleProject();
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
  expect(onAssignMaterial).toHaveBeenCalledTimes(1);
  enter(/^Wall count/, "4 walls");
  expect(onAssignMaterial.mock.calls.map(([, parameters]) => parameters)).toEqual([expect.objectContaining({ infillDensity: 35, wallCount: 3 }), expect.objectContaining({ infillDensity: 80, wallCount: 4 })]);
});

test("the factor of a load case in a combination is one step, and no unit is dropped from it", () => {
  const onLoadCasesChange = vi.fn();
  const loadCases = [{ id: "a", name: "Dead load", enabled: true, loadIds: study.loads.map(({ id }) => id) }];
  const loadCombinations = [{ id: "c", name: "Service", enabled: true, factors: [{ caseId: "a", factor: 1 }] }];
  render(<LoadCasesEditor studyType="static_stress" loadCases={loadCases} loadCombinations={loadCombinations} onChange={onLoadCasesChange} />);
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
  const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Allowable stress" });
  const enterStress = (text: string) => {
    fireEvent.change(field(), { target: { value: text } });
    fireEvent.blur(field());
  };
  expect(field().value).toBe("100");
  enterStress("20 mm");
  expect(screen.getByRole("alert", { hidden: true }).textContent).toContain("mm measures length");
  enterStress("-5");
  expect(screen.getByRole("alert", { hidden: true }).textContent).toBe("Enter a stress above zero.");
  expect(onChange).not.toHaveBeenCalled();
  enterStress("20 ksi");
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.calls[0]![0].allowableStress / 1e6).toBeCloseTo(137.895, 3);
});

test("the goal says what it cannot read, and does not turn into another one", () => {
  const onGoalChange = vi.fn();
  render(<GoalPanel {...panelProps({ onGoalChange })} />);
  const goal = (name: RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
  const enterGoal = (name: RegExp, text: string) => {
    fireEvent.change(goal(name), { target: { value: text } });
    fireEvent.blur(goal(name));
  };
  enterGoal(/^Safety factor/, "4 N");
  expect(screen.getByRole("alert").textContent).toContain("N measures force");
  enterGoal(/^Safety factor/, "1.5");
  enterGoal(/^Largest movement/, "3 MPa");
  expect(screen.getByRole("alert").textContent).toContain("MPa measures pressure");
  expect(onGoalChange.mock.calls).toEqual([[{ safetyFactor: 1.5 }]]);
});
