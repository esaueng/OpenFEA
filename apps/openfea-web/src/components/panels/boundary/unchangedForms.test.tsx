// @vitest-environment happy-dom
import { createRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { STUDY_ANALYSIS_TYPES, type DisplayModel, type Project, type Study } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
import { afterEach, describe, expect, test } from "vitest";
import { quantityAtArrow } from "../../../state/entryCommands";
import { openDocument } from "../../../state/projectDocument";
import { createStore } from "../../../state/store";
import { sampleProject } from "../../../state/testSupport";
import { createWorkspace, useWorkspaceState, WorkspaceContext } from "../../../state/workspace";
import { initialWorkspaceState } from "../../../state/workspaceState";
import { NO_LABELS } from "../../viewer/annotations/ViewLabels";
import { EntryBox } from "../../viewer/EntryBox";
import { InspectorPane } from "../../workspace/InspectorPane";

afterEach(cleanup);

/** Opens every section, support and load of a study, and enters and leaves each of their fields. Returns how many there were. */
function openAndLeaveAll(project: Project, displayModel: DisplayModel, study: Study): number {
  const workspace = createWorkspace();
  const { store, selection } = workspace;
  store.update(() => initialWorkspaceState({ document: { ...openDocument(project, displayModel), activeStudyId: study.id }, navigation: { homeRequested: false, activeStep: "model", openEntry: null } }));
  const { document: opened } = store.getState();
  const element = createRef<HTMLDivElement>();
  const labels = createStore(NO_LABELS);
  function Screen() {
    const openEntry = useWorkspaceState(({ navigation }) => navigation.openEntry);
    return (
      <>
        <InspectorPane project={project} displayModel={displayModel} study={study} />
        {openEntry ? <EntryBox key={openEntry.id} entryRef={openEntry} element={element} labels={labels} /> : null}
      </>
    );
  }
  const view = render(<WorkspaceContext value={workspace}><Screen /></WorkspaceContext>);
  let count = 0;
  const leaveEach = (where: string) => {
    const fields = view.container.querySelectorAll<HTMLInputElement>("input[type=text], input:not([type])");
    for (const field of fields) {
      field.focus();
      fireEvent.keyDown(field, { key: "Enter" });
      field.blur();
    }
    expect(store.getState().document, where).toBe(opened);
    count += fields.length;
    return fields.length;
  };
  for (const step of STUDY_TYPES[study.type].steps) {
    act(() => selection.goToStep(step));
    leaveEach(step);
  }
  for (const [kind, entries] of [["support", study.constraints], ["load", study.loads]] as const) {
    for (const entry of entries) {
      act(() => selection.openEntry(kind, entry.id));
      // Its number is in the form and at its arrow.
      expect(leaveEach(entry.id)).toBeGreaterThanOrEqual(quantityAtArrow(entry) ? 2 : 0);
    }
  }
  act(() => selection.goToStep("model"));
  expect(store.getState().document).toBe(opened);
  view.unmount();
  return count;
}

describe.each(["bracket", "plate", "cantilever", "column"] as const)("the forms of the sample %s", (sample) => {
  test.each(STUDY_ANALYSIS_TYPES)("change nothing in a %s study when they are only opened and left, in either unit system", async (type) => {
    const { project, displayModel, study } = await sampleProject(type, sample);
    for (const unitSystem of ["SI", "US"] as const) expect(openAndLeaveAll({ ...project, unitSystem }, displayModel, study)).toBeGreaterThan(0);
  });
});
