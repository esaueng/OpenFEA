// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { runtimeFor, sampleWorkspace } from "../../state/testSupport";
import { StoredQuantityField, StoredVectorField } from "./StoredField";
import { OpenEditsContext } from "./useOpenEdit";

afterEach(cleanup);

type FieldProps = Parameters<typeof StoredQuantityField>[0];

const state = await sampleWorkspace();

function show(patch: Partial<FieldProps> = {}) {
  const { edits } = runtimeFor(state);
  const onStore = vi.fn<FieldProps["onStore"]>();
  const props: FieldProps = { name: "Force", kind: "force", value: 500, unitSystem: "SI", example: "1.5 kN", onStore, ...patch };
  const field = (next: Partial<FieldProps> = {}) => <OpenEditsContext value={edits}><StoredQuantityField {...props} {...next} /></OpenEditsContext>;
  const { rerender } = render(field());
  return { edits, onStore, stored: (value: number | undefined) => rerender(field({ value })) };
}

const input = (name = "Force") => screen.getByRole<HTMLInputElement>("textbox", { name });
const type = (text: string, name?: string) => fireEvent.change(input(name), { target: { value: text } });
const reason = () => screen.queryByRole("alert")?.textContent;

describe("a number that is stored when its field is left", () => {
  test.each([
    ["leaving it", () => fireEvent.blur(input())],
    ["Enter", () => fireEvent.keyDown(input(), { key: "Enter" })]
  ])("is stored once by %s, in any unit that fits", (_way, finish) => {
    const { edits, onStore, stored } = show();
    for (const text of ["1", "1.5", "1.5 k", "1.5 kN"]) type(text);
    expect(onStore).not.toHaveBeenCalled();
    expect(screen.getByText("= 1500 N")).toBeTruthy();
    finish();
    expect(onStore.mock.calls).toEqual([[1500]]);
    expect(edits.any()).toBe(false);
    stored(1500);
    expect(input().value).toBe("1500");
    fireEvent.blur(input());
    expect(onStore).toHaveBeenCalledTimes(1);
  });

  test.each([["1.5 kN", [[1500]], undefined], ["2 mm", [], "mm measures length"]])("waits with %s until a pressed button had its click, for that may move or go when it is stored", async (text, storedValues, why) => {
    const { edits, onStore } = show();
    const button = document.body.appendChild(document.createElement("button"));
    const seen: unknown[] = [];
    button.addEventListener("click", () => seen.push([onStore.mock.calls.length, reason(), edits.any()]));
    type(text);
    fireEvent.mouseDown(button);
    fireEvent.blur(input());
    fireEvent.mouseUp(button);
    fireEvent.click(button);
    // Nothing moved yet, and what the button does can take the text.
    expect(seen).toEqual([[0, undefined, true]]);
    await act(() => new Promise((done) => setTimeout(done)));
    expect(onStore.mock.calls).toEqual(storedValues);
    if (why) expect(reason()).toContain(why);
    button.remove();
  });

  test("a value that only looks different is no change", () => {
    // 100 lbf is 444.8221615260501 N, which the field shows with six digits.
    const { edits, onStore } = show({ value: 444.8221615260501 });
    expect(input().value).toBe("444.822");
    for (const text of ["444.822", "444.8220", "0.444822 kN", " 444.822 "]) {
      type(text);
      expect(edits.any(), text).toBe(false);
      fireEvent.blur(input());
    }
    expect(onStore).not.toHaveBeenCalled();
    expect(input().value).toBe("444.822");
  });

  test("one that is not there yet shows an example and is no fault until it is typed", () => {
    const { edits, onStore } = show({ value: undefined });
    expect([input().value, input().placeholder]).toEqual(["", "1.5 kN"]);
    fireEvent.blur(input());
    expect(reason()).toBeUndefined();
    type("heavy");
    fireEvent.blur(input());
    expect(reason()).toBe("Type a force, such as 1.5 kN.");
    expect(input().value).toBe("heavy");
    expect(edits.commit()).toBe(false);
    type("");
    fireEvent.blur(input());
    expect(edits.any()).toBe(false);
    expect(onStore).not.toHaveBeenCalled();
  });

  test("text that cannot be used stays with its reason, and the stored value stays", () => {
    const { onStore } = show({ check: (value) => (value > 0 ? null : "Type a force above zero.") });
    type("5 mm");
    expect(reason()).toBeUndefined();
    fireEvent.blur(input());
    expect(reason()).toBe("mm measures length, which does not fit here. Use N or lbf.");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    type("-5");
    fireEvent.blur(input());
    expect(reason()).toBe("Type a force above zero.");
    type("");
    fireEvent.blur(input());
    expect(reason()).toBe("Type a force, such as 1.5 kN.");
    expect(onStore).not.toHaveBeenCalled();
    type("7");
    expect(reason()).toBeUndefined();
    fireEvent.blur(input());
    expect(onStore.mock.calls).toEqual([[7]]);
  });

  test("an emptied field takes the value away only where there may be none", () => {
    const { onStore } = show({ optional: true });
    type("");
    fireEvent.blur(input());
    expect(onStore.mock.calls).toEqual([[undefined]]);
  });

  test("Escape takes the typed text back, and only then goes on to the form around it", () => {
    const { onStore } = show();
    const outside = vi.fn();
    const keys = (event: KeyboardEvent) => { if (event.key === "Escape") outside(); };
    document.body.addEventListener("keydown", keys);
    type("7");
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(input().value).toBe("500");
    expect(outside).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(outside).toHaveBeenCalledOnce();
    fireEvent.blur(input());
    expect(onStore).not.toHaveBeenCalled();
    document.body.removeEventListener("keydown", keys);
  });

  test("text typed back to what is stored leaves nothing to take back, so undo is the project's", () => {
    show();
    const isStored = () => input().closest("[data-stored]") !== null;
    expect(isStored()).toBe(true);
    type("5000");
    expect(isStored()).toBe(false);
    type("500");
    expect(isStored()).toBe(true);
  });

  test("a value that changes elsewhere, as by undo, takes the place of the typed text", () => {
    const { onStore, stored } = show();
    type("7");
    stored(200);
    expect(input().value).toBe("200");
    fireEvent.blur(input());
    expect(onStore).not.toHaveBeenCalled();
  });

  test("says what the text comes to while it is typed", () => {
    const onTyped = vi.fn();
    show({ onTyped });
    type("2 kN");
    type("2 kNx");
    type("");
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(onTyped.mock.calls).toEqual([[2000], [Number.NaN], [undefined], [null]]);
  });

  test("the cursor is put into it once, with its text selected", () => {
    const onCursorTaken = vi.fn();
    show({ takesCursor: true, onCursorTaken });
    expect(document.activeElement).toBe(input());
    expect([input().selectionStart, input().selectionEnd]).toEqual([0, 3]);
    expect(onCursorTaken).toHaveBeenCalledOnce();
  });
});

describe("X, Y and Z", () => {
  function vector(value: [number, number, number], round?: (component: number) => number) {
    const onStore = vi.fn();
    render(<StoredVectorField name="Point" kind="length" value={value} round={round} unitSystem="SI" onStore={onStore} />);
    return onStore;
  }

  test("are stored together when the last of them is left", () => {
    const onStore = vector([1, 2, 3]);
    act(() => input("X").focus());
    type("10", "X");
    fireEvent.blur(input("X"), { relatedTarget: input("Y") });
    type("2 cm", "Y");
    expect(onStore).not.toHaveBeenCalled();
    fireEvent.blur(input("Y"), { relatedTarget: document.body });
    expect(onStore.mock.calls).toEqual([[[10, 20, 3]]]);
  });

  test("keep the exact value of a component that was not typed", () => {
    const onStore = vector([1.23456789, 2, 3], (component) => Number(component.toFixed(2)));
    expect(input("X").value).toBe("1.23");
    type("1.230", "X");
    fireEvent.blur(input("X"));
    expect(onStore).not.toHaveBeenCalled();
    type("5", "Z");
    fireEvent.blur(input("Z"));
    expect(onStore.mock.calls).toEqual([[[1.23456789, 2, 5]]]);
  });
});
