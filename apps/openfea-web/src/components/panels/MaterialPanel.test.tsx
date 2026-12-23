// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { Study } from "@openfea/schema";
import type { ModelBody } from "../../modelBodies";
import { createDocumentActions } from "../../state/documentActions";
import { useStore } from "../../state/store";
import { patchedStudy } from "../../state/studyEdit";
import { activeStudyOf, runtimeFor, sampleWorkspace } from "../../state/testSupport";
import { studyOf } from "../../state/workspaceState";
import { MaterialPanel } from "./MaterialPanel";
import type { RightPanelProps } from "./RightPanelProps";
import { OpenEditsContext } from "./useOpenEdit";

afterEach(cleanup);

const modelBodies: ModelBody[] = [1, 2, 3].map((number) => ({ id: `step-object-${number}`, label: `Body ${number}`, meshIndex: number - 1, faceIds: new Set([`step-face-${number}`]) }));

/** The Material step of a part with three bodies, which all start with the model's aluminum unless told otherwise. */
async function materialStep(materialAssignments?: Study["materialAssignments"]) {
  const runtime = runtimeFor(await sampleWorkspace());
  const { store, edits } = runtime;
  const documents = createDocumentActions(runtime);
  if (materialAssignments) documents.editStudy("Set the materials", (study) => ({ study: patchedStudy(study, { materialAssignments }), message: "" }));
  function Panel({ selectedBodyId }: { selectedBodyId?: string }) {
    const { project, displayModel } = useStore(store, (state) => state.document);
    const props = { project, displayModel, study: useStore(store, studyOf), modelBodies, selectedBodyId, onAssignMaterial: documents.assignMaterial } as unknown as RightPanelProps;
    return <OpenEditsContext value={edits}><MaterialPanel {...props} /></OpenEditsContext>;
  }
  const view = render(<Panel />);
  return {
    edits,
    documents,
    studyId: () => activeStudyOf(runtime).id,
    /** What a click on the part does: the viewer tells the panel which body has the picked face. */
    pickInViewer: (selectedBodyId: string) => view.rerender(<Panel selectedBodyId={selectedBodyId} />),
    infills: () => Object.fromEntries(activeStudyOf(runtime).materialAssignments.map(({ bodyId, parameters }) => [bodyId ?? "model", parameters?.infillDensity])),
    assigned: () => Object.fromEntries(activeStudyOf(runtime).materialAssignments.map(({ bodyId, materialId }) => [bodyId ?? "model", materialId]))
  };
}

const row = (label: string) => within(screen.getByRole("list", { name: "Body materials" })).getByRole("button", { name: new RegExp(`^Edit ${label} material`) });
const shown = () => screen.getByRole("button", { name: /^Change base material/ }).textContent;
const applyButton = () => screen.queryByRole("button", { name: /^Apply to/ });

function choose(material: string) {
  fireEvent.click(screen.getByRole("button", { name: /^Change base material/ }));
  const library = within(screen.getByRole("dialog", { name: "Material library" }));
  fireEvent.click(library.getByRole("button", { name: new RegExp(`^${material} \\d`) }));
  fireEvent.click(library.getByRole("button", { name: "Select material" }));
}

test("a material that is not applied yet stays with its body when another one is clicked", async () => {
  const { edits, assigned, pickInViewer } = await materialStep();
  choose("Steel");
  expect(applyButton()?.textContent).toBe("Apply to Body 1");

  for (const openBody2 of [() => fireEvent.click(row("Body 2")), () => pickInViewer("step-object-2")]) {
    openBody2();
    expect(shown()).toContain("Aluminum 6061");
    expect(applyButton()).toBeNull();
    // The list says what still waits, because the open body no longer shows it.
    expect(row("Body 1").textContent).toContain("Not applied: Steel");
    fireEvent.click(row("Body 1"));
    expect(shown()).toContain("Steel");
    expect(applyButton()?.textContent).toBe("Apply to Body 1");
  }

  fireEvent.click(row("Body 2"));
  act(() => void edits.commit());
  expect(assigned()).toEqual({ model: "mat-aluminum-6061", "step-object-1": "mat-steel" });
  expect(edits.any()).toBe(false);
  expect(shown()).toContain("Aluminum 6061");
});

test("bodies with a choice each are all stored by a run or Next", async () => {
  const { edits, assigned } = await materialStep();
  choose("Steel");
  fireEvent.click(row("Body 2"));
  choose("Copper");
  fireEvent.click(row("Body 3"));
  act(() => void edits.commit());
  expect(assigned()).toEqual({ model: "mat-aluminum-6061", "step-object-1": "mat-steel", "step-object-2": "mat-copper" });
});

test("a choice ends once its body gets a material another way", async () => {
  const { edits, documents, assigned } = await materialStep();
  choose("Steel");
  fireEvent.change(screen.getByLabelText("Material for Body 1"), { target: { value: "mat-brass" } });
  expect(shown()).toContain("Brass");
  expect(edits.any()).toBe(false);

  // Undo takes back the assignment, not the choice made before it.
  act(() => documents.undo());
  expect(shown()).toContain("Aluminum 6061");
  expect(edits.any()).toBe(false);

  choose("Steel");
  fireEvent.click(row("Body 2"));
  choose("Copper");
  fireEvent.click(applyButton()!);
  expect(assigned()).toEqual({ model: "mat-aluminum-6061", "step-object-2": "mat-copper" });
  fireEvent.click(screen.getByRole("button", { name: "Use Copper for all bodies" }));
  expect(assigned()).toEqual({ model: "mat-copper" });
  expect(edits.any()).toBe(false);
});

test("a choice stays in the study it was made in", async () => {
  const { edits, documents, assigned, studyId } = await materialStep();
  const made = studyId();
  choose("Steel");
  // Going on to another study stores it where it was made. A new study starts without it.
  act(() => documents.createStudy("modal_analysis"));
  expect(assigned()).toEqual({});
  expect(edits.any()).toBe(false);
  act(() => void edits.commit());
  expect(assigned()).toEqual({});
  act(() => documents.activateStudy(made));
  expect(assigned()).toEqual({ model: "mat-aluminum-6061", "step-object-1": "mat-steel" });
});

test("what is shown before a choice is not stored on leaving", async () => {
  const { edits, assigned } = await materialStep([]);
  expect(screen.getByRole("button", { name: "Apply material & process" })).toBeTruthy();
  expect(edits.any()).toBe(false);
  act(() => void edits.commit());
  expect(assigned()).toEqual({});
  fireEvent.click(screen.getByRole("radio", { name: /^CNC/ }));
  act(() => void edits.commit());
  expect(assigned()).toEqual({ model: "mat-aluminum-6061" });
});

test("a number whose unit was refused is stored by no button and keeps its body open", async () => {
  const printed = (id: string, bodyId?: string) => ({
    id, bodyId, materialId: "mat-pla", selectionRef: "selection-body", status: "complete" as const,
    parameters: { manufacturingProcessId: "fdm", infillDensity: 80, wallCount: 3, layerOrientation: "z" }
  });
  const { assigned, infills, pickInViewer } = await materialStep([printed("model"), printed("two", "step-object-2")]);
  const infill = () => screen.getByRole<HTMLInputElement>("spinbutton", { name: /^Infill density/ });
  // Typed one key after the other: the digits alone are a good number.
  for (const text of ["2", "20", "20 m", "20 mm"]) fireEvent.change(infill(), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Apply to Body 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Use PLA Plastic for all bodies" }));
  expect(infills()).toEqual({ model: 80, "step-object-2": 80 });
  for (const openBody2 of [() => fireEvent.click(row("Body 2")), () => pickInViewer("step-object-2")]) {
    openBody2();
    expect(row("Body 1").getAttribute("aria-pressed")).toBe("true");
    expect(infill().value).toBe("20 mm");
  }

  fireEvent.change(infill(), { target: { value: "20 %" } });
  fireEvent.click(row("Body 2"));
  expect(infill().value).toBe("80");
  fireEvent.click(row("Body 1"));
  expect(infill().value).toBe("20");
  fireEvent.click(screen.getByRole("button", { name: "Apply to Body 1" }));
  expect(infills()).toEqual({ model: 80, "step-object-1": 20, "step-object-2": 80 });
  fireEvent.click(screen.getByRole("button", { name: "Use PLA Plastic for all bodies" }));
  expect(infills()).toEqual({ model: 20 });
  expect(assigned()).toEqual({ model: "mat-pla" });
});
