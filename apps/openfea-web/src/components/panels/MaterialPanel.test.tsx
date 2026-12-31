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
    status: () => store.getState().messages.status,
    steps: () => store.getState().document.undo.length,
    /** What a click on the part does: the viewer tells the panel which body has the picked face. */
    pickInViewer: (selectedBodyId: string) => view.rerender(<Panel selectedBodyId={selectedBodyId} />),
    infills: () => Object.fromEntries(activeStudyOf(runtime).materialAssignments.map(({ bodyId, parameters }) => [bodyId ?? "model", parameters?.infillDensity])),
    assigned: () => Object.fromEntries(activeStudyOf(runtime).materialAssignments.map(({ bodyId, materialId }) => [bodyId ?? "model", materialId]))
  };
}

const row = (label: string) => within(screen.getByRole("list", { name: "Body materials" })).getByRole("button", { name: new RegExp(`^Edit ${label} material`) });
const shown = () => screen.getByRole("button", { name: /^Change base material/ }).textContent;

function choose(material: string) {
  fireEvent.click(screen.getByRole("button", { name: /^(Change base material|Choose a material)/ }));
  const library = within(screen.getByRole("dialog", { name: "Material library" }));
  fireEvent.click(library.getByRole("button", { name: new RegExp(`^${material} \\d`) }));
  fireEvent.click(library.getByRole("button", { name: "Select material" }));
}

test("a material is stored for the body it was chosen for, in one step", async () => {
  const { edits, assigned, pickInViewer, steps } = await materialStep();
  const before = steps();
  choose("Steel");
  expect(assigned()).toEqual({ model: "mat-aluminum-6061", "step-object-1": "mat-steel" });
  expect(steps()).toBe(before + 1);
  expect(edits.any()).toBe(false);

  for (const openBody2 of [() => fireEvent.click(row("Body 2")), () => pickInViewer("step-object-2")]) {
    openBody2();
    expect(shown()).toContain("Aluminum 6061");
    expect(row("Body 1").textContent).toContain("Steel");
    fireEvent.click(row("Body 1"));
    expect(shown()).toContain("Steel");
  }
  fireEvent.click(row("Body 2"));
  choose("Copper");
  expect(assigned()).toEqual({ model: "mat-aluminum-6061", "step-object-1": "mat-steel", "step-object-2": "mat-copper" });
  fireEvent.click(screen.getByRole("button", { name: "Use Copper for all bodies" }));
  expect(assigned()).toEqual({ model: "mat-copper" });
});

test("undo takes back the last choice, whichever way it was made", async () => {
  const { documents, assigned } = await materialStep();
  choose("Steel");
  fireEvent.change(screen.getByLabelText("Material for Body 1"), { target: { value: "mat-brass" } });
  expect(shown()).toContain("Brass");
  act(() => documents.undo());
  expect(shown()).toContain("Steel");
  act(() => documents.undo());
  expect(shown()).toContain("Aluminum 6061");
  expect(assigned()).toEqual({ model: "mat-aluminum-6061" });
});

test("a choice stays in the study it was made in", async () => {
  const { documents, assigned, studyId } = await materialStep();
  const made = studyId();
  choose("Steel");
  act(() => documents.createStudy("modal_analysis"));
  expect(assigned()).toEqual({});
  act(() => documents.activateStudy(made));
  expect(assigned()).toEqual({ model: "mat-aluminum-6061", "step-object-1": "mat-steel" });
});

test("nothing is assigned or suggested until a material is chosen", async () => {
  const { edits, assigned } = await materialStep([]);
  expect(screen.getByRole("button", { name: "Choose a material" }).textContent).toContain("No material yet");
  expect(screen.queryByRole("radiogroup")).toBeNull();
  act(() => void edits.commit());
  expect(assigned()).toEqual({});
  choose("Aluminum 6061");
  // The first one is for the whole model.
  expect(assigned()).toEqual({ model: "mat-aluminum-6061" });
  expect(screen.getByRole("radio", { name: /^CNC/ })).toBeTruthy();
});

test("a usual material takes one press, for the body that is open", async () => {
  const { assigned, steps } = await materialStep();
  const usual = (name: string) => within(screen.getByRole("group", { name: "Usual materials" })).getByRole("button", { name });
  const before = steps();
  expect(usual("Aluminum 6061").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(usual("Aluminum 6061"));
  expect(steps()).toBe(before);
  fireEvent.click(row("Body 2"));
  fireEvent.click(usual("Steel"));
  expect(assigned()).toEqual({ model: "mat-aluminum-6061", "step-object-2": "mat-steel" });
  expect(steps()).toBe(before + 1);
  expect([usual("Steel"), usual("Aluminum 6061")].map((item) => item.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
  expect(shown()).toContain("Steel");
});

test("choosing the process or the material it already has stores nothing", async () => {
  // As the samples store it: without the process, which then is the usual one.
  const { steps } = await materialStep([{ id: "one", bodyId: "step-object-1", materialId: "mat-aluminum-6061", selectionRef: "selection-body", status: "complete" } as Study["materialAssignments"][number]]);
  const before = steps();
  fireEvent.click(screen.getByRole("radio", { checked: true }));
  choose("Aluminum 6061");
  expect(steps()).toBe(before);
});

const printed = (id: string, bodyId?: string) => ({
  id, bodyId, materialId: "mat-pla", selectionRef: "selection-body", status: "complete" as const,
  parameters: { manufacturingProcessId: "fdm", infillDensity: 80, wallCount: 3, layerOrientation: "z" }
});
const infill = () => screen.getByRole<HTMLInputElement>("spinbutton", { name: /^Infill density/ });

test("a number is stored for its body when another one is opened", async () => {
  const { infills, pickInViewer } = await materialStep([printed("model"), printed("two", "step-object-2")]);
  fireEvent.change(infill(), { target: { value: "20 %" } });
  fireEvent.click(row("Body 2"));
  expect(infill().value).toBe("80");
  expect(infills()).toEqual({ model: 80, "step-object-1": 20, "step-object-2": 80 });
  fireEvent.change(infill(), { target: { value: "35" } });
  pickInViewer("step-object-1");
  expect(infill().value).toBe("20");
  expect(infills()).toEqual({ model: 80, "step-object-1": 20, "step-object-2": 35 });
  fireEvent.click(screen.getByRole("button", { name: "Use PLA Plastic for all bodies" }));
  expect(infills()).toEqual({ model: 20 });
});

test("a number whose unit was refused is stored by nothing, and whoever goes on is told", async () => {
  const { infills, pickInViewer, status } = await materialStep([printed("model"), printed("two", "step-object-2")]);
  for (const openBody2 of [() => fireEvent.click(row("Body 2")), () => pickInViewer("step-object-2")]) {
    // Typed one key after the other: the digits alone are a good number.
    for (const text of ["2", "20", "20 m", "20 mm"]) fireEvent.change(infill(), { target: { value: text } });
    openBody2();
    expect(row("Body 2").getAttribute("aria-pressed")).toBe("true");
    expect(status()).toContain("What you typed was not taken. Infill density: mm measures length");
    fireEvent.click(row("Body 1"));
    expect(infill().value).toBe("80");
  }
  expect(infills()).toEqual({ model: 80, "step-object-2": 80 });
});
