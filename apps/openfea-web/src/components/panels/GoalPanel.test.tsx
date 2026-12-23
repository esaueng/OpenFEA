// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { StudyGoal } from "@openfea/schema";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createOpenEdits, type OpenEdits } from "../../state/openEdits";
import { sampleProject, sampleWorkspace } from "../../state/testSupport";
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
  const props = { activeStep: "goal", project: { ...project, unitSystem }, displayModel, study: { ...study, ...(goal ? { goal } : {}) }, openEdits: edits, missingRunItems: [], runReadiness: [], onGoalChange: (next: StudyGoal) => stored.push(next) } as unknown as RightPanelProps;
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
