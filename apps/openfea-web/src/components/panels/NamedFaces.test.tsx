// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { COARSE_POINTER_QUERY } from "../../hooks/useMediaQuery";
import { bore, button, field, showPart, studyWith, support, type } from "./boundary/testPart";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const named = (id: string, name: string, faceIds: string[]) => ({ id, name, entityType: "face" as const, geometryRefs: faceIds.map((entityId) => ({ bodyId: "body", entityType: "face" as const, entityId, label: entityId })), fingerprint: `faceset:v1:${JSON.stringify(faceIds)}` });
const [used, spare] = [named("selection-named-used", "Bolt holes", ["top", "side"]), named("selection-named-spare", "Spare", ["side"])];
const show = (names = [used, spare]) => showPart(studyWith({ namedSelections: [...studyWith().namedSelections, ...names], constraints: names.length ? [support("FS 1", "fixed", {}, used.id)] : [] }), { step: "model" });
const section = () => within(screen.getByRole("region", { name: "Named faces" }));
const escape = (element: Element) => fireEvent.keyDown(element, { key: "Escape" });

describe("the faces that have a name", () => {
  test("are listed with their count and what uses them, but not the selection each face has by itself", () => {
    show();
    expect(section().getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual(["Bolt holes2 faces · used by Support FS 1", "Spare1 face · not used"]);
    expect(section().getAllByRole("button").map((item) => item.getAttribute("aria-label") ?? item.textContent)).toEqual([
      "Bolt holes2 faces · used by Support FS 1", "Rename Bolt holes", "Delete the name Bolt holes",
      "Spare1 face · not used", "Rename Spare", "Delete the name Spare"
    ]);
    cleanup();
    show([]);
    expect(section().getByText(/^None yet\. Click a face, or several with Ctrl or Cmd, and choose Name this face/)).toBeTruthy();
  });

  test("with a finger are named without Ctrl", () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === COARSE_POINTER_QUERY, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
    show([]);
    expect(section().getByText(/^None yet\. Tap a face\./).textContent).not.toContain("Ctrl");
  });

  test("are marked in the view by a click, and are what the next support or load acts on", () => {
    const app = show();
    const pick = () => button(/^Bolt holes/);
    expect(pick().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(pick());
    expect(pick().getAttribute("aria-pressed")).toBe("true");
    expect(app.select.workingFaceIds(app.store.getState())).toEqual(["top", "side"]);
    expect(app.status()).toContain("Bolt holes");
    act(() => app.pick(bore));
    expect(pick().getAttribute("aria-pressed")).toBe("false");
  });

  test("stay marked on the way to the loads, where the next one acts on the name", () => {
    const app = show();
    fireEvent.click(button(/^Bolt holes/));
    act(() => app.selection.goToStep("loads"));
    fireEvent.click(button("Force"));
    expect(app.study().loads).toMatchObject([{ selectionRef: used.id }]);
    expect(app.study().loads[0]).not.toHaveProperty("selectionRefs");
  });

  test("get another name in place, stored when the field is left or by Enter", async () => {
    const app = show();
    const nameOf = () => app.study().namedSelections.find(({ id }) => id === spare.id)!.name;
    fireEvent.click(button("Rename Spare"));
    const input = field("New name for Spare");
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("Spare");
    type("New name for Spare", "Lid");
    expect(nameOf()).toBe("Spare");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(nameOf()).toBe("Lid");
    await waitFor(() => expect(document.activeElement).toBe(button(/^Lid/)));
    fireEvent.click(button("Rename Lid"));
    type("New name for Lid", "Cover");
    fireEvent.blur(field("New name for Lid"));
    expect(nameOf()).toBe("Cover");
    expect(app.steps()).toBe(2);
    act(() => app.undo());
    expect(nameOf()).toBe("Lid");
  });

  test("keep their name where the new one is refused, given up, or the same", () => {
    const app = show();
    fireEvent.click(button("Rename Spare"));
    const input = field("New name for Spare");
    type("New name for Spare", "bolt holes");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(section().getByRole("alert").textContent).toBeTruthy();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    escape(input);
    expect(screen.queryByRole("textbox", { name: /^New name/ })).toBeNull();
    fireEvent.click(button("Rename Spare"));
    fireEvent.keyDown(field("New name for Spare"), { key: "Enter" });
    expect(app.steps()).toBe(0);
    expect(app.study().namedSelections.at(-1)!.name).toBe("Spare");
  });

  test("lose it only when nothing uses it, and the reason is said", () => {
    const app = show();
    const remove = button("Delete the name Bolt holes");
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(remove.title).toBe("Used by Support FS 1. Remove or move those first.");
    fireEvent.click(remove);
    expect(app.study().namedSelections).toContainEqual(used);
    expect(app.status()).toContain("Support FS 1");
    fireEvent.click(button("Delete the name Spare"));
    expect(app.study().namedSelections.map(({ name }) => name)).not.toContain("Spare");
    expect(app.steps()).toBe(1);
  });
});
