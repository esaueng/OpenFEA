// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import type { StudyAnalysisType } from "@openfea/schema";
import { boundaryDefinition, LOAD_DEFINITIONS, missingQuantity, STUDY_TYPES } from "@openfea/study-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { kindOfType, type EntryType } from "../../../state/entryCommands";
import { entryTitle } from "./entryText";
import { button, enter, face, field, part, showPart, side, studyWith, top, type } from "./testPart";

beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Each number typed in a unit that is not the project's, and what is stored of it. */
const FOREIGN: Record<string, [string, number]> = {
  Force: ["1.5 kN", 1500], Preload: ["300 lbf", 1334.4664845782], Pressure: ["2 bar", 200], Traction: ["1 psi", 6.8947572932], "Payload mass": ["500 g", 0.5], "Force per volume": ["77 kN/m³", 77000],
  Displacement: ["2 cm", 20], "Normal stiffness": ["100 lbf/in³", 27144713.7526], "Tangential stiffness": ["1e7 N/m³", 1e7],
  Temperature: ["212 °F", 100], "Stress-free temperature": ["32 °F", 0], "Fluid temperature": ["50 °F", 10], "Heat transfer coefficient": ["1 BTU/(h·ft²·°F)", 5.678263341],
  "Inward heat flux": ["10 kW/m²", 10000], "Heat per volume": ["1 MW/m³", 1e6]
};

/** A hole of radius 5 mm along Z in a part drawn at a fifth of its size. */
const hole = face("hole", "Hole", [1e-17, 0, 0], { surfaceType: "cylindrical", surfaceAxis: [0, 0, 1], surfaceRadius: 1, surfaceLength: 4, interiorSurface: true, area: 200 * Math.PI });
const displayModel = { ...part, faces: [top, side, hole] };

const everyType = (Object.keys(STUDY_TYPES) as StudyAnalysisType[]).flatMap((analysis) => [...STUDY_TYPES[analysis].constraintTypes, ...STUDY_TYPES[analysis].loadTypes].map((entryType) => [analysis, entryType] as const));

/** This type of entry on a face that is picked first. An object to carry is picked by its body. */
function add(analysis: StudyAnalysisType, entryType: EntryType) {
  const kind = kindOfType(entryType);
  const app = showPart(studyWith({ type: analysis }, displayModel), { displayModel, step: kind === "load" ? "loads" : "supports" });
  const on = entryType === "bearing_load" ? hole : side;
  if (entryType === "gravity") app.selection.pickFace(side, [7, 8, 9], { id: "motor", label: "Motor", center: [7, 8, 9] });
  else app.pick(on);
  fireEvent.click(button(entryTitle(entryType)));
  const ref = app.openEntry()!;
  return { ...app, ref, on, name: () => screen.getByRole("group", { name: new RegExp(entryTitle(entryType)) }) };
}

describe.each(everyType)("in %s, %s", (analysis, entryType) => {
  const definition = boundaryDefinition(entryType);

  test("is made in one step, and each number it asks for is stored by leaving its field, in any unit", () => {
    const app = add(analysis, entryType);
    expect(app.steps()).toBe(1);
    expect(app.entry(app.ref)).toMatchObject({ type: entryType, parameters: { label: expect.any(String) } });
    if (definition.selection === "face" && entryType !== "gravity") expect(app.entry(app.ref)!.selectionRef).toBe(`s-${app.on.id}`);
    if (entryType in LOAD_DEFINITIONS && definition.controls.includes("direction")) expect(app.entry(app.ref)!.parameters.direction).toEqual(definition.alongFaceNormal ? [-1, 0, 0] : definition.acrossCylinder ? [0, -1, 0] : [0, 0, -1]);

    let steps = 1;
    for (const quantity of definition.quantities) {
      const [text, stored] = FOREIGN[quantity.label]!;
      type(quantity.label, text);
      expect(app.steps()).toBe(steps);
      // What the user does next, such as a click on another section, leaves the field.
      fireEvent.blur(field(quantity.label));
      steps += 1;
      expect(app.steps(), quantity.label).toBe(steps);
      expect(app.entry(app.ref)!.parameters[quantity.key]).toBeCloseTo(stored, 3);
    }
    expect(missingQuantity(app.entry(app.ref)!)).toBeUndefined();
    expect(screen.queryByRole("alert")).toBeNull();
    for (let step = 0; step < steps; step += 1) app.undo();
    expect(app.entry(app.ref)).toBeUndefined();
  });

  test("goes again by Escape while it asks for its number, and else closes", () => {
    const app = add(analysis, entryType);
    const missing = missingQuantity(app.entry(app.ref)!);
    fireEvent.keyDown(missing ? field(missing.label) : app.name(), { key: "Escape" });
    expect(app.openEntry()).toBeNull();
    expect(Boolean(app.entry(app.ref))).toBe(!missing);
    expect(app.steps()).toBe(missing ? 0 : 1);
  });

  test("opens and closes without a change of the document", () => {
    const app = add(analysis, entryType);
    for (const { label } of definition.quantities) enter(label, FOREIGN[label]![0]);
    app.selection.goToStep("model");
    const { document } = app.store.getState();
    app.selection.openEntry(app.ref.kind, app.ref.id);
    for (const input of screen.queryAllByRole("textbox")) {
      fireEvent.focus(input);
      fireEvent.blur(input);
    }
    fireEvent.keyDown(app.name(), { key: "Escape" });
    expect(app.openEntry()).toBeNull();
    expect(app.store.getState().document).toBe(document);
  });
});
