// @vitest-environment happy-dom
import type { Load } from "@openfea/schema";
import { loadColumns } from "@openfea/study-core";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ONE_COLUMN_QUERY } from "../../hooks/useMediaQuery";
import type { EntryType } from "../../state/entryCommands";
import { patchSlice } from "../../state/workspaceState";
import { bore, field, FS1, L1, load, showPart, studyWith, support, top } from "../panels/boundary/testPart";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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
  test("has the cursor after a type was chosen in the card, and asks for the number until it is typed", () => {
    const app = fromCard("force");
    const force = number("L1 force");
    expect(document.activeElement).toBe(force);
    expect(force).toMatchObject({ value: "", placeholder: "1.5 kN" });
    expect(box()!.textContent).toContain("Type the force");
    fireEvent.change(force, { target: { value: "1.5 kN" } });
    expect(box()!.textContent).not.toContain("Type the force");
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
    act(() => app.selection.goToStep("mesh"));
    expect(box()).toBeNull();
  });

  test("has the number only, and leads to its form for the rest", () => {
    const app = showPart(studyWith({ loads: [load("L1", "force", { value: 5, units: "N", direction: [0.6, 0, -0.8], directionMode: "typed" })] }), { openEntry: L1, box: true });
    expect(inBox().getAllByRole("textbox")).toEqual([number("L1 force")]);
    expect(inBox().queryByRole("combobox")).toBeNull();
    expect(app.store.getState().settings.showsForm).toBe(false);
    fireEvent.click(inBox().getByRole("button", { name: "More of L1" }));
    expect(app.store.getState().settings.showsForm).toBe(true);
    expect(field("X")).toBeTruthy();
  });

  test("has the direction and what the size means where its form is under the part", () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === ONE_COLUMN_QUERY, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
    const app = showPart(studyWith({ loads: [load("L1", "force", { value: 1500, units: "N", direction: [0, 0, -1] })] }), { openEntry: L1, box: true });
    expect(box()!.textContent).toMatch(/153 kg/);
    expect(inBox().queryByRole("button", { name: "More of L1" })).toBeNull();
    fireEvent.change(inBox().getByRole("combobox"), { target: { value: "+X" } });
    expect(app.study().loads[0]!.parameters.direction).toEqual([1, 0, 0]);
  });

  describe("the size of a load", () => {
    const sized = (type: Load["type"] = "force", parameters: Record<string, unknown> = { value: 3400, units: "N", direction: [0, 0, -1] }) => showPart(studyWith({ loads: [load("L1", type, parameters)] }), { openEntry: L1, box: true });
    const key = (name: string, patch = {}) => fireEvent.keyDown(number("L1 force"), { key: name, ...patch });

    test("follows its pulled arrow here and in the form, and is stored as one step when it is let go", () => {
      const app = sized();
      const steps = app.steps();
      act(() => app.entries.startPull());
      act(() => app.entries.pull(L1, 1.5, false));
      act(() => app.entries.pull(L1, 1.51, false));
      expect([number("L1 force").value, field("Force").value]).toEqual(["5100", "5100"]);
      expect(screen.getByText(/^About 520\.1 kg\./)).toBeTruthy();
      expect(app.select.loadMarkers(app.store.getState())).toEqual([expect.objectContaining({ value: 5100, stretch: 1.5 })]);
      expect([app.study().loads[0]!.parameters.value, app.steps()]).toEqual([3400, steps]);
      act(() => app.entries.endPull(true));
      expect([app.study().loads[0]!.parameters.value, app.steps(), app.store.getState().viewer.pulled]).toEqual([5100, steps + 1, null]);
      expect(app.status()).toContain("L1 force set to 5,100 N");
      expect(app.select.loadMarkers(app.store.getState())[0]).not.toHaveProperty("stretch");
      act(() => app.undo());
      expect(app.study().loads[0]!.parameters.value).toBe(3400);
    });

    test("is as before when the pull is taken back, or ends where it began", () => {
      const app = sized();
      const before = app.study();
      act(() => app.entries.pull(L1, 2, false));
      act(() => app.entries.endPull(false));
      expect([app.study(), app.store.getState().viewer.pulled, number("L1 force").value]).toEqual([before, null, "3400"]);
      act(() => app.entries.pull(L1, 2, false));
      act(() => app.entries.pull(L1, 1, false));
      act(() => app.entries.endPull(true));
      expect(app.study()).toBe(before);
    });

    test("is pulled on from what was typed last", () => {
      const app = sized();
      fireEvent.change(number("L1 force"), { target: { value: "2 kN" } });
      act(() => app.entries.startPull());
      act(() => app.entries.pull(L1, 2, false));
      act(() => app.entries.endPull(true));
      expect(app.study().loads[0]!.parameters.value).toBe(4000);
    });

    test("says so when what was typed is no size, and is pulled from the size it has", () => {
      const app = sized();
      fireEvent.change(number("L1 force"), { target: { value: "abc" } });
      act(() => app.entries.startPull());
      expect(app.status()).toContain("What you typed was not taken.");
      act(() => app.entries.pull(L1, 2, false));
      act(() => app.entries.endPull(true));
      expect(app.study().loads[0]!.parameters.value).toBe(6800);
    });

    test("is pulled from what was typed after a step, while the key of the step is still held", () => {
      const app = sized();
      key("ArrowUp");
      fireEvent.change(number("L1 force"), { target: { value: "2 kN" } });
      act(() => app.entries.startPull());
      expect(app.study().loads[0]!.parameters.value).toBe(2000);
      act(() => app.entries.pull(L1, 2, false));
      act(() => app.entries.endPull(true));
      expect(app.study().loads[0]!.parameters.value).toBe(4000);
    });

    test("leaves the keys out while its arrow is held, and stores what they had stepped to before", () => {
      const app = sized();
      const steps = app.steps();
      key("ArrowUp");
      act(() => app.entries.startPull());
      expect([app.study().loads[0]!.parameters.value, app.steps()]).toEqual([3500, steps + 1]);
      act(() => app.entries.pull(L1, 2, false));
      key("ArrowUp");
      fireEvent.keyUp(number("L1 force"), { key: "ArrowUp" });
      expect([number("L1 force").value, app.study().loads[0]!.parameters.value]).toEqual(["7000", 3500]);
      act(() => app.entries.endPull(false));
      expect([app.study().loads[0]!.parameters.value, app.steps()]).toEqual([3500, steps + 1]);
      key("ArrowUp");
      fireEvent.keyUp(number("L1 force"), { key: "ArrowUp" });
      expect(app.study().loads[0]!.parameters.value).toBe(3600);
    });

    test("steps with the arrow keys while they are held, in the unit on screen", () => {
      const app = sized();
      const steps = app.steps();
      for (let times = 0; times < 3; times += 1) key("ArrowUp");
      expect([number("L1 force").value, app.study().loads[0]!.parameters.value]).toEqual(["3700", 3400]);
      fireEvent.keyUp(number("L1 force"), { key: "ArrowUp" });
      expect([app.study().loads[0]!.parameters.value, app.steps()]).toEqual([3700, steps + 1]);
      key("ArrowDown", { shiftKey: true });
      expect(number("L1 force").value).toBe("3690");
      // Escape gives up the step, and the form stays open.
      key("Escape");
      fireEvent.keyUp(number("L1 force"), { key: "ArrowDown" });
      expect([number("L1 force").value, app.openEntry()]).toEqual(["3700", L1]);
      key("PageUp");
      fireEvent.blur(number("L1 force"));
      expect(app.study().loads[0]!.parameters.value).toBe(4700);
    });

    test("leaves the arrow keys to text that is being typed, and to a load without a size", () => {
      const app = sized();
      fireEvent.change(number("L1 force"), { target: { value: "35" } });
      key("ArrowUp");
      expect([number("L1 force").value, app.store.getState().viewer.pulled]).toEqual(["35", null]);
      cleanup();
      const empty = sized("force", { units: "N", direction: [0, 0, -1] });
      key("ArrowUp");
      expect([empty.store.getState().viewer.pulled, empty.select.pulledLoadId(empty.store.getState())]).toEqual([null, null]);
    });

    test("can be pulled for what pushes or weighs, not for a temperature", () => {
      const pulledId = (type: Load["type"], parameters: Record<string, unknown>) => {
        const app = sized(type, parameters);
        const id = app.select.pulledLoadId(app.store.getState());
        cleanup();
        return id;
      };
      expect(pulledId("pressure", { value: 2000, units: "kPa", direction: [0, 0, -1] })).toBe("L1");
      expect(pulledId("temperature", { value: 80, units: "°C" })).toBeNull();
    });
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
