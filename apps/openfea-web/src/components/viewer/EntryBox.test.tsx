// @vitest-environment happy-dom
import { loadColumns } from "@openfea/study-core";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import type { EntryType } from "../../state/entryCommands";
import { patchSlice } from "../../state/workspaceState";
import { bore, field, FS1, L1, load, showPart, studyWith, support, top } from "../panels/boundary/testPart";

afterEach(cleanup);

const box = () => screen.queryByRole("group", { name: / on the part$/ });
const inBox = () => within(box()!);
const number = (name: string) => inBox().getByRole<HTMLInputElement>("textbox", { name });

/** A click on a face and on a type in its card. */
function fromCard(entryType: EntryType, face = top) {
  const app = showPart(studyWith(), { box: true });
  act(() => app.pick(face));
  act(() => app.entries.add(entryType, "box"));
  return app;
}

describe("the box at the arrow", () => {
  test("has the cursor after a type was chosen in the card, and says what the number means", () => {
    const app = fromCard("force");
    const force = number("L1 force");
    expect(document.activeElement).toBe(force);
    expect(force).toMatchObject({ value: "", placeholder: "1.5 kN" });
    expect(box()!.textContent).toContain("Type the force");
    fireEvent.change(force, { target: { value: "1.5 kN" } });
    expect(box()!.textContent).toContain("about 153 kg");
    expect(app.study().loads[0]!.parameters.value).toBeUndefined();
    fireEvent.blur(force);
    expect(app.study().loads[0]!.parameters.value).toBe(1500);
    // The form has the same field on the same value.
    expect([force.value, field("Force").value]).toEqual(["1500", "1500"]);
  });

  test("says the factor that the load has in the shown load case", () => {
    const app = fromCard("force");
    fireEvent.change(number("L1 force"), { target: { value: "1000" } });
    fireEvent.blur(number("L1 force"));
    expect(box()!.textContent).not.toMatch(/ in /);
    act(() => void app.documents.loadTable.add());
    const [, added] = loadColumns(app.study());
    act(() => app.store.update((state) => patchSlice(state, "viewer", { shownCaseId: added!.id })));
    expect(box()!.textContent).toContain("not in Case 2");
    act(() => void app.documents.loadTable.setFactor(added!.id, app.study().loads[0]!.id, -1.35));
    expect(box()!.textContent).toContain("× -1.35 in Case 2");
  });

  test("goes on to the next number with Enter", () => {
    const app = fromCard("elastic_support");
    expect(document.activeElement).toBe(number("ES 1 normal stiffness"));
    const enter = (text: string) => {
      fireEvent.change(document.activeElement!, { target: { value: text } });
      fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    };
    enter("1 N/mm3");
    expect(document.activeElement).toBe(number("ES 1 tangential stiffness"));
    // What was typed belonged to the number before.
    expect(box()!.textContent).toContain("Type the tangential stiffness");
    enter("2 N/mm3");
    expect(app.study().constraints[0]!.parameters).toMatchObject({ normalStiffness: 1e9, tangentialStiffness: 2e9 });
  });

  test("Escape in the empty number takes the entry back, and the box with it", () => {
    const app = fromCard("pressure");
    fireEvent.keyDown(number("L1 pressure"), { key: "Escape" });
    expect(app.study().loads).toEqual([]);
    expect(app.steps()).toBe(0);
    expect(box()).toBeNull();
  });

  test("leaves the cursor where it is when the entry was opened elsewhere, and goes when the form closes", () => {
    const app = showPart(studyWith({ loads: [load("L1", "pressure", { value: 2000, units: "kPa", direction: [0, 0, -1], directionMode: "Opposite normal" })] }), { openEntry: L1, box: true });
    expect(box()!.contains(document.activeElement)).toBe(false);
    expect(box()!.textContent).toMatch(/adds up to 2,000\sN/);
    fireEvent.change(inBox().getByRole("combobox", { name: "Direction" }), { target: { value: "Normal" } });
    expect(app.entry(L1)!.parameters.direction).toEqual([0, 0, 1]);
    act(() => app.selection.goToStep("mesh"));
    expect(box()).toBeNull();
  });

  test("shows typed components as they are, and leaves their numbers to the form", () => {
    showPart(studyWith({ loads: [load("L1", "force", { value: 5, units: "N", direction: [0.6, 0, -0.8], directionMode: "typed" })] }), { openEntry: L1, box: true });
    expect(inBox().getByRole("combobox", { name: "Direction" })).toHaveProperty("value", "typed");
    expect(inBox().queryByRole("textbox", { name: "X" })).toBeNull();
    expect(field("X")).toBeTruthy();
  });

  test("is not there for what has nothing to type", () => {
    for (const [type, face] of [["fixed", top], ["symmetry", top], ["bearing_load", bore]] as const) {
      fromCard(type, face);
      expect(Boolean(box()), type).toBe(type === "bearing_load");
      cleanup();
    }
    showPart(studyWith({ constraints: [support("FS 1", "fixed")] }), { openEntry: FS1, box: true });
    expect(box()).toBeNull();
  });
});
