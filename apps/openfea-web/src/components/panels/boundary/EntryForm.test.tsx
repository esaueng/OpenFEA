// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { DisplayFace, DisplayModel, Load, Study } from "@openfea/schema";
import { afterEach, describe, expect, test } from "vitest";
import { sampleProject } from "../../../state/testSupport";
import { bore, button, choices, choose, chosenDirection, direction, directionNames, enter, face, field, FS1, L1, load, onPhone, part, select, showPart, side, studyWith, support, takeFrom, top, type } from "./testPart";

afterEach(cleanup);

const down = { value: 500, units: "N", direction: [0, 0, -1], directionMode: "-Z" };
const intoTop = { value: 100, units: "kPa", direction: [0, 0, -1], directionMode: "Opposite normal" };
const force = load("L1", "force", down);
const alerts = () => screen.queryAllByRole("alert").map(({ textContent }) => textContent);
const parameters = (app: ReturnType<typeof showPart>) => app.entry(L1)!.parameters;
const open = (study: Study, options: Parameters<typeof showPart>[1] = {}) => showPart(study, { openEntry: L1, ...options });

describe("what is typed", () => {
  test("is stored when the field is left, as one step that names the load and the number", () => {
    const app = open(studyWith({ loads: [force] }));
    expect(field("Force").value).toBe("500");
    type("Force", "1.5 kN");
    expect(parameters(app).value).toBe(500);
    fireEvent.blur(field("Force"));
    expect(parameters(app)).toEqual({ ...force.parameters, value: 1500 });
    expect([app.steps(), app.status()]).toEqual([1, "L1 force set to 1,500 N."]);
    act(() => app.undo());
    expect(field("Force").value).toBe("500");
    act(() => app.documents.redo());
    expect(field("Force").value).toBe("1500");
  });

  test("is there before a click on another section, entry or study, and before undo and save", () => {
    // 1.5 kN typed and then a click on Supports: the old form dropped it.
    const onward: Array<[string, (app: ReturnType<typeof showPart>) => void]> = [
      ["section", (app) => app.selection.goToStep("supports")],
      ["entry", (app) => app.selection.openEntry("load", "L2")],
      ["study", (app) => app.documents.activateStudy("other")],
      ["save", (app) => void app.projects.saveToFile()],
      ["the page closes", (app) => app.edits.storeUsable()]
    ];
    for (const [name, go] of onward) {
      const app = open(studyWith({ loads: [force, load("L2", "force", down, "s-side")] }), { others: [{ ...studyWith(), id: "other" }] });
      type("Force", "1.5 kN");
      act(() => go(app));
      const { project } = app.store.getState().document;
      expect(project!.studies[0]!.loads[0]!.parameters.value, name).toBe(1500);
      cleanup();
    }
    const app = open(studyWith({ loads: [force] }));
    type("Force", "1.5 kN");
    act(() => app.undo());
    // What was typed is the step that undo takes back.
    expect(parameters(app).value).toBe(500);
    act(() => app.documents.redo());
    expect(parameters(app).value).toBe(1500);
  });

  test("that cannot be read stays with its reason, and whoever goes on is told once", () => {
    const app = open(studyWith({ loads: [force] }));
    enter("Force", "heavy");
    expect(alerts()).toEqual(["Type a force, such as 1.5 kN."]);
    enter("Force", "5 mm");
    expect(alerts()).toEqual(["mm measures length, which does not fit here. Use N or lbf."]);
    expect(parameters(app).value).toBe(500);
    act(() => app.selection.goToStep("supports"));
    expect(app.store.getState().navigation).toMatchObject({ activeStep: "supports", openEntry: null });
    expect(app.status()).toBe("What you typed was not taken. Force: mm measures length, which does not fit here. Use N or lbf.");
    expect([app.steps(), app.edits.any()]).toEqual([0, false]);
  });

  test("a value that only looks different in this unit is no change", () => {
    const app = open(studyWith({ loads: [load("L1", "force", { ...down, value: 100 })] }), { unitSystem: "US" });
    expect(field("Force").value).toBe("22.4809");
    const { document } = app.store.getState();
    for (const text of ["22.4809", "22.48090", "22.4809 lbf"]) enter("Force", text);
    expect(app.store.getState().document).toBe(document);
  });

  test("a load that an older file stores in another unit reads in the project's, and is stored in its own once it changes", () => {
    // 1 MPa opened as "1 kPa" once, and saving it divided the load by 1000.
    const app = open(studyWith({ loads: [load("L1", "pressure", { ...intoTop, value: 1, units: "MPa" })] }));
    expect(field("Pressure").value).toBe("1000");
    const { document } = app.store.getState();
    enter("Pressure", "1 MPa");
    expect(app.store.getState().document).toBe(document);
    enter("Pressure", "2 MPa");
    expect(parameters(app)).toMatchObject({ value: 2000, units: "kPa" });
  });
});

describe("Escape", () => {
  const escape = (element: Element) => fireEvent.keyDown(element, { key: "Escape" });

  test("takes typed text back first, then closes the form", () => {
    const app = open(studyWith({ loads: [force] }));
    type("Force", "7");
    escape(field("Force"));
    expect(field("Force").value).toBe("500");
    expect(app.openEntry()).toEqual(L1);
    escape(field("Force"));
    expect(app.openEntry()).toBeNull();
    expect(app.steps()).toBe(0);
  });

  test("closes the form from any of its controls, with the focus on its row", async () => {
    const app = open(studyWith({ loads: [force] }));
    fireEvent.click(direction("Global +X"));
    escape(direction("Global +X"));
    expect(app.openEntry()).toBeNull();
    expect(parameters(app).direction).toEqual([1, 0, 0]);
    await waitFor(() => expect(document.activeElement).toBe(button(/^L1 · Force/)));
  });

  test("in the view closes the form too and leads to its row", async () => {
    const app = open(studyWith({ loads: [force] }));
    const view = document.body.appendChild(Object.assign(document.createElement("div"), { className: "viewer-canvas", tabIndex: 0 }));
    view.focus();
    act(() => void app.selection.escape());
    await waitFor(() => expect(document.activeElement).toBe(button(/^L1 · Force/)));
    view.remove();
  });

  test("takes an entry back that was just made and has no number, also after other text was typed", () => {
    const app = showPart(studyWith());
    act(() => app.pick(top));
    fireEvent.click(button("Force"));
    type("Force", "abc");
    escape(field("Force"));
    expect(app.study().loads).toHaveLength(1);
    escape(field("Force"));
    expect(app.study().loads).toEqual([]);
    expect(app.steps()).toBe(0);
    // One that already waited before is only closed.
    fireEvent.click(button("Force"));
    act(() => app.selection.goToStep("model"));
    act(() => app.selection.openEntry("load", app.study().loads[0]!.id));
    escape(field("Force"));
    expect(app.study().loads).toHaveLength(1);
  });
});

test("Escape never takes back what was stored, though a number is still missing", () => {
  const app = showPart(studyWith(), { step: "supports" });
  act(() => app.pick(top));
  fireEvent.click(button("Elastic"));
  enter("Normal stiffness", "5");
  fireEvent.keyDown(field("Tangential stiffness"), { key: "Escape" });
  expect(app.openEntry()).toBeNull();
  expect(app.study().constraints).toMatchObject([{ parameters: { normalStiffness: 5e9 } }]);
  // Nor from another control of an entry that has nothing stored.
  act(() => app.selection.goToStep("loads"));
  act(() => app.pick(top));
  fireEvent.click(button("Force"));
  fireEvent.keyDown(direction("Global -Z"), { key: "Escape" });
  expect(app.openEntry()).toBeNull();
  expect(app.study().loads).toHaveLength(1);
});

describe("what a size means stands beside it", () => {
  test("while it is typed: the total of a pressure", () => {
    open(studyWith({ loads: [load("L1", "pressure", intoTop)] }));
    expect(screen.getByText(/Total force 100 N over 1,000 mm²\./)).toBeTruthy();
    type("Pressure", "2 bar");
    expect(screen.getByText(/Total force 200 N over 1,000 mm²\./)).toBeTruthy();
    type("Pressure", "2 bars");
    expect(screen.queryByText(/Total force/)).toBeNull();
  });

  test("and the box at the arrow has only the size", () => {
    const half = face("half", "Half bore", [0, 0, 2 / Math.PI], { surfaceType: "cylindrical" });
    const displayModel = { ...part, faces: [half] };
    open(studyWith({ loads: [load("L1", "pressure", intoTop, "s-half")] }, displayModel), { displayModel, box: true });
    expect(within(screen.getByRole("group", { name: "L1 on the part" })).queryByText(/net force/i)).toBeNull();
    expect(screen.getByText("Net force 63.66 N over 1,000 mm², because the face is curved.")).toBeTruthy();
  });

  test("the weight and the average pressure of a force", () => {
    open(studyWith({ loads: [force] }));
    type("Force", "1.5 kN");
    expect(screen.getByText("About 153 kg. Spread over 1,000 mm², 1,500 kPa on average.")).toBeTruthy();
  });

  test("says why it is not known where the model gives no area", () => {
    const { area: _area, ...unmeasured } = top;
    open(studyWith({ loads: [load("L1", "pressure", intoTop)] }), { displayModel: { ...part, faces: [unmeasured, side, bore] } });
    expect(screen.getByText("The area of this face is not known, so the total force is not shown.")).toBeTruthy();
  });
});

describe("a pressure", () => {
  test("acts into or out of its face, and along no axis", () => {
    const app = open(studyWith({ loads: [load("L1", "pressure", intoTop)] }));
    expect(directionNames()).toEqual(["Into the face", "Out of the face (suction)"]);
    expect(chosenDirection()).toEqual(["Into the face"]);
    fireEvent.click(direction("Out of the face (suction)"));
    expect(chosenDirection()).toEqual(["Out of the face (suction)"]);
    expect(parameters(app)).toMatchObject({ direction: [0, 0, 1], directionMode: "Normal" });
    expect(app.status()).toBe("L1 acts out of the face.");
  });

  test("keeps its side when it moves to another face", () => {
    const app = open(studyWith({ loads: [load("L1", "pressure", { ...intoTop, direction: [0, 0, 1], directionMode: "Normal" })] }));
    act(() => void app.entries.move(L1, side));
    expect(app.entry(L1)).toMatchObject({ selectionRef: "s-side", parameters: { direction: [1, 0, 0], directionMode: "Normal" } });
  });

  // Down on a side face: a traction, whatever the load is called.
  const fixed = load("L1", "pressure", { value: 100, units: "kPa", direction: [0, 0, -1], directionMode: "-Z" }, "s-side");

  test("with a fixed direction says that it is a traction, and keeps the direction with a new size", () => {
    const app = open(studyWith({ loads: [fixed] }));
    expect(chosenDirection()).toEqual([]);
    expect(screen.getByText("Fixed, not square to the face.")).toBeTruthy();
    expect(screen.getByText(/acts in the fixed direction -Z, which is not square to its face, so the run applies it as a traction\. Choose a side/)).toBeTruthy();
    enter("Pressure", "250");
    expect(parameters(app)).toMatchObject({ value: 250, direction: [0, 0, -1], directionMode: "-Z" });
    fireEvent.click(direction("Into the face"));
    expect(parameters(app)).toMatchObject({ direction: [-1, 0, 0], directionMode: "Opposite normal" });
    expect(screen.queryByText("Fixed, not square to the face.")).toBeNull();
    expect(screen.queryByText(/as a traction/)).toBeNull();
  });
});

describe("a direction in X, Y and Z", () => {
  const shown = () => ["X", "Y", "Z"].map((axis) => field(axis).value);
  const slanted = load("L1", "force", { value: 500, units: "N", direction: [Math.SQRT1_2, 0, -Math.SQRT1_2] });

  test("starts from the direction there is, and is stored at length 1 once one component is changed", () => {
    const app = open(studyWith({ loads: [force] }));
    expect(screen.queryByRole("group", { name: "Direction components" })).toBeNull();
    expect(chosenDirection()).toEqual(["Global -Z"]);
    fireEvent.click(direction("Other: X, Y and Z"));
    expect(shown()).toEqual(["0", "0", "-1"]);
    expect(app.steps()).toBe(0);
    enter("Y", "1");
    expect(parameters(app)).toMatchObject({ direction: [expect.closeTo(0, 12), expect.closeTo(Math.SQRT1_2, 12), expect.closeTo(-Math.SQRT1_2, 12)], directionMode: "XYZ" });
    expect(chosenDirection()).toEqual(["Other: X, Y and Z"]);
    expect(app.steps()).toBe(1);
    // An axis puts the fields away again.
    fireEvent.click(direction("Global +Y"));
    expect(screen.queryByRole("group", { name: "Direction components" })).toBeNull();
    expect(parameters(app)).toMatchObject({ direction: [0, 1, 0], directionMode: "+Y" });
    expect(app.steps()).toBe(2);
  });

  test("is refused while it is no direction, at the component that is at fault", () => {
    const app = open(studyWith({ loads: [load("L1", "force", { ...down, directionMode: "XYZ" })] }));
    const invalid = () => ["X", "Y", "Z"].filter((axis) => field(axis).getAttribute("aria-invalid"));
    enter("Z", "0");
    expect(alerts()).toEqual(["X, Y and Z cannot all be zero."]);
    expect(invalid()).toEqual(["X", "Y", "Z"]);
    enter("Z", "");
    expect(alerts()).toEqual(["Type X, Y and Z."]);
    expect(invalid()).toEqual(["Z"]);
    enter("Z", "2 mm");
    expect(invalid()).toEqual(["Z"]);
    expect(app.steps()).toBe(0);
    // A type without components has none that are wrong.
    choose("Type", "pressure");
    expect(alerts()).toEqual([]);
    act(() => app.undo());
    enter("Z", "2");
    expect(parameters(app).direction).toEqual([0, 0, 1]);
  });

  test("a stored load shows its components, and keeps them when only the size changes", () => {
    const app = open(studyWith({ loads: [slanted] }));
    expect(shown()).toEqual(["1", "0", "-1"]);
    enter("Force", "700");
    expect(parameters(app)).toEqual({ ...slanted.parameters, value: 700 });
  });

  test("components that read as they did store nothing, though the fields round them", () => {
    const direction = [3 / Math.hypot(3, 7), 0, -7 / Math.hypot(3, 7)];
    const app = open(studyWith({ loads: [load("L1", "force", { ...down, direction, directionMode: "XYZ" })] }));
    const { document } = app.store.getState();
    expect(field("X").value).toBe("0.4286");
    enter("X", "0.4286");
    expect(app.store.getState().document).toBe(document);
  });

  test("stays as it is on another face, where a side of the face turns with it", () => {
    const typed = open(studyWith({ loads: [load("L1", "force", { ...down, directionMode: "XYZ" })] }));
    expect(shown()).toEqual(["0", "0", "-1"]);
    act(() => void typed.entries.move(L1, side));
    expect(typed.entry(L1)).toMatchObject({ selectionRef: "s-side", parameters: { direction: [0, 0, -1], directionMode: "XYZ" } });
    cleanup();
    // Without a stored choice, as in the samples, the load follows its face.
    const older = open(studyWith({ loads: [load("L1", "force", { value: 500, units: "N", direction: [0, 0, -1] })] }));
    act(() => void older.entries.move(L1, side));
    expect(parameters(older)).toMatchObject({ direction: [-1, 0, 0], directionMode: "Opposite normal" });
  });
});

describe("a bearing load", () => {
  // A bore of radius 5 mm along Z, split into two halves, beside a flat face.
  const half = (id: string, sign: 1 | -1, x = 0): DisplayFace => face(id, `Hole ${id}`, [-sign * 2 / Math.PI, 0, 0], {
    surfaceType: "curved", center: [x + sign * 2 / Math.PI, 0, 0], surfaceAxis: [0, 0, 1], surfaceRadius: 1, surfaceLength: 4, interiorSurface: true, area: 100 * Math.PI
  });
  const [right, left] = [half("right", 1), half("left", -1)];
  const holed: DisplayModel = { ...part, faces: [top, right, left] };
  const across = load("L1", "bearing_load", { value: 1000, units: "N", direction: [1, 0, 0], directionMode: "+X", applicationPoint: right.center }, "s-right");
  const openHole = (item: Load, displayModel = holed) => open(studyWith({ loads: [item] }, displayModel), { displayModel });

  test("needs a hole or a pin", () => {
    const app = showPart(studyWith({}, holed), { displayModel: holed });
    act(() => app.pick(top));
    expect(button("Bearing load").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Bearing load"));
    expect(app.study().loads).toEqual([]);
    expect(app.status()).toBe("A bearing load needs a round hole or a round pin. Pick the inside of a hole or the outside of a pin.");
    cleanup();
    const placed = openHole(across);
    act(() => void placed.entries.move(L1, top));
    expect(placed.status()).toMatch(/needs a round hole or a round pin/);
    expect(placed.entry(L1)!.selectionRef).toBe("s-right");
  });

  test("starts across the hole, and offers no axis along it", () => {
    const app = showPart(studyWith({}, holed), { displayModel: holed });
    act(() => app.pick(right));
    fireEvent.click(button("Bearing load"));
    // Along the split it would need both halves, so it starts against this one.
    expect(chosenDirection()).toEqual(["Global +X"]);
    expect(directionNames()).not.toContain("Into face");
    expect(directionNames({ disabled: true })).toEqual(["Global +Z", "Global -Z"]);
  });

  test("adds the other half of a split hole with one click, and shows the highest pressure", () => {
    const app = openHole(across);
    expect(screen.getByText("Another face belongs to the same hole or pin.", { exact: false })).toBeTruthy();
    fireEvent.click(button("Add it"));
    expect(app.entry(L1)).toEqual({ ...across, selectionRefs: ["s-left"] });
    expect(screen.queryByRole("button", { name: "Add it" })).toBeNull();
    // 2F/πrL with r·L = 100 mm².
    expect(screen.getByText(/Pressure up to 6,366\.2 kPa in line with the load, fading to zero at its sides\./)).toBeTruthy();
    act(() => app.undo());
    expect(button("Add it")).toBeTruthy();
  });

  test("says when its direction points away from its face; the faces and the direction can be changed in any order", () => {
    const app = openHole(across);
    fireEvent.click(direction("Global -X"));
    expect(screen.getByText(/points away from this side of the hole or pin/)).toBeTruthy();
    expect(screen.queryByText(/Pressure up to/)).toBeNull();
    expect(parameters(app).direction).toEqual([-1, 0, 0]);
    fireEvent.click(direction("Global +X"));
    expect(screen.queryByText(/points away/)).toBeNull();
  });

  test("an older one that leans along the hole names its problem and turns square on request", () => {
    const app = openHole({ ...across, parameters: { ...across.parameters, direction: [3, 1, 1], directionMode: "XYZ" } });
    expect(screen.getByText(/has to point across its axis/)).toBeTruthy();
    fireEvent.click(button("Use the nearest direction across the axis"));
    expect(["X", "Y", "Z"].map((name) => field(name).value)).toEqual(["1", "0.3333", "0"]);
    expect(screen.queryByText(/has to point across its axis/)).toBeNull();
    expect(screen.queryByRole("button", { name: /nearest direction/ })).toBeNull();
    expect(app.steps()).toBe(1);
  });

  test("along the split asks for the other half", () => {
    const app = openHole({ ...across, parameters: { ...across.parameters, direction: [0, -1, 0], directionMode: "-Y" } });
    expect(screen.getByText(/presses on one side of its direction only.*Add the other faces of the hole or pin/)).toBeTruthy();
    expect(screen.queryByText(/Pressure up to/)).toBeNull();
    fireEvent.click(button("Add it"));
    expect(screen.queryByText(/presses on one side/)).toBeNull();
    expect(screen.getByText(/Pressure up to/)).toBeTruthy();
    expect(app.entry(L1)).toMatchObject({ selectionRefs: ["s-left"], parameters: { direction: [0, -1, 0] } });
  });

  test("made of a force gets a direction it can use, and keeps the size", () => {
    const app = openHole({ ...across, type: "force", selectionRefs: ["s-left"], parameters: { ...across.parameters, direction: [0, 0, -1], directionMode: "-Z" } });
    choose("Type", "bearing_load");
    expect(app.entry(L1)).toMatchObject({ type: "bearing_load", selectionRefs: ["s-left"], parameters: { value: 1000, direction: [0, -1, 0], directionMode: "-Y" } });
  });

  test("on both halves moves to another hole as a whole", () => {
    const next = [half("next right", 1, 10), half("next left", -1, 10)];
    const app = openHole({ ...across, selectionRefs: ["s-left"] }, { ...holed, faces: [...holed.faces, ...next] });
    act(() => void app.entries.move(L1, next[0]!));
    expect(app.entry(L1)).toMatchObject({ selectionRef: "s-next right", parameters: { applicationPoint: next[0]!.center } });
    expect(app.entry(L1)).not.toHaveProperty("selectionRefs");
    fireEvent.click(button("Add it"));
    expect(app.entry(L1)!.selectionRefs).toEqual(["s-next left"]);
  });
});

describe("the faces of an entry", () => {
  const two = studyWith({ loads: [{ ...force, selectionRefs: ["s-side"] }], constraints: [support("FS 1", "fixed")] });
  const faces = () => within(screen.getByRole("region", { name: "Faces of L1" }));
  const names = () => faces().getAllByRole("listitem").map(({ textContent }) => textContent);

  test("are listed; one can be taken off, but not the last, and another added from a menu", () => {
    const app = open(two);
    expect(names()).toEqual(["Top face", "Side face"]);
    expect(faces().getByText("The total force is shared across all 2 faces in proportion to their area, not applied in full to each face.")).toBeTruthy();
    fireEvent.click(button("Take Top face off L1"));
    expect(app.entry(L1)).toMatchObject({ selectionRef: "s-side" });
    expect(names()).toEqual(["Side face"]);
    expect(screen.queryByRole("button", { name: /^Take / })).toBeNull();
    expect(faces().queryByText(/shared across/)).toBeNull();
    takeFrom("Add a face", "Bore");
    expect(names()).toEqual(["Side face", "Bore"]);
    expect(app.steps()).toBe(2);
    expect(app.status()).toBe("Bore added to L1.");
  });

  test("a click with Ctrl on the part adds one or takes it off, and a plain click changes nothing", () => {
    const app = open(two);
    act(() => app.toggle(bore));
    expect(names()).toEqual(["Top face", "Side face", "Bore"]);
    act(() => app.toggle(top));
    expect(names()).toEqual(["Side face", "Bore"]);
    expect(app.steps()).toBe(2);
    act(() => app.selection.pickFace(top, undefined, undefined, { intent: "replace", card: { at: [0, 0, 0], behind: [] } }));
    expect(names()).toEqual(["Side face", "Bore"]);
    expect(app.openEntry()).toEqual(L1);
  });

  test("a move takes the place of the first one, the others stay, and what is typed goes with it", () => {
    const app = open(two);
    type("Force", "700");
    act(() => void app.entries.move(L1, bore));
    expect(app.entry(L1)).toMatchObject({ selectionRef: "s-bore", selectionRefs: ["s-side"], parameters: { value: 700 } });
    expect(app.status()).toBe("L1 moved to Bore; the other face stays.");
  });

  test("a load that needs a face with one direction is not moved to a bore, and says why", () => {
    const app = open(studyWith({ loads: [load("L1", "force", { ...down, directionMode: "Opposite normal" })] }));
    act(() => void app.entries.move(L1, bore));
    expect(app.status()).toMatch(/no single direction/);
    expect(app.entry(L1)!.selectionRef).toBe("s-top");
  });

  test("a bolt preload has one face and one it pulls against, never the same", () => {
    const app = open(studyWith({ loads: [load("L1", "bolt_preload", { value: 500, units: "N", secondarySelectionRef: "s-side" })] }));
    expect(screen.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual(["Top face", "Side face"]);
    fireEvent.click(button("Choose another opposing face"));
    // Neither its own face nor the one it has.
    expect(screen.getAllByRole("menuitem").map(({ textContent }) => textContent)).toEqual(["Bore"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Bore" }));
    expect(parameters(app).secondarySelectionRef).toBe("s-bore");
    act(() => app.toggle(top));
    expect(app.status()).toBe("L1 already acts on Top face. The opposing face has to be another one.");
    act(() => app.toggle(side));
    expect(app.entry(L1)).toMatchObject({ selectionRef: "s-top", parameters: { secondarySelectionRef: "s-side" } });
    takeFrom("Choose another face", "Bore");
    expect(app.entry(L1)).toMatchObject({ selectionRef: "s-bore", parameters: { secondarySelectionRef: "s-side" } });
  });
});

describe("the point of a remote force", async () => {
  const beam = await sampleProject("static_stress", "cantilever");
  const coordinate = (axis: string) => within(screen.getByRole("group", { name: "Point where the force acts" })).getByRole<HTMLInputElement>("textbox", { name: axis });
  const shown = () => ["X", "Y", "Z"].map((axis) => coordinate(axis).value);
  const onBeam = () => {
    const app = showPart({ ...beam.study, loads: [], loadCases: [] } as Study, { displayModel: beam.displayModel });
    act(() => app.pick(beam.displayModel.faces.find(({ label }) => label === "Free end load face")!));
    fireEvent.click(button("Remote force"));
    return app;
  };

  test("is given in millimetres on the part and stored in the viewer's frame", () => {
    const app = onBeam();
    // The beam is 180 x 24 x 24 mm, and the picked face is its far end.
    expect(shown()).toEqual(["180", "12", "12"]);
    fireEvent.change(coordinate("X"), { target: { value: "20 cm" } });
    fireEvent.blur(coordinate("X"));
    expect(shown()).toEqual(["200", "12", "12"]);
    const [remote] = app.study().loads;
    const point = remote!.parameters.remotePoint as number[];
    // Drawn 3.8 units long around the origin.
    expect(point[0]).toBeCloseTo(1.9 + (20 * 3.8) / 180, 9);
    expect(point.slice(1)).toEqual([expect.closeTo(0.18, 3), expect.closeTo(0, 3)]);
  });

  test("a coordinate that cannot be read is said at the point, and holds a run back", async () => {
    const app = onBeam();
    fireEvent.change(coordinate("Z"), { target: { value: "" } });
    act(() => void expect(app.edits.commit()).toBe(false));
    expect(app.status()).toBe("Correct what is typed first. Point where the force acts: Type X, Y and Z.");
    await waitFor(() => expect(document.activeElement).toBe(coordinate("Z")));
    expect(alerts()).toEqual(["Type X, Y and Z."]);
  });

  test("is not asked for in a part without a known scale, instead of a number without a unit", () => {
    open(studyWith({ loads: [load("L1", "remote_force", { ...down, remotePoint: [1, 2, 3] })] }));
    expect(screen.getByText(/The scale of this part is not known/)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "X" })).toBeNull();
  });
});

describe("another type", () => {
  test("is offered where the entry can become it, and asks for a size that would mean something else", () => {
    const app = open(studyWith({ loads: [force] }));
    expect(choices("Type")).toEqual(["force", "pressure", "surface_traction", "remote_force", "bolt_preload"]);
    choose("Type", "remote_force");
    expect(field("Force").value).toBe("500");
    choose("Type", "pressure");
    expect([field("Pressure").value, field("Pressure").placeholder]).toEqual(["", "2 MPa"]);
    expect(parameters(app)).not.toHaveProperty("value");
    expect(app.status()).toBe("L1 changed to pressure. Type its pressure.");
    act(() => app.undo());
    expect(field("Force").value).toBe("500");
  });

  test("says that a text it cannot use was not taken", () => {
    const app = open(studyWith({ loads: [force] }));
    type("Force", "abc");
    choose("Type", "pressure");
    expect(app.status()).toMatch(/^What you typed was not taken\. .+ L1 changed to pressure\. Type its pressure\.$/);
  });

  test("a heat load has no direction and only becomes another heat load on a face", () => {
    const thermal = (unitSystem: "SI" | "US") => open(studyWith({ type: "steady_state_thermal", loads: [load("L1", "heat_flux", { value: -5000, units: "W/m²" })] }), { unitSystem });
    thermal("SI");
    // Cooling is a heat load too.
    expect(field("Inward heat flux").value).toBe("-5000");
    expect(screen.queryByRole("group", { name: "Direction" })).toBeNull();
    expect(screen.queryByLabelText("Type")).toBeNull();
    expect(alerts()).toEqual([]);
    cleanup();
    thermal("US");
    expect(field("Inward heat flux").value).toBe("-1584.99");
    expect(screen.getByText("BTU/(h·ft²)")).toBeTruthy();
  });

  test("a payload mass keeps its type", () => {
    const app = open(studyWith({ loads: [load("L1", "gravity", { value: 5, units: "kg", direction: [0, 0, -1], payloadMassMode: "manual" })] }));
    expect(screen.getByRole("heading", { name: "L1 Payload mass" })).toBeTruthy();
    expect(select("Type").value).toBe("gravity");
    expect(field("Payload mass").value).toBe("5");
    enter("Payload mass", "2 kg");
    expect(parameters(app)).toMatchObject({ value: 2, payloadMassMode: "manual" });
  });
});

test("a carried object weighs what its material does, or what is typed", () => {
  const app = showPart(studyWith());
  act(() => app.selection.pickFace(side, [7, 8, 9], { id: "motor", label: "Motor", center: [7, 8, 9], volumeM3: 0.001, volumeStatus: "available", volumeSource: "step" }));
  fireEvent.click(button("Payload mass"));
  const parametersOf = () => app.study().loads[0]!.parameters;
  expect(parametersOf()).toMatchObject({ payloadMassMode: "material", value: expect.closeTo(7.85, 9) });
  choose("Payload material", "payload-aluminum-6061");
  expect(parametersOf().value).toBeCloseTo(2.7, 6);
  fireEvent.click(screen.getByRole("checkbox", { name: /^Type the mass/ }));
  expect(field("Payload mass").value).toBe("2.7");
  enter("Payload mass", "3 kg");
  expect(parametersOf()).toMatchObject({ payloadMassMode: "manual", value: 3 });
  fireEvent.click(screen.getByRole("checkbox", { name: /^Type the mass/ }));
  expect(parametersOf().value).toBeCloseTo(2.7, 6);
});

describe("temperatures", () => {
  const heated = (parameters: Record<string, unknown> = {}) => studyWith({ loads: [load("L1", "temperature", { value: 80, referenceTemperature: 20, units: "°C", ...parameters }, "s-body")] });

  test("a temperature load asks for both, in the project's unit, and they have to differ", () => {
    const app = open(heated());
    expect([field("Temperature").value, field("Stress-free temperature").value]).toEqual(["80", "20"]);
    expect(screen.queryByRole("group", { name: "Direction" })).toBeNull();
    expect(screen.getByText("Add a heat study to this project to use the temperatures it finds.")).toBeTruthy();
    // Freezing is a temperature, not a missing number.
    enter("Temperature", "0");
    expect(parameters(app).value).toBe(0);
    enter("Temperature", "20");
    expect(alerts()).toEqual([expect.stringMatching(/differs from the stress-free temperature/)]);
    expect(parameters(app).value).toBe(0);
    cleanup();
    open(heated(), { unitSystem: "US" });
    expect([field("Temperature").value, field("Stress-free temperature").value]).toEqual(["176", "68"]);
  });

  test("or takes them from a thermal study", () => {
    const app = open(heated(), { others: [{ ...studyWith({ type: "steady_state_thermal" }), id: "heat", name: "Heat flow" }] });
    choose("Temperature from", "heat");
    expect(parameters(app).sourceStudyId).toBe("heat");
    expect(app.status()).toBe("L1 takes its temperature from Heat flow.");
    expect(screen.queryByRole("textbox", { name: "Temperature" })).toBeNull();
    expect(field("Stress-free temperature").value).toBe("20");
    choose("Temperature from", "");
    expect(parameters(app)).not.toHaveProperty("sourceStudyId");
    cleanup();
    open(heated({ sourceStudyId: "gone" }));
    expect(select("Temperature from").selectedOptions[0]!.text).toBe("Deleted study");
  });

  test("a fixed temperature is typed in °F and stored in °C", () => {
    const app = showPart(studyWith({ type: "steady_state_thermal", constraints: [support("FS 1", "prescribed_temperature", { value: 100, units: "°C" })] }), { unitSystem: "US", openEntry: FS1 });
    expect(field("Temperature").value).toBe("212");
    enter("Temperature", "68");
    expect(app.entry(FS1)!.parameters.value).toBeCloseTo(20, 9);
  });

  test("convection has its coefficient and the temperature of the fluid in the project's units", () => {
    showPart(studyWith({ type: "steady_state_thermal", constraints: [support("FS 1", "convection", { coefficient: 25, ambientTemperature: 20, units: "W/(m²·K)" })] }), { unitSystem: "US", openEntry: FS1 });
    expect(field("Heat transfer coefficient").value).toMatch(/^4\.4/);
    expect(field("Fluid temperature").value).toBe("68");
  });
});

describe("a support", () => {
  const openSupport = (item: Parameters<typeof support>, options: Parameters<typeof showPart>[1] = {}) => showPart(studyWith({ constraints: [support(...item)] }), { openEntry: FS1, ...options });

  test("holds each axis or not, in the viewer's axes, and at least one", () => {
    // A sample stores its height axis as y; the viewer and the solver call it Z.
    const app = openSupport(["FS 1", "fixed", { components: ["y"] }], { displayModel: { ...part, id: "display-sample" } });
    const held = () => within(screen.getByRole("group", { name: "Held directions" })).getAllByRole("button").map((axis) => [axis.textContent, axis.getAttribute("aria-pressed"), axis.getAttribute("aria-disabled")]);
    expect(held()).toEqual([["X", "false", null], ["Y", "false", null], ["Z", "true", "true"]]);
    expect(screen.getByText("Holds Z. X and Y stay free.")).toBeTruthy();
    expect(screen.queryByText(/automated|browser/)).toBeNull();
    fireEvent.click(button("Z"));
    expect(app.steps()).toBe(0);
    fireEvent.click(button("X"));
    expect(app.entry(FS1)!.parameters.components).toEqual(["x", "y"]);
    fireEvent.click(button("Y"));
    // All three are the plain fixed support again.
    expect(app.entry(FS1)!.parameters).not.toHaveProperty("components");
    expect(app.steps()).toBe(2);
  });

  test("a displacement is typed in inches and stored in mm, along one axis", () => {
    const app = openSupport(["FS 1", "prescribed_displacement", { value: 2.54, units: "mm", component: "x" }], { unitSystem: "US" });
    expect([field("Displacement").value, select("Along").value]).toEqual(["0.1", "x"]);
    enter("Displacement", "0.5");
    choose("Along", "y");
    expect(app.entry(FS1)!.parameters).toMatchObject({ value: 12.7, component: "y" });
  });

  test("a symmetry support states how square to an axis its face has to be", () => {
    openSupport(["FS 1", "symmetry"]);
    expect(select("Type").value).toBe("symmetry");
    expect(screen.getByText(/along the global X, Y or Z axis, within 1°/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Held directions" })).toBeNull();
  });

  test("Enter goes on to the stiffness that is still missing, and stays when none is", () => {
    openSupport(["FS 1", "elastic_support", { units: "N/m^3" }]);
    field("Normal stiffness").focus();
    type("Normal stiffness", "5");
    fireEvent.keyDown(field("Normal stiffness"), { key: "Enter" });
    expect(document.activeElement).toBe(field("Tangential stiffness"));
    type("Tangential stiffness", "2");
    fireEvent.keyDown(field("Tangential stiffness"), { key: "Enter" });
    expect(document.activeElement).toBe(field("Tangential stiffness"));
  });

  test("an elastic one has both stiffnesses in the project's unit and says what it approximates", () => {
    const app = openSupport(["FS 1", "elastic_support", { normalStiffness: 5e7, tangentialStiffness: 2.5e7, units: "N/m^3" }]);
    expect([field("Normal stiffness").value, field("Tangential stiffness").value]).toEqual(["0.05", "0.025"]);
    expect(screen.getAllByText("N/mm³")).toHaveLength(2);
    expect(screen.getAllByText(/Winkler foundation/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/cannot lift off/).length).toBeGreaterThan(0);
    enter("Normal stiffness", "-1");
    expect(alerts()).toHaveLength(1);
    expect(app.steps()).toBe(0);
  });
});

test("its menu removes it, and on a phone the arrow goes back to the list", () => {
  onPhone();
  const app = open(studyWith({ loads: [force, load("L2", "force", down, "s-side")] }));
  fireEvent.click(button("Back to all loads"));
  expect(app.openEntry()).toBeNull();
  fireEvent.click(button(/^L1 · Force/));
  takeFrom("More for L1", "Remove L1");
  expect(app.study().loads.map(({ id }) => id)).toEqual(["L2"]);
  expect(app.openEntry()).toBeNull();
  expect(app.status()).toBe("L1 removed.");
});
