// @vitest-environment happy-dom

import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { StudySchema, type Constraint, type DisplayFace, type DisplayModel, type Load, type Project, type Study } from "@openfea/schema";
import type { LoadDirectionChoice, LoadType } from "../../loadPreview";
import { createOpenEdits } from "../../state/openEdits";
import { sampleProject } from "../../state/testSupport";
import { createWorkspaceStore } from "../../state/workspaceState";
import type { RightPanelProps } from "./RightPanelProps";
import { LoadsPanel, SupportsPanel } from "./SupportsLoadsPanels";
import { OpenEditsContext } from "./useOpenEdit";

afterEach(cleanup);

const face = (id: string, label: string, normal: DisplayFace["normal"], patch: Partial<DisplayFace> = {}): DisplayFace => ({ id, label, color: "#fff", center: [0, 0, 0], normal, stressValue: 0, area: 1000, surfaceType: "planar", ...patch });
const top = face("top", "Top face", [0, 0, 1]);
const side = face("side", "Side face", [1, 0, 0]);
const bore = face("bore", "Bore", [1e-17, 0, 0], { surfaceType: "cylindrical" });
const displayModel: DisplayModel = { id: "display-uploaded", name: "part.step", bodyCount: 1, faces: [top, side, bore] };
const project = { id: "p", name: "P", unitSystem: "SI", studies: [] } as unknown as Project;

const beam = await sampleProject("static_stress", "cantilever");

const load = (id: string, type: LoadType, parameters: Record<string, unknown>, selectionRef = "s-top"): Load => ({ id, type, selectionRef, parameters: { label: id, ...parameters }, status: "complete" });
const support = (id: string, type: Constraint["type"], parameters: Record<string, unknown> = {}, selectionRef = "s-top"): Constraint => ({ id, type, selectionRef, parameters: { label: id, ...parameters }, status: "complete" });
const intoTop = { value: 100, units: "kPa", direction: [0, 0, -1], directionMode: "Opposite normal" };

function studyWith(patch: { loads?: Load[]; constraints?: Constraint[]; type?: Study["type"] }): Study {
  return StudySchema.parse({
    id: "study", projectId: "p", name: "Static", type: "static_stress",
    geometryScope: [{ bodyId: "body", entityType: "body", entityId: "body", label: "Body" }],
    materialAssignments: [], contacts: [], constraints: [], loads: [], solverSettings: {}, validation: [], runs: [],
    meshSettings: { preset: "medium", status: "not_started" },
    namedSelections: displayModel.faces.map(({ id, label }) => ({ id: `s-${id}`, name: label, entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: id, label }], fingerprint: id })),
    ...patch
  });
}

function props(overrides: Partial<RightPanelProps>): RightPanelProps {
  return {
    project, displayModel, selectedFace: null, study: studyWith({}),
    draftLoadType: "force", draftLoadValue: 500, draftLoadDirection: "-Z", selectedLoadPoint: null, selectedPayloadObject: null,
    onDraftLoadTypeChange: vi.fn(), onDraftLoadValueChange: vi.fn(), onDraftLoadDirectionChange: vi.fn(),
    onAddLoad: vi.fn(), onUpdateLoad: vi.fn(), onPreviewLoadEdit: vi.fn(), onRemoveLoad: vi.fn(),
    onAddSupport: vi.fn(), onUpdateSupport: vi.fn(), onRemoveSupport: vi.fn(),
    ...overrides
  } as RightPanelProps;
}

/** The Loads panel with its draft held as the workspace holds it. */
function Loads(overrides: Partial<RightPanelProps>) {
  const [type, setType] = useState<LoadType>(overrides.draftLoadType ?? "pressure");
  const [value, setValue] = useState(overrides.draftLoadValue ?? 100);
  const [direction, setDirection] = useState<LoadDirectionChoice>(overrides.draftLoadDirection ?? "-Z");
  return <LoadsPanel {...props({ ...overrides, draftLoadType: type, draftLoadValue: value, draftLoadDirection: direction, onDraftLoadTypeChange: setType, onDraftLoadValueChange: setValue, onDraftLoadDirectionChange: setDirection })} />;
}

const radio = (name: string) => screen.getByRole<HTMLButtonElement>("radio", { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const checked = (name: string) => radio(name).getAttribute("aria-checked");

describe("adding a pressure", () => {
  test("offers the two sides of the face, into it by default, and no axis", () => {
    const onAddLoad = vi.fn();
    render(<Loads selectedFace={top} onAddLoad={onAddLoad} />);
    expect(screen.getAllByRole("radio").map((option) => option.textContent)).toEqual(["Into the face", "Out of the face (suction)"]);
    expect(checked("Into the face")).toBe("true");
    expect(screen.queryByLabelText("Axis direction")).toBeNull();
    fireEvent.click(button("Add load"));
    expect(onAddLoad).toHaveBeenLastCalledWith("pressure", 100, "s-top", "Opposite normal", {});
    fireEvent.click(radio("Out of the face (suction)"));
    fireEvent.click(button("Add load"));
    expect(onAddLoad).toHaveBeenLastCalledWith("pressure", 100, "s-top", "Normal", {});
  });

  test("the arrow keys move between the sides", () => {
    render(<Loads selectedFace={top} />);
    radio("Into the face").focus();
    fireEvent.keyDown(radio("Into the face"), { key: "ArrowRight" });
    expect(checked("Out of the face (suction)")).toBe("true");
  });

  test("another load type keeps the axis directions", () => {
    render(<Loads selectedFace={top} draftLoadType="force" />);
    expect(checked("Along axis")).toBe("true");
    expect((screen.getByLabelText("Axis direction") as unknown as { value: string }).value).toBe("-Z");
  });

  test("shows the total force it makes, and keeps the line before a face is picked", () => {
    const { rerender } = render(<Loads />);
    expect(screen.getByText("The total force shows here once a face is picked.")).toBeTruthy();
    rerender(<Loads selectedFace={top} />);
    expect(screen.getByText("Total force 100 N over 1,000 mm².")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: /Magnitude|Pressure/ }), { target: { value: "2 bar" } });
    expect(screen.getByText("Total force 200 N over 1,000 mm².")).toBeTruthy();
  });

  test("refuses the same side twice, and allows the other side", () => {
    // The older load on this face stored -Z, which is the same side.
    const study = studyWith({ loads: [load("L1", "pressure", { ...intoTop, directionMode: "-Z" })] });
    render(<Loads selectedFace={top} study={study} />);
    expect(screen.getByRole("alert").textContent).toMatch(/A pressure of 100 kPa is already applied/);
    expect(button("Add load").disabled).toBe(true);
    fireEvent.click(radio("Out of the face (suction)"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Add load").disabled).toBe(false);
  });

  test("follows a bore, where a force needs an axis", () => {
    const { unmount } = render(<Loads selectedFace={bore} />);
    expect(button("Add load").disabled).toBe(false);
    unmount();
    render(<Loads selectedFace={bore} draftLoadType="force" draftLoadDirection="Opposite normal" />);
    expect(screen.getByRole("alert").textContent).toMatch(/no single direction\. Choose Along axis\./);
    expect(button("Add load").disabled).toBe(true);
    fireEvent.click(radio("Along axis"));
    expect(button("Add load").disabled).toBe(false);
  });

  test("an unreadable value is refused beside its field, once", () => {
    render(<Loads selectedFace={top} />);
    fireEvent.change(screen.getByRole("textbox", { name: /Magnitude|Pressure/ }), { target: { value: "5 kN" } });
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual(["kN measures force, which does not fit here. Use kPa or psi."]);
    expect(button("Add load").disabled).toBe(true);
  });
});

describe("the form a face card asks for", () => {
  test("has the cursor in its size, with the number selected, and reports that once", () => {
    const onAskedFormOpened = vi.fn();
    render(<Loads selectedFace={top} askedForm="pressure" onAskedFormOpened={onAskedFormOpened} />);
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: /Pressure/ });
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
    expect(onAskedFormOpened).toHaveBeenCalledOnce();
  });

  test("is of the support type asked for, and has the cursor on its button where the type has no size", () => {
    const { rerender } = render(<SupportsPanel {...props({ selectedFace: top, askedForm: "elastic_support" })} />);
    expect((screen.getByRole("combobox", { name: /Support type/ }) as unknown as { value: string }).value).toBe("elastic_support");
    expect((document.activeElement as HTMLElement).tagName).toBe("INPUT");
    rerender(<SupportsPanel {...props({ selectedFace: top, askedForm: "symmetry" })} />);
    expect(document.activeElement).toBe(button("Add symmetry support"));
    // The type stays when the request is done with.
    rerender(<SupportsPanel {...props({ selectedFace: top, askedForm: null })} />);
    expect((screen.getByRole("combobox", { name: /Support type/ }) as unknown as { value: string }).value).toBe("symmetry");
  });
});

describe("a direction in X, Y and Z", () => {
  const component = (axis: string) => screen.getByRole<HTMLInputElement>("textbox", { name: axis });
  const type = (axis: string, text: string) => fireEvent.change(component(axis), { target: { value: text } });
  const slanted = load("L1", "force", { value: 500, units: "N", direction: [Math.SQRT1_2, 0, -Math.SQRT1_2] });

  test("starts from the chosen axis and goes to the new load as typed", () => {
    const onAddLoad = vi.fn();
    render(<Loads selectedFace={top} draftLoadType="force" draftLoadValue={500} onAddLoad={onAddLoad} />);
    expect(screen.queryByRole("group", { name: "Direction components" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Axis direction"), { target: { value: "typed" } });
    expect(["X", "Y", "Z"].map((axis) => component(axis).value)).toEqual(["0", "0", "-1"]);
    expect(checked("Along axis")).toBe("true");
    type("X", "1");
    fireEvent.click(button("Add load"));
    expect(onAddLoad).toHaveBeenLastCalledWith("force", 500, "s-top", [1, 0, -1], {});
  });

  test("is refused while it is no direction", () => {
    render(<Loads selectedFace={top} draftLoadType="force" draftLoadDirection={[0, 0, -1]} />);
    type("Z", "0");
    expect(screen.getByText("X, Y and Z cannot all be zero.")).toBeTruthy();
    expect(["X", "Y", "Z"].map((axis) => component(axis).getAttribute("aria-invalid"))).toEqual(["true", "true", "true"]);
    expect(button("Add load").disabled).toBe(true);
    type("Z", "");
    expect(screen.getByText("Enter X, Y and Z for the direction.")).toBeTruthy();
    expect(component("Z").getAttribute("aria-invalid")).toBe("true");
    expect(component("X").getAttribute("aria-invalid")).toBeNull();
    type("Z", "2");
    expect(button("Add load").disabled).toBe(false);
  });

  test("keeps what was typed while the user looks at another choice", () => {
    render(<Loads selectedFace={top} draftLoadType="force" draftLoadDirection={[0.3, 0.4, -0.5]} />);
    fireEvent.click(radio("Into face"));
    fireEvent.click(radio("Along axis"));
    fireEvent.change(screen.getByLabelText("Axis direction"), { target: { value: "typed" } });
    expect(["X", "Y", "Z"].map((axis) => component(axis).value)).toEqual(["0.3", "0.4", "-0.5"]);
  });

  test("stays as it is when it matches the face and the load moves to another one", () => {
    const down = load("L1", "force", { value: 500, units: "N", direction: [0, 0, -1] });
    const onUpdateLoad = vi.fn();
    const panel = (parameters: Record<string, unknown>, selectedFace: DisplayFace | null) => <Loads study={studyWith({ loads: [{ ...down, parameters: { ...down.parameters, ...parameters } }] })} selectedFace={selectedFace} openEntryId="L1" onUpdateLoad={onUpdateLoad} />;
    const { rerender, unmount } = render(panel({ directionMode: "XYZ" }, null));
    expect(screen.getByText("Top face · along (0, 0, -1)")).toBeTruthy();
    const form = within(screen.getByRole("group", { name: "L1 load editor" }));
    expect(["X", "Y", "Z"].map((axis) => form.getByRole<HTMLInputElement>("textbox", { name: axis }).value)).toEqual(["0", "0", "-1"]);
    rerender(panel({ directionMode: "XYZ" }, side));
    fireEvent.click(button("Move it to Side face"));
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    expect(onUpdateLoad.mock.lastCall?.[0].parameters).toMatchObject({ direction: [0, 0, -1], directionMode: "XYZ" });
    expect(onUpdateLoad.mock.lastCall?.[1]).toBe(side);
    unmount();
    // Without a stored choice, as in the samples, the load still follows its face.
    const older = render(panel({}, null));
    older.rerender(panel({}, side));
    fireEvent.click(button("Move it to Side face"));
    fireEvent.click(button("Save"));
    expect(onUpdateLoad.mock.lastCall?.[0].parameters).toMatchObject({ direction: [-1, 0, 0], directionMode: "Opposite normal" });
  });

  test("a stored load shows its components, not a side of the face, and keeps them when only the value changes", () => {
    const onUpdateLoad = vi.fn();
    render(<Loads study={studyWith({ loads: [slanted] })} onUpdateLoad={onUpdateLoad} />);
    expect(screen.getByText("Top face · along (0.71, 0, -0.71)")).toBeTruthy();
    fireEvent.click(button("Edit L1 force load"));
    const form = within(screen.getByRole("group", { name: "L1 load editor" }));
    expect(["X", "Y", "Z"].map((axis) => form.getByRole<HTMLInputElement>("textbox", { name: axis }).value)).toEqual(["1", "0", "-1"]);
    fireEvent.change(form.getByRole("textbox", { name: "Force" }), { target: { value: "700" } });
    fireEvent.click(button("Save"));
    expect(onUpdateLoad.mock.lastCall?.[0].parameters).toEqual({ ...slanted.parameters, value: 700 });
  });

  test("a stored load is as it was once its components read as they did", () => {
    // The fields round to 4 digits, which is a little beside 3, 0, -7.
    const onPreviewLoadEdit = vi.fn();
    const stored = load("L1", "force", { value: 500, units: "N", direction: [3 / Math.hypot(3, 7), 0, -7 / Math.hypot(3, 7)], directionMode: "XYZ" });
    render(<Loads study={studyWith({ loads: [stored] })} openEntryId="L1" onPreviewLoadEdit={onPreviewLoadEdit} />);
    const form = within(screen.getByRole("group", { name: "L1 load editor" }));
    const x = () => form.getByRole<HTMLInputElement>("textbox", { name: "X" });
    const axis = screen.getByLabelText("Axis direction", { selector: ".edit-form select" });
    const previewed = () => onPreviewLoadEdit.mock.lastCall![0].parameters.direction;
    expect(x().value).toBe("0.4286");
    fireEvent.change(axis, { target: { value: "+X" } });
    expect(previewed()).toEqual([1, 0, 0]);
    fireEvent.change(axis, { target: { value: "typed" } });
    expect(x().value).toBe("0.4286");
    expect(previewed()).toEqual(stored.parameters.direction);
    fireEvent.change(x(), { target: { value: "9" } });
    expect(previewed()).not.toEqual(stored.parameters.direction);
    fireEvent.change(x(), { target: { value: "0.4286" } });
    expect(previewed()).toEqual(stored.parameters.direction);
  });

  test("an edited component is stored at length 1, as a direction that was typed", () => {
    const onUpdateLoad = vi.fn();
    render(<Loads study={studyWith({ loads: [load("L1", "force", { value: 500, units: "N", direction: [0, 0, -1], directionMode: "-Z" })] })} onUpdateLoad={onUpdateLoad} />);
    fireEvent.click(button("Edit L1 force load"));
    fireEvent.change(screen.getByLabelText("Axis direction", { selector: ".edit-form select" }), { target: { value: "typed" } });
    const form = within(screen.getByRole("group", { name: "L1 load editor" }));
    fireEvent.change(form.getByRole("textbox", { name: "Y" }), { target: { value: "1" } });
    expect(form.getByRole<HTMLInputElement>("textbox", { name: "Y" }).value).toBe("1");
    fireEvent.click(button("Save"));
    const { direction, directionMode } = onUpdateLoad.mock.lastCall![0].parameters;
    expect(direction[0]).toBe(0);
    expect(direction[1]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(direction[2]).toBeCloseTo(-Math.SQRT1_2, 12);
    expect(directionMode).toBe("XYZ");
  });

  test("an edited load is not saved while a component is no number", () => {
    const onUpdateLoad = vi.fn();
    render(<Loads study={studyWith({ loads: [slanted] })} onUpdateLoad={onUpdateLoad} />);
    fireEvent.click(button("Edit L1 force load"));
    const form = within(screen.getByRole("group", { name: "L1 load editor" }));
    const x = form.getByRole<HTMLInputElement>("textbox", { name: "X" });
    for (const text of ["", "2 mm"]) {
      fireEvent.change(x, { target: { value: text } });
      expect(form.getByText("Enter X, Y and Z for the direction.")).toBeTruthy();
      expect(button("Save").disabled).toBe(true);
    }
    fireEvent.change(screen.getByLabelText("Load type", { selector: ".edit-form select" }), { target: { value: "pressure" } });
    expect(form.queryByText("Enter X, Y and Z for the direction.")).toBeNull();
    fireEvent.change(screen.getByLabelText("Load type", { selector: ".edit-form select" }), { target: { value: "force" } });
    fireEvent.change(form.getByRole("textbox", { name: "X" }), { target: { value: "2" } });
    fireEvent.click(button("Save"));
    expect(onUpdateLoad).toHaveBeenCalledTimes(1);
  });
});

describe("a bearing load", () => {
  // A bore of radius 5 mm along Z, split into two halves, beside a flat face.
  const half = (id: string, side: 1 | -1) => face(id, `Hole ${id}`, [-side * 2 / Math.PI, 0, 0], {
    surfaceType: "curved", center: [side * 2 / Math.PI, 0, 0], surfaceAxis: [0, 0, 1], surfaceRadius: 1, surfaceLength: 4, interiorSurface: true, area: 100 * Math.PI
  });
  const [right, left] = [half("right", 1), half("left", -1)];
  const holed: DisplayModel = { ...displayModel, faces: [top, right, left] };
  const holedStudy = (loads: Load[] = [], faces = holed.faces) => ({
    ...studyWith({ loads }),
    namedSelections: faces.map(({ id, label }) => ({ id: `s-${id}`, name: label, entityType: "face" as const, geometryRefs: [{ bodyId: "body", entityType: "face" as const, entityId: id, label }], fingerprint: id }))
  });
  const Bearing = (overrides: Partial<RightPanelProps>) => <Loads displayModel={holed} study={holedStudy()} draftLoadType="bearing_load" draftLoadValue={1000} {...overrides} />;
  const axis = () => screen.getByLabelText("Axis direction");
  const axisOptions = () => within(axis()).getAllByRole<HTMLOptionElement>("option");

  test("needs a hole or a pin", () => {
    render(<Bearing selectedFace={top} />);
    expect(screen.getByRole("alert").textContent).toBe("A bearing load needs a round hole or a round pin. Pick the inside of a hole or the outside of a pin.");
    expect(button("Add load").disabled).toBe(true);
  });

  test("on a face that is no hole does not call its typed direction wrong, in both forms", () => {
    const wrong = () => screen.queryAllByRole("textbox", { name: /^[XYZ]$/ }).filter((component) => component.getAttribute("aria-invalid"));
    const { unmount } = render(<Bearing selectedFace={top} draftLoadDirection={[1, 0, 0]} />);
    expect(screen.getByRole("alert").textContent).toMatch(/needs a round hole or a round pin/);
    expect(wrong()).toEqual([]);
    fireEvent.change(screen.getByRole("textbox", { name: "X" }), { target: { value: "" } });
    expect(wrong()).toHaveLength(1);
    unmount();
    const typed = load("L1", "bearing_load", { value: 1000, units: "N", direction: [1, 0, 0], directionMode: "XYZ" }, "s-right");
    const panel = (selectedFace: DisplayFace | null) => <Bearing study={holedStudy([typed])} selectedFace={selectedFace} openEntryId="L1" />;
    const { rerender } = render(panel(null));
    rerender(panel(top));
    fireEvent.click(button("Move it to Top face"));
    expect(within(screen.getByRole("group", { name: "L1 load editor" })).getByRole("alert").textContent).toMatch(/needs a round hole or a round pin/);
    expect(wrong()).toEqual([]);
  });

  test("starts across the hole, whatever direction was left over, and offers no axis along it", () => {
    const onAddLoad = vi.fn();
    render(<Bearing selectedFace={right} onAddLoad={onAddLoad} />);
    expect(screen.queryByRole("radio", { name: "Into face" })).toBeNull();
    expect(axisOptions().find((option) => option.selected)?.value).toBe("-Y");
    expect(axisOptions().filter((option) => option.disabled).map((option) => option.value)).toEqual(["+Z", "-Z"]);
    fireEvent.change(axis(), { target: { value: "+X" } });
    fireEvent.click(button("Add load"));
    expect(onAddLoad).toHaveBeenLastCalledWith("bearing_load", 1000, "s-right", "+X", {});
  });

  test("adds the other half of a split hole with one click, and shows the highest pressure", () => {
    const onAddLoad = vi.fn();
    render(<Bearing selectedFace={right} draftLoadDirection="-Y" onAddLoad={onAddLoad} />);
    fireEvent.click(button("Add it"));
    expect(screen.queryByRole("button", { name: "Add it" })).toBeNull();
    // 2F/πrL with r·L = 100 mm².
    expect(screen.getByText("Pressure up to 6,366.2 kPa in line with the load, fading to zero at its sides.")).toBeTruthy();
    fireEvent.click(button("Add load (2 faces)"));
    expect(onAddLoad).toHaveBeenLastCalledWith("bearing_load", 1000, "s-right", "-Y", { selectionRefs: ["s-left"] });
  });

  test("on a hole that is a named selection is not added twice", () => {
    const study = holedStudy([acrossSplit]);
    const named = { ...study.namedSelections[1]!, id: "bore-a", name: "Bore A", geometryRefs: study.namedSelections.slice(1).flatMap(({ geometryRefs }) => geometryRefs) };
    render(<Bearing study={{ ...study, namedSelections: [...study.namedSelections, named], loads: [{ ...acrossSplit, selectionRef: "bore-a" }] }} selectedFace={right} additionalSelectionRefs={["s-left"]} onToggleAdditionalSelectionRef={vi.fn()} draftLoadDirection="+X" namedSelectionManager={{ selectedFaceNames: [], boundSelectionId: "bore-a", onCreate: vi.fn(), onRename: vi.fn(), onDelete: vi.fn(), onUse: vi.fn() }} />);
    expect(screen.getByRole("alert").textContent).toMatch(/is already applied/);
    expect(button("Add load (2 faces)").disabled).toBe(true);
  });

  test("refuses a direction away from the face", () => {
    render(<Bearing selectedFace={right} draftLoadDirection="-X" />);
    expect(screen.getByRole("alert").textContent).toMatch(/points away from this side of the hole or pin/);
    fireEvent.change(axis(), { target: { value: "+X" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("turns a slanted direction square to the hole on request", () => {
    render(<Bearing selectedFace={right} draftLoadDirection={[3, 1, 1]} />);
    expect(screen.getByRole("alert").textContent).toMatch(/has to point across its axis/);
    fireEvent.click(button("Use the nearest direction across the axis"));
    expect(["X", "Y", "Z"].map((name) => screen.getByRole<HTMLInputElement>("textbox", { name }).value)).toEqual(["1", "0.3333", "0"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: /nearest direction/ })).toBeNull();
  });

  test("a stored one names its problem, and an edited type gets a direction it can use", () => {
    const along = load("L1", "bearing_load", { value: 1000, units: "N", direction: [0, 0, -1], directionMode: "-Z" }, "s-right");
    const { unmount } = render(<Bearing study={holedStudy([along])} />);
    expect(screen.getByText(/has to point across its axis/)).toBeTruthy();
    expect(button("Edit L1 bearing load")).toBeTruthy();
    unmount();
    const onUpdateLoad = vi.fn();
    render(<Bearing study={holedStudy([{ ...along, type: "force" }])} onUpdateLoad={onUpdateLoad} />);
    fireEvent.click(button("Edit L1 force load"));
    const form = within(screen.getByRole("group", { name: "L1 load editor" }));
    fireEvent.change(form.getByRole("combobox", { name: /Load type/ }), { target: { value: "bearing_load" } });
    // This direction runs along the split, so it needs both halves.
    expect(form.getByRole("alert").textContent).toMatch(/Add the other faces of the hole or pin/);
    fireEvent.click(button("Add it"));
    fireEvent.click(button("Save"));
    expect(onUpdateLoad.mock.lastCall?.[0]).toMatchObject({ type: "bearing_load", selectionRefs: ["s-left"], parameters: { value: 1000, direction: [0, -1, 0], directionMode: "-Y" } });
  });

  const acrossSplit = load("L1", "bearing_load", { value: 1000, units: "N", direction: [1, 0, 0], directionMode: "+X", applicationPoint: right.center }, "s-right");

  test("a stored one on half of a hole says so, and its editor adds the other half", () => {
    const onUpdateLoad = vi.fn();
    const onPreviewLoadEdit = vi.fn();
    render(<Bearing study={holedStudy([acrossSplit])} onUpdateLoad={onUpdateLoad} onPreviewLoadEdit={onPreviewLoadEdit} />);
    expect(screen.getByText("Another face belongs to the same hole or pin. Edit the load to add it.")).toBeTruthy();
    fireEvent.click(button("Edit L1 bearing load"));
    const form = within(screen.getByRole("group", { name: "L1 load editor" }));
    // Nothing changes until it is asked for.
    expect(onPreviewLoadEdit.mock.lastCall?.[0]).toEqual(acrossSplit);
    fireEvent.click(form.getByRole("button", { name: "Add it" }));
    expect(form.getByText("Saving adds the other face of this hole or pin.")).toBeTruthy();
    expect(onPreviewLoadEdit.mock.lastCall?.[0]).toEqual({ ...acrossSplit, selectionRefs: ["s-left"] });
    fireEvent.click(form.getByRole("button", { name: "Leave it out" }));
    expect(onPreviewLoadEdit.mock.lastCall?.[0]).toEqual(acrossSplit);
    fireEvent.click(form.getByRole("button", { name: "Add it" }));
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    expect(onUpdateLoad).toHaveBeenLastCalledWith({ ...acrossSplit, selectionRefs: ["s-left"] }, undefined);
    cleanup();
    render(<Bearing study={holedStudy([{ ...acrossSplit, selectionRefs: ["s-left"] }])} />);
    expect(screen.queryByText(/belongs to the same hole or pin/)).toBeNull();
  });

  test("along the split of a hole asks for the other half before the run", () => {
    render(<Bearing selectedFace={right} draftLoadDirection="-Y" />);
    expect(screen.getByRole("alert").textContent).toMatch(/presses on one side of its direction only.*Add the other faces of the hole or pin/);
    expect(button("Add load").disabled).toBe(true);
    // The value is not what is missing.
    expect(screen.queryByText(/Pressure up to|Enter a value/)).toBeNull();
    fireEvent.click(button("Add it"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Add load (2 faces)").disabled).toBe(false);
    cleanup();
    render(<Bearing study={holedStudy([{ ...acrossSplit, parameters: { ...acrossSplit.parameters, direction: [0, 1, 0] } }])} />);
    expect(screen.getByText(/presses on one side of its direction only/)).toBeTruthy();
    expect(screen.queryByText(/Pressure up to/)).toBeNull();
  });

  test("on both halves of a hole moves to another hole as a whole", () => {
    const next = [half("next right", 1), half("next left", -1)].map((item): DisplayFace => ({ ...item, center: [item.center[0] + 10, 0, 0] }));
    const part = { ...holed, faces: [...holed.faces, ...next] };
    const both = { ...acrossSplit, selectionRefs: ["s-left"] };
    const onUpdateLoad = vi.fn();
    const onPreviewLoadEdit = vi.fn();
    const panel = (selectedFace: DisplayFace | null) => <Bearing displayModel={part} study={holedStudy([both], part.faces)} selectedFace={selectedFace} openEntryId="L1" onUpdateLoad={onUpdateLoad} onPreviewLoadEdit={onPreviewLoadEdit} />;
    const { rerender } = render(panel(null));
    const form = within(screen.getByRole("group", { name: "L1 load editor" }));
    expect(form.queryByRole("button", { name: "Add it" })).toBeNull();
    rerender(panel(next[0]!));
    fireEvent.click(button("Move it to Hole next right"));
    expect(form.getByText("Selected Hole next right (moves here when saved)")).toBeTruthy();
    expect(form.queryByRole("alert")).toBeNull();
    expect(onPreviewLoadEdit.mock.lastCall?.[0]).toMatchObject({ selectionRef: "s-next right", parameters: { applicationPoint: next[0]!.center } });
    expect(onPreviewLoadEdit.mock.lastCall?.[0]).not.toHaveProperty("selectionRefs");
    fireEvent.click(form.getByRole("button", { name: "Add it" }));
    expect(onPreviewLoadEdit.mock.lastCall?.[0]).toMatchObject({ selectionRef: "s-next right", selectionRefs: ["s-next left"] });
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    expect(onUpdateLoad.mock.lastCall?.[0].selectionRefs).toEqual(["s-next left"]);
    expect(onUpdateLoad.mock.lastCall?.[1]).toBe(next[0]);
  });

  test("a face added for another hole is given up with the move to it", () => {
    const next = [half("next right", 1), half("next left", -1)].map((item): DisplayFace => ({ ...item, center: [item.center[0] + 10, 0, 0] }));
    const part = { ...holed, faces: [...holed.faces, ...next] };
    const onPreviewLoadEdit = vi.fn();
    const panel = (selectedFace: DisplayFace | null) => <Bearing displayModel={part} study={holedStudy([acrossSplit], part.faces)} selectedFace={selectedFace} openEntryId="L1" onPreviewLoadEdit={onPreviewLoadEdit} />;
    const { rerender } = render(panel(null));
    rerender(panel(next[0]!));
    fireEvent.click(button("Move it to Hole next right"));
    fireEvent.click(button("Add it"));
    expect(onPreviewLoadEdit.mock.lastCall?.[0]).toMatchObject({ selectionRef: "s-next right", selectionRefs: ["s-next left"] });
    // Escape leaves no face picked; a click on the load's own hole gives the move up too.
    for (const picked of [null, right]) {
      rerender(panel(picked));
      expect(button("Add it")).toBeTruthy();
      expect(onPreviewLoadEdit.mock.lastCall?.[0]).toEqual(acrossSplit);
    }
    fireEvent.click(button("Add it"));
    expect(onPreviewLoadEdit.mock.lastCall?.[0]).toEqual({ ...acrossSplit, selectionRefs: ["s-left"] });
  });

  test("on a face whose axis is not known does not ask for the value it has", () => {
    const { surfaceAxis: _axis, surfaceRadius: _radius, surfaceLength: _length, ...older } = right;
    render(<Bearing displayModel={{ ...holed, faces: [top, older] }} selectedFace={older} />);
    expect(screen.queryByText(/Enter a value/)).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Force" }), { target: { value: "" } });
    expect(screen.getByText("Enter a value to see the highest pressure.")).toBeTruthy();
  });
});

describe("a stored pressure with a fixed direction", () => {
  // Down on a side face: a traction, whatever the load is called.
  const fixed = load("L1", "pressure", { value: 100, units: "kPa", direction: [0, 0, -1], directionMode: "-Z" }, "s-side");
  const study = studyWith({ loads: [fixed] });

  test("is listed as what it is", () => {
    render(<Loads study={study} />);
    expect(screen.getByText("Side face · in the fixed direction -Z")).toBeTruthy();
    expect(screen.getByText(/the solver applies it as a traction\. Edit it to press into the face\./)).toBeTruthy();
  });

  test("keeps its direction when only the value changes", () => {
    const onUpdateLoad = vi.fn();
    render(<Loads study={study} openEntryId="L1" onUpdateLoad={onUpdateLoad} />);
    const editor = within(screen.getByRole("group", { name: /L1/ }));
    expect(editor.getByText(/keeps the fixed direction -Z, which is not square to its face/)).toBeTruthy();
    expect(checked("Into the face")).toBe("false");
    expect(checked("Out of the face (suction)")).toBe("false");
    fireEvent.change(editor.getByRole("textbox"), { target: { value: "250" } });
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    expect(onUpdateLoad.mock.lastCall?.[0].parameters).toMatchObject({ value: 250, direction: [0, 0, -1], directionMode: "-Z" });
  });

  test("becomes a normal pressure once a side is chosen", () => {
    const onUpdateLoad = vi.fn();
    render(<Loads study={study} openEntryId="L1" onUpdateLoad={onUpdateLoad} />);
    const editor = within(screen.getByRole("group", { name: /L1/ }));
    fireEvent.click(editor.getByRole("radio", { name: "Into the face" }));
    expect(editor.queryByText(/keeps the fixed direction/)).toBeNull();
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    expect(onUpdateLoad.mock.lastCall?.[0].parameters).toMatchObject({ direction: [-1, 0, 0], directionMode: "Opposite normal" });
  });

  test("a normal pressure keeps its side when it moves to another face", () => {
    const onUpdateLoad = vi.fn();
    const suction = load("L1", "pressure", { value: 100, units: "kPa", direction: [0, 0, 1], directionMode: "Normal" });
    render(<Loads study={studyWith({ loads: [suction] })} selectedFace={side} openEntryId="L1" onUpdateLoad={onUpdateLoad} />);
    const editor = within(screen.getByRole("group", { name: /L1/ }));
    fireEvent.click(editor.getByRole("button", { name: "Move it to Side face" }));
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    expect(onUpdateLoad.mock.lastCall?.[0].parameters).toMatchObject({ direction: [1, 0, 0], directionMode: "Normal" });
    expect(onUpdateLoad.mock.lastCall?.[1]).toBe(side);
  });
});

describe("picking a face while an editor is open", () => {
  const force = load("L1", "force", { value: 500, units: "N", direction: [0, 0, -1], directionMode: "-Z", applicationPoint: [1, 2, 3] });
  const study = studyWith({ loads: [force], constraints: [support("FS 1", "fixed", { fixed: true })] });

  test("only offers the face; a load asked to move there does so on save, and is shown there before", () => {
    const onUpdateLoad = vi.fn();
    const onPreviewLoadEdit = vi.fn();
    const panel = (selectedFace: DisplayFace | null) => <Loads study={study} selectedFace={selectedFace} openEntryId="L1" onUpdateLoad={onUpdateLoad} onPreviewLoadEdit={onPreviewLoadEdit} />;
    const { rerender } = render(panel(top));
    const editor = within(screen.getByRole("group", { name: /L1/ }));
    expect(editor.getByText("To move it, click another face.")).toBeTruthy();
    rerender(panel({ ...side, center: [7, 8, 9] }));
    expect(editor.getByRole("status").textContent).toBe("Selected Top face");
    expect(onPreviewLoadEdit.mock.lastCall?.[0]).toMatchObject({ selectionRef: "s-top" });
    fireEvent.click(button("Move it to Side face"));
    expect(editor.getByRole("status").textContent).toBe("Selected Side face (moves here when saved)");
    expect(onPreviewLoadEdit.mock.lastCall?.[0]).toMatchObject({ selectionRef: "s-side", parameters: { applicationPoint: [7, 8, 9] } });
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    expect(onUpdateLoad.mock.lastCall?.[1]).toMatchObject({ id: "side" });
  });

  test("never moves an entry onto another of its own faces, and says which face a new one replaces", () => {
    const onUpdateLoad = vi.fn();
    const both = studyWith({ loads: [{ ...force, selectionRefs: ["s-side"] }] });
    const panel = (selectedFace: DisplayFace | null) => <Loads study={both} selectedFace={selectedFace} openEntryId="L1" onUpdateLoad={onUpdateLoad} />;
    const { rerender } = render(panel(null));
    const editor = within(screen.getByRole("group", { name: /L1/ }));
    rerender(panel(side));
    expect(editor.getByText("To move it, click another face.")).toBeTruthy();
    rerender(panel(bore));
    fireEvent.click(button("Move it to Bore"));
    expect(editor.getByRole("status").textContent).toBe("Selected Bore (takes the place of Top face when saved; the other face stays)");
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    expect(onUpdateLoad.mock.lastCall?.[0].selectionRefs).toEqual(["s-side"]);
    expect(onUpdateLoad.mock.lastCall?.[1]).toBe(bore);
  });

  test("never moves a bolt preload onto its opposing face", () => {
    const preload = load("L1", "bolt_preload", { value: 500, units: "N", secondarySelectionRef: "s-side" });
    const onUpdateLoad = vi.fn();
    const both = studyWith({ loads: [preload] });
    const panel = (selectedFace: DisplayFace | null) => <Loads study={both} selectedFace={selectedFace} openEntryId="L1" onUpdateLoad={onUpdateLoad} />;
    const { rerender } = render(panel(null));
    const editor = within(screen.getByRole("group", { name: /L1/ }));
    rerender(panel(side));
    expect(editor.getByText("To move it, click another face.")).toBeTruthy();
    expect(editor.getByRole("status").textContent).toBe("Selected Top face");
    rerender(panel(side));
    fireEvent.change(editor.getByRole("combobox", { name: /Opposing/ }), { target: { value: "s-bore" } });
    expect(editor.getByRole("status").textContent).toBe("Selected Top face");
    fireEvent.change(editor.getByRole("combobox", { name: /Opposing/ }), { target: { value: "s-side" } });
    rerender(panel(bore));
    fireEvent.click(button("Move it to Bore"));
    expect(editor.getByRole("status").textContent).toBe("Selected Bore (moves here when saved)");
    // Choosing the picked face as the opposing one leaves the load where it is.
    fireEvent.change(editor.getByRole("combobox", { name: /Opposing/ }), { target: { value: "s-bore" } });
    expect(editor.getByRole("status").textContent).toBe("Selected Top face");
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    expect(onUpdateLoad.mock.lastCall?.[0]).toMatchObject({ selectionRef: "s-top", parameters: { secondarySelectionRef: "s-bore" } });
    expect(onUpdateLoad.mock.lastCall?.[1]).toBeUndefined();
  });

  test("a move can be taken back, and is given up with the face it was to", () => {
    const onUpdateSupport = vi.fn();
    const panel = (selectedFace: DisplayFace | null) => <SupportsPanel {...props({ study, selectedFace, openEntryId: "FS 1", onUpdateSupport })} />;
    const { rerender } = render(panel(bore));
    fireEvent.click(button("Move it to Bore"));
    rerender(panel(side));
    expect(button("Move it to Side face")).toBeTruthy();
    fireEvent.click(button("Move it to Side face"));
    fireEvent.click(button("Keep it on Top face"));
    fireEvent.click(button("Save"));
    expect(onUpdateSupport.mock.lastCall?.[1]).toBeUndefined();
  });
});

describe("the point of a remote force", () => {
  const coordinate = (axis: string) => within(screen.getByRole("group", { name: "Point where the force acts" })).getByRole<HTMLInputElement>("textbox", { name: axis });
  const shown = () => ["X", "Y", "Z"].map((axis) => coordinate(axis).value);

  test("is given in millimetres on the part and stored in the viewer's frame", async () => {
    const { study, displayModel: beam } = await sampleProject("static_stress", "cantilever");
    const freeEnd = beam.faces.find(({ label }) => label === "Free end load face")!;
    const onAddLoad = vi.fn();
    render(<Loads displayModel={beam} study={study} selectedFace={freeEnd} draftLoadType="remote_force" onAddLoad={onAddLoad} />);
    // The beam is 180 x 24 x 24 mm, and the picked face is its far end.
    expect(shown()).toEqual(["180", "12", "12"]);
    fireEvent.change(coordinate("X"), { target: { value: "20 cm" } });
    expect(shown().slice(1)).toEqual(["12", "12"]);
    fireEvent.click(button("Add load"));
    const { remotePoint } = onAddLoad.mock.lastCall?.[4] as { remotePoint: number[] };
    // Drawn 3.8 units long around the origin.
    expect(remotePoint[0]).toBeCloseTo(1.9 + (20 * 3.8) / 180, 9);
    expect(remotePoint.slice(1)).toEqual([expect.closeTo(0.18, 3), expect.closeTo(0, 3)]);
  });

  test("blocks the load while a coordinate cannot be read", async () => {
    const { study, displayModel: beam } = await sampleProject("static_stress", "cantilever");
    render(<Loads displayModel={beam} study={study} selectedFace={beam.faces[0]!} draftLoadType="remote_force" />);
    fireEvent.change(coordinate("Z"), { target: { value: "" } });
    expect(button("Add load").disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("Enter X, Y and Z for the point where the force acts.");
  });
});

describe("moving the open entry from the card of a face", () => {
  const edits = () => createOpenEdits({ store: createWorkspaceStore() });

  test("stores it on the face that is picked, together with what was changed in its form", () => {
    const [openEdits, onUpdateLoad] = [edits(), vi.fn()];
    const force = load("L1", "force", { value: 500, units: "N", direction: [0, 0, -1], directionMode: "-Z" });
    render(<OpenEditsContext value={openEdits}><Loads study={studyWith({ loads: [force] })} selectedFace={side} openEntryId="L1" onUpdateLoad={onUpdateLoad} /></OpenEditsContext>);
    fireEvent.change(within(screen.getByRole("group", { name: /L1/ })).getByRole("textbox", { name: "Force" }), { target: { value: "700" } });
    act(() => openEdits.moveEntry());
    expect(onUpdateLoad).toHaveBeenCalledTimes(1);
    expect(onUpdateLoad.mock.lastCall?.[0].parameters.value).toBe(700);
    expect(onUpdateLoad.mock.lastCall?.[1]).toBe(side);
  });

  test("keeps the form open and says why when the entry cannot act there", () => {
    const [store, onUpdateLoad] = [createWorkspaceStore(), vi.fn()];
    const openEdits = createOpenEdits({ store });
    render(<OpenEditsContext value={openEdits}><Loads study={studyWith({ loads: [load("L1", "force", { value: 500, units: "N", direction: [0, 0, -1], directionMode: "Opposite normal" })] })} selectedFace={bore} openEntryId="L1" onUpdateLoad={onUpdateLoad} /></OpenEditsContext>);
    act(() => openEdits.moveEntry());
    expect(onUpdateLoad).not.toHaveBeenCalled();
    expect(store.getState().messages.status).toMatch(/^Correct the open edit first\. .*Choose Along axis\./);
    expect(within(screen.getByRole("group", { name: /L1/ })).getByRole("status").textContent).toBe("Selected Bore (moves here when saved)");
  });
});

describe("an edit that cannot be used takes the focus to what is wrong", () => {
  const boltPreload = load("L1", "bolt_preload", { value: 5000, units: "N", direction: [0, 0, 1], secondarySelectionRef: "s-side" });
  const force = load("L1", "force", { value: 500, units: "N", direction: [0, 0, -1], directionMode: "-Z" }, "s-bore");
  const cases: Array<[string, () => Partial<RightPanelProps>, () => void, () => HTMLElement, string]> = [
    ["the opposing face", () => ({ study: studyWith({ loads: [boltPreload] }) }),
      () => fireEvent.change(screen.getByLabelText("Opposing face"), { target: { value: "" } }),
      () => screen.getByLabelText("Opposing face"), "Choose a different opposing face."],
    ["the direction", () => ({ study: studyWith({ loads: [force] }) }),
      () => fireEvent.click(radio("Into face")),
      () => within(screen.getByRole("radiogroup", { name: "Direction" })).getByRole("radio", { checked: true }), "Choose Along axis."],
    ["a coordinate", () => ({ study: { ...beam.study, loads: [{ ...beam.study.loads[0]!, id: "L1", type: "remote_force", parameters: { label: "L1", ...intoTop, value: 500, units: "N", remotePoint: [0, 0, 0] } }] }, displayModel: beam.displayModel }),
      () => fireEvent.change(coordinateField("Y"), { target: { value: "" } }),
      () => coordinateField("Y"), "Enter X, Y and Z for the point where the force acts."]
  ];
  const coordinateField = (axis: string) => within(screen.getByRole("group", { name: "Point where the force acts" })).getByRole<HTMLInputElement>("textbox", { name: axis });

  test.each(cases)("%s", async (_name, overrides, spoil, field, reason) => {
    const store = createWorkspaceStore();
    const edits = createOpenEdits({ store });
    render(<OpenEditsContext value={edits}><Loads openEntryId="L1" {...overrides()} /></OpenEditsContext>);
    spoil();
    expect(edits.commit()).toBe(false);
    expect(store.getState().messages.status).toContain(reason);
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(field().closest('[aria-invalid="true"]')).not.toBeNull();
  });
});

describe("opening an entry from outside the panel", () => {
  const supports = studyWith({ constraints: [support("FS 1", "fixed"), support("FS 2", "fixed", {}, "s-side")] });
  const loads = studyWith({ loads: [load("L1", "pressure", intoTop), load("L2", "force", { value: 5, units: "N", direction: [0, 0, -1] })] });

  /** Holds openEntryId as a workspace would, and clears it when the panel reports a close. */
  function Outside({ panel, onClosed, initial = null, study: initialStudy }: { panel: "supports" | "loads"; onClosed: () => void; initial?: string | null; study: Study }) {
    const [openId, setOpenId] = useState<string | null>(initial);
    const [study, setStudy] = useState(initialStudy);
    const overrides: Partial<RightPanelProps> = {
      study,
      openEntryId: openId,
      onEntryClosed: () => { onClosed(); setOpenId(null); },
      onRemoveLoad: (id) => setStudy({ ...study, loads: study.loads.filter((item) => item.id !== id) }),
      onRemoveSupport: (id) => setStudy({ ...study, constraints: study.constraints.filter((item) => item.id !== id) })
    };
    return (
      <>
        <button type="button" onClick={() => setOpenId(panel === "loads" ? "L2" : "FS 2")}>Outline second</button>
        {panel === "loads" ? <Loads {...overrides} /> : <SupportsPanel {...props(overrides)} />}
      </>
    );
  }

  const openEditor = () => screen.queryAllByRole("button", { name: /^Edit / }).filter((row) => row.getAttribute("aria-expanded") === "true").map((row) => row.getAttribute("aria-label"));

  test.each([["loads", loads, /^Edit L2/], ["supports", supports, /^Edit FS 2/]] as const)("setting the id opens that entry in the %s panel, and Cancel reports it closed", (panel, study, name) => {
    const onClosed = vi.fn();
    render(<Outside panel={panel} study={study} onClosed={onClosed} />);
    expect(openEditor()).toEqual([]);
    fireEvent.click(button("Outline second"));
    expect(openEditor()).toEqual([expect.stringMatching(name)]);
    expect(onClosed).not.toHaveBeenCalled();
    fireEvent.click(button("Cancel"));
    expect(openEditor()).toEqual([]);
    expect(onClosed).toHaveBeenCalledTimes(1);
    // The same entry opens again.
    fireEvent.click(button("Outline second"));
    expect(openEditor()).toHaveLength(1);
  });

  test.each([["loads", loads, "L1"], ["supports", supports, "FS 1"]] as const)("saving or removing the open entry in the %s panel reports it closed", (panel, study, id) => {
    const onClosed = vi.fn();
    const { unmount } = render(<Outside panel={panel} study={study} initial={id} onClosed={onClosed} />);
    fireEvent.click(button("Save"));
    expect(openEditor()).toEqual([]);
    expect(onClosed).toHaveBeenCalledTimes(1);
    unmount();
    render(<Outside panel={panel} study={study} initial={id} onClosed={onClosed} />);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Remove ${id}`) }));
    expect(openEditor()).toEqual([]);
    expect(onClosed).toHaveBeenCalledTimes(2);
  });

  test("another request switches the editor without reporting a close", () => {
    const onClosed = vi.fn();
    render(<Outside panel="loads" study={loads} initial="L1" onClosed={onClosed} />);
    fireEvent.click(button("Outline second"));
    expect(openEditor()).toEqual([expect.stringMatching(/^Edit L2/)]);
    expect(onClosed).not.toHaveBeenCalled();
  });

  test("a row asks the workspace to open its editor", () => {
    const onOpenEntry = vi.fn();
    render(<Loads study={loads} openEntryId={null} onOpenEntry={onOpenEntry} />);
    fireEvent.click(screen.getByRole("button", { name: /^Edit L2/ }));
    expect(onOpenEntry).toHaveBeenCalledWith("load", "L2");
    expect(openEditor()).toEqual([]);
  });

  test("without the prop, a row still opens its own editor", () => {
    render(<Loads study={loads} />);
    fireEvent.click(screen.getByRole("button", { name: /^Edit L1/ }));
    expect(openEditor()).toHaveLength(1);
  });
});

describe("supports", () => {
  test("a partly fixed support says what it holds, on a sample in the viewer's axes", () => {
    const onUpdateSupport = vi.fn();
    const sample = { ...displayModel, id: "display-sample" };
    // A sample stores its height axis as y; the viewer and the solver call it Z.
    render(<SupportsPanel {...props({ displayModel: sample, openEntryId: "FS 1", study: studyWith({ constraints: [support("FS 1", "fixed", { components: ["y"] })] }), onUpdateSupport })} />);
    expect(screen.getByText(/FS 1 · Fixed support \(Z; X, Y free\)/)).toBeTruthy();
    expect(screen.getAllByText("Holds Z. X and Y stay free.")).toHaveLength(1);
    const held = within(screen.getByRole("group", { name: "Components held" }));
    expect(held.getByRole<HTMLInputElement>("checkbox", { name: "Z" }).checked).toBe(true);
    fireEvent.click(held.getByRole("checkbox", { name: "X" }));
    fireEvent.click(button("Save"));
    expect(onUpdateSupport.mock.lastCall?.[0].parameters.components).toEqual(["x", "y"]);
  });
});

describe("right after adding", () => {
  test("a support is confirmed, not refused as a duplicate of itself", () => {
    const { rerender } = render(<SupportsPanel {...props({ selectedFace: top })} />);
    button("Add fixed support").focus();
    rerender(<SupportsPanel {...props({ selectedFace: top, study: studyWith({ constraints: [support("fs-1", "fixed", { fixed: true })] }) })} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Added to Top face.");
    // The button rests, but keeps the keyboard's place.
    expect(document.activeElement).toBe(button("Add fixed support"));
    expect(button("Add fixed support").disabled).toBe(false);
    expect(button("Add fixed support").getAttribute("aria-disabled")).toBe("true");
  });

  test("a face that already had a support is still refused", () => {
    render(<SupportsPanel {...props({ selectedFace: top, study: studyWith({ constraints: [support("fs-1", "fixed", { fixed: true })] }) })} />);
    expect(screen.getByRole("alert").textContent).toContain("A support already exists on Top face");
    expect(button("Add fixed support").disabled).toBe(true);
  });
});

describe("the load case of a new load", () => {
  const cases = (...loadIds: string[][]) => loadIds.map((ids, index) => ({ id: `case-${index + 1}`, name: `Case ${index + 1}`, enabled: true, loadIds: ids }));
  const force = load("l-1", "force", { value: 500, units: "N", direction: [0, 0, -1], directionMode: "-Z" });
  const withCases = (...loadIds: string[][]) => ({ ...studyWith({ loads: [force] }), loadCases: cases(...loadIds) }) as Study;

  test("is not asked for while there is only one", () => {
    render(<Loads draftLoadType="force" selectedFace={side} study={withCases(["l-1"])} />);
    expect(screen.queryByLabelText("Load case")).toBeNull();
  });

  test("starts at the case that has no load yet, and can be chosen", () => {
    const onAddLoad = vi.fn();
    render(<Loads draftLoadType="force" draftLoadValue={200} selectedFace={side} study={withCases(["l-1"], [])} onAddLoad={onAddLoad} />);
    expect(screen.getByLabelText("Load case")).toHaveProperty("value", "case-2");
    fireEvent.change(screen.getByLabelText("Load case"), { target: { value: "case-1" } });
    fireEvent.click(button("Add load"));
    expect(onAddLoad).toHaveBeenLastCalledWith("force", 200, "s-side", "-Z", { loadCaseId: "case-1" });
  });

  test("the same load may stand in two cases, but not twice in one", () => {
    render(<Loads draftLoadType="force" draftLoadValue={500} selectedFace={top} study={withCases(["l-1"], [])} />);
    expect(button("Add load").disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Load case"), { target: { value: "case-1" } });
    expect(button("Add load").disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("already applied to Top face");
  });
});

describe("the factors of a load combination", () => {
  function show() {
    const stored = vi.fn<(factors: number[]) => void>();
    function Combinations() {
      const [study, setStudy] = useState(() => ({
        ...studyWith({ loads: [load("dead", "force", { value: 1 }), load("wind", "force", { value: 1 })] }),
        loadCases: ["dead", "wind"].map((id) => ({ id: `case-${id}`, name: id, enabled: true, loadIds: [id] })),
        loadCombinations: [{ id: "sum", name: "Sum", enabled: true, factors: [{ caseId: "case-dead", factor: 1 }, { caseId: "case-wind", factor: 1 }] }]
      }) as Study);
      return <LoadsPanel {...props({ study, onLoadCasesChange: (loadCases, loadCombinations) => {
        stored(loadCombinations[0]!.factors.map(({ factor }) => factor));
        setStudy({ ...study, loadCases, loadCombinations } as Study);
      } })} />;
    }
    const edits = createOpenEdits({ store: createWorkspaceStore() });
    render(<OpenEditsContext value={edits}><Combinations /></OpenEditsContext>);
    return { stored, edits, factor: screen.getByRole<HTMLInputElement>("spinbutton", { name: "wind" }) };
  }

  test("a minus sign typed first is not replaced by a zero", () => {
    const { stored, factor } = show();
    // It was stored as 0 and the field rewritten to "0", so the digits typed next became a positive factor.
    fireEvent.change(factor, { target: { value: "-" } });
    expect(factor.value).toBe("-");
    expect(stored).not.toHaveBeenCalled();
    fireEvent.change(factor, { target: { value: "-1.5" } });
    fireEvent.blur(factor);
    expect(stored.mock.calls).toEqual([[[1, -1.5]]]);
    expect(factor.value).toBe("-1.5");
  });

  test("no run starts with a factor that is only half typed", () => {
    const { stored, edits, factor } = show();
    fireEvent.change(factor, { target: { value: "-" } });
    expect(edits.commit()).toBe(false);
    expect(stored).not.toHaveBeenCalled();
    fireEvent.change(factor, { target: { value: "-0.5" } });
    expect(edits.commit()).toBe(true);
    expect(stored.mock.calls).toEqual([[[1, -0.5]]]);
  });
});
