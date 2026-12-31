// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Study } from "@openfea/schema";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ONE_COLUMN_QUERY, PHONE_QUERY } from "../../hooks/useMediaQuery";
import { computedResults, fakeSolver, sampleWorkspace } from "../../state/testSupport";
import { resultSessionReducer } from "../../state/resultSession";
import { createWorkspace, WorkspaceContext } from "../../state/workspace";
import { patchSlice, studyOf, type WorkspaceState } from "../../state/workspaceState";
import { AnswerStrip } from "./AnswerStrip";

beforeEach(() => { vi.stubGlobal("matchMedia", (query: string) => ({ matches: [ONE_COLUMN_QUERY, PHONE_QUERY].includes(query), addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function show(change: (state: WorkspaceState) => WorkspaceState = (state) => state) {
  const workspace = createWorkspace({ services: fakeSolver().services });
  const ready = await sampleWorkspace();
  workspace.store.update(() => change(ready));
  render(<WorkspaceContext value={workspace}><AnswerStrip /></WorkspaceContext>);
  return { ...workspace, state: () => workspace.store.getState() };
}

const answer = () => screen.getByRole("region", { name: "Answer" });
const withResult = (state: WorkspaceState): WorkspaceState => ({
  ...state,
  results: resultSessionReducer({}, { type: "completed", studyId: studyOf(state)!.id, runId: "run-1", bundle: computedResults("run-1", 20), inputsSignature: "s", currentSignature: "s", elapsedMs: 1 })
});
const withoutSupports = (state: WorkspaceState): WorkspaceState => {
  const project = state.document.project!;
  return patchSlice(state, "document", { project: { ...project, studies: project.studies.map((study) => ({ ...study, constraints: [] }) as Study) } });
};

describe("the answer at the head of a phone's sheet", () => {
  test("has the gauge, the words and the load before a run, and no way to results", async () => {
    await show();
    expect(answer().querySelector(".answer-gauge")!.textContent).toContain("?");
    expect(screen.getByRole("status").textContent).toMatch(/^Ready to run\./);
    expect(screen.getByRole("slider")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "All results" })).toBeNull();
  });

  test("leads to all results, over the setup and over a table", async () => {
    const { openSheet, state } = await show(withResult);
    act(() => openSheet("runs"));
    fireEvent.click(screen.getByRole("button", { name: "All results" }));
    expect(state()).toMatchObject({ navigation: { activeStep: "results" }, settings: { showsForm: true }, sheet: { tab: null, isFolded: false } });
  });

  test("a load that is tried leaves the sheet as it is", async () => {
    const { foldSheet, state } = await show(withResult);
    for (const isFolded of [false, true]) {
      act(() => foldSheet(isFolded));
      const before = [state().sheet, state().settings];
      const slider = screen.getByRole("slider");
      fireEvent.pointerDown(slider);
      fireEvent.change(slider, { target: { value: isFolded ? "900" : "1240" } });
      expect([state().sheet, state().settings]).toEqual(before);
      fireEvent.pointerUp(slider);
      expect([state().sheet, state().settings]).toEqual(before);
      expect(studyOf(state())!.loads[0]!.parameters.value).toBe(isFolded ? 900 : 1240);
    }
  });

  test("a question has all of the room, with what can be answered to it", async () => {
    await show(withoutSupports);
    await waitFor(() => expect(answer().getAttribute("data-sign")).toBe("question"));
    expect(answer().querySelector(".answer-gauge")).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
  });
});
