// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Study, StudyGoal } from "@openfea/schema";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createOpenEdits, type OpenEdits } from "../../state/openEdits";
import { askRun, setupOf, summaryOf, type AskedRun } from "../../state/analysisAnswers.testSupport";
import { sampleProject, sampleWorkspace, studyAnswerOf } from "../../state/testSupport";
import { createWorkspaceStore } from "../../state/workspaceState";
import { RightPanel, type RightPanelProps } from "../RightPanel";

let stored: StudyGoal[];
let edits: OpenEdits;
beforeEach(async () => {
  stored = [];
  edits = createOpenEdits({ store: createWorkspaceStore(await sampleWorkspace()) });
});
afterEach(cleanup);

async function show(goal?: StudyGoal, unitSystem: "SI" | "US" = "SI") {
  const { project, displayModel, study } = await sampleProject();
  const props = { activeStep: "goal", project: { ...project, unitSystem }, displayModel, study: { ...study, ...(goal ? { goal } : {}) }, openEdits: edits, onGoalChange: (next: StudyGoal) => stored.push(next) } as unknown as RightPanelProps;
  render(<RightPanel {...props} />);
}

const factor = () => screen.getByRole<HTMLInputElement>("textbox", { name: /^Safety factor/ });
const movement = () => screen.getByRole<HTMLInputElement>("textbox", { name: /^Largest movement/ });
function type(field: HTMLInputElement, text: string): void {
  fireEvent.change(field, { target: { value: text } });
  fireEvent.blur(field);
}

test("shows the starting goal as such and stores nothing until a field is left with another value", async () => {
  await show();
  expect(factor().value).toBe("2");
  expect(movement().value).toBe("");
  expect(screen.getByText(/A study starts with a safety factor of 2/)).toBeTruthy();
  fireEvent.blur(factor());
  expect(stored).toEqual([]);
  type(factor(), "1.5");
  expect(stored).toEqual([{ safetyFactor: 1.5 }]);
});

test("takes the movement in any unit of length, and an empty field asks for nothing of its kind", async () => {
  await show({ safetyFactor: 3, maxDisplacementMm: 0.2 });
  expect(screen.queryByText(/A study starts with/)).toBeNull();
  type(movement(), "0.01 in");
  expect(stored.at(-1)).toEqual({ safetyFactor: 3, maxDisplacementMm: 0.254 });
  type(factor(), "");
  expect(stored.at(-1)).toEqual({ maxDisplacementMm: 0.2 });
});

test("keeps what cannot be a goal on screen with the reason, and holds a run back for it", async () => {
  await show();
  type(factor(), "0");
  expect(stored).toEqual([]);
  expect(screen.getByRole("alert").textContent).toBe("Enter a number above zero, or leave the field empty.");
  expect(edits.commit()).toBe(false);
  fireEvent.keyDown(factor(), { key: "Escape" });
  expect(factor().value).toBe("2");
  expect(edits.commit()).toBe(true);
});

test("asks for nothing, says what that means, and goes back to the starting goal", async () => {
  await show();
  fireEvent.click(screen.getByRole("button", { name: "Ask for nothing" }));
  expect(stored).toEqual([{}]);
  cleanup();
  await show({});
  expect(screen.getByText(/The results give the figures, without a yes or no/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ask for a safety factor of 2" }));
  expect(stored.at(-1)).toEqual({ safetyFactor: 2 });
});

/** The goal form of another analysis, before a run or beside what a real run found. */
function showOther({ solved = false, unitSystem = "SI", outdatedBy = null, ...asked }: AskedRun & { solved?: boolean; unitSystem?: "SI" | "US"; outdatedBy?: string | null }) {
  const { project, study, displayModel } = setupOf(asked);
  const answer = solved ? askRun({ ...asked, result: { outdatedBy } }) : null;
  const props = { activeStep: "goal", project: { ...project, unitSystem }, displayModel, study, answer, resultSummary: solved ? summaryOf(asked.run, asked.change) : undefined, openEdits: edits, onGoalChange: (next: StudyGoal) => stored.push(next), onStepSelect: (step: string) => steps.push(step) } as unknown as RightPanelProps;
  return render(<RightPanel {...props} />).container;
}
const steps: string[] = [];
const field = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
const fieldNames = () => screen.getAllByRole("textbox").map((input) => input.getAttribute("aria-label") ?? input.closest("label")?.querySelector("span")?.textContent);
const found = (container: HTMLElement) => [...container.querySelectorAll(".goal-found")].map((line) => line.textContent);

test("each analysis asks what can be judged for it", () => {
  const asked = (run: AskedRun["run"], study?: AskedRun["study"]) => {
    showOther({ run, study });
    const names = fieldNames();
    cleanup();
    return names;
  };
  expect(asked("buckling")).toEqual(["Times the load before it buckles, at least"]);
  expect(asked("modal")).toEqual(["Lowest natural frequency, at least", "Lower end", "Upper end"]);
  expect(asked("harmonic")).toEqual(["Largest movement, at most"]);
  expect(asked("dynamic")).toEqual(["Safety factor, at least", "Largest movement, at most"]);
  expect(asked("heatMedium")).toEqual(["Warmest place, at most", "Coldest place, at least"]);
  expect(asked("yieldMedium", (study) => ({ ...study, solverSettings: { ...study.solverSettings, yielding: true } }) as Study)).toEqual(["Largest movement, at most", "Permanent strain, at most", "Safety factor, at least"]);
});

test("names the goal an analysis starts with, and asks nothing of one that starts without", () => {
  showOther({ run: "buckling" });
  expect(field(/^Times the load/).value).toBe("3");
  expect(screen.getByText(/A study starts with 3 times the load; enter what your part needs/)).toBeTruthy();
  cleanup();
  showOther({ run: "modal" });
  expect(screen.getByText(/Nothing is asked of the part/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Ask for/ })).toBeNull();
});

test("shows what was found beside each goal, with its state", () => {
  const container = showOther({ run: "heatFine", other: "heatMedium", goal: { maxTemperatureC: 1000, minTemperatureC: 500 }, solved: true });
  const [warmest, coldest] = found(container);
  expect(warmest).toMatch(/^Found [\d.,]+ °C/);
  expect(coldest).toMatch(/°CMissed$/);
  fireEvent.click(screen.getByRole("button", { name: "Back to the results" }));
  expect(steps).toEqual(["results"]);
});

test("holds the figures of an outdated run against no goal", () => {
  expect(found(showOther({ run: "buckling5", other: "buckling", solved: true }))).toHaveLength(1);
  cleanup();
  expect(found(showOther({ run: "buckling5", other: "buckling", solved: true, outdatedBy: "Load updated." }))).toEqual([]);
});

test("shows no figure of a part that gives way beside its goal, only that it is missed", () => {
  const container = showOther({ run: "yield20000", goal: { maxDisplacementMm: 2 }, solved: true });
  expect(found(container)).toEqual(["Found Gives wayMissed"]);
});

test("stores the two ends of a band together, and says which one is missing or wrong", () => {
  showOther({ run: "modal", goal: { minFrequencyHz: 40 } });
  type(field("Lower end"), "45");
  expect(stored).toEqual([]);
  expect(screen.getByRole("alert").textContent).toBe("Type the upper end too.");
  expect(edits.commit()).toBe(false);
  type(field("Upper end"), "40");
  expect(screen.getByRole("alert").textContent).toBe("The upper end has to be above the lower one.");
  type(field("Upper end"), "0.055 kHz");
  expect(stored).toEqual([{ minFrequencyHz: 40, clearBandHz: [45, 55] }]);
  cleanup();
  showOther({ run: "modal", goal: { minFrequencyHz: 40, clearBandHz: [45, 55] } });
  fireEvent.change(field("Lower end"), { target: { value: "" } });
  type(field("Upper end"), "");
  expect(stored.at(-1)).toEqual({ minFrequencyHz: 40 });
});

test("takes temperatures below zero, in the units of the project", () => {
  showOther({ run: "heatMedium", unitSystem: "US" });
  type(field(/^Coldest place/), "14");
  expect(stored[0]!.minTemperatureC).toBeCloseTo(-10, 6);
  type(field(/^Warmest place/), "-300 °C");
  expect(screen.getByRole("alert").textContent).toBe("Enter a temperature above absolute zero, or leave the field empty.");
});

test("a new goal is judged on the run that is there", () => {
  const asked = { run: "buckling5", other: "buckling" } as const;
  const { project, study, displayModel } = setupOf(asked);
  const result = { runId: "run-now", summary: summaryOf(asked.run), fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: null };
  const answerTo = (minLoadFactor: number) => studyAnswerOf({ project, study: { ...study, goal: { minLoadFactor } } as Study, displayModel, result })!.kind;
  expect([answerTo(1e6), answerTo(1e-3)]).toEqual(["no", expect.not.stringMatching(/^(no|outdated)$/)]);
});

test("a factor has a slider on the same number, which is stored once it is let go", async () => {
  await show({ safetyFactor: 2, maxDisplacementMm: 1 });
  const slider = screen.getByRole<HTMLInputElement>("slider");
  fireEvent.change(slider, { target: { value: "2.6" } });
  expect(factor().value).toBe("2.6");
  expect(stored).toEqual([]);
  fireEvent.pointerUp(slider);
  expect(stored).toEqual([{ safetyFactor: 2.6, maxDisplacementMm: 1 }]);
  cleanup();
  // There is nothing to move where no factor is asked.
  await show({ maxDisplacementMm: 1 });
  expect(screen.queryByRole("slider")).toBeNull();
});

test("what was found stands on a bar beside its goal, where it can be measured", () => {
  const bars = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(".goal-bar")].map(({ dataset, style }) => [dataset.state, Number(style.getPropertyValue("--at")) >= 0.5]);
  expect(bars(showOther({ run: "buckling5", other: "buckling", goal: { minLoadFactor: 1e-3 }, solved: true }))).toEqual([[expect.stringMatching(/^(met|open)$/), true]]);
  cleanup();
  expect(bars(showOther({ run: "buckling5", other: "buckling", goal: { minLoadFactor: 1e6 }, solved: true }))).toEqual([["missed", false]]);
  cleanup();
  // No true zero in °C to measure from.
  expect(bars(showOther({ run: "heatFine", other: "heatMedium", goal: { maxTemperatureC: 1000 }, solved: true }))).toEqual([]);
});

test("says what to type where the text has no number in it", async () => {
  await show();
  type(factor(), "high");
  expect(screen.getByRole("alert").textContent).toBe("Type a number, such as 2.");
  cleanup();
  await show();
  type(movement(), "small");
  expect(screen.getByRole("alert").textContent).toBe("Type a length, such as 0.5 mm.");
});
