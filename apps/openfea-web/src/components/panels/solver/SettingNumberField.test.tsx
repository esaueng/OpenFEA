// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { acceptedNumber, limitsMessage, refusedNumberMessage } from "./numberSetting";
import { SettingNumberField } from "./SettingNumberField";

afterEach(cleanup);

type FieldProps = Parameters<typeof SettingNumberField>[0];

function field(patch: Partial<FieldProps> = {}) {
  const onCommit = vi.fn<FieldProps["onCommit"]>();
  const props: FieldProps = { label: "Time step", helpId: "dynamicTimeStep", unit: "s", value: 0.005, limits: { lower: { value: 0.0001 }, upper: { value: 1, because: "A run lasts at least one time step." } }, step: 0.0001, onCommit, ...patch };
  const view = render(<SettingNumberField {...props} />);
  const input = screen.getByRole<HTMLInputElement>("spinbutton");
  return { input, onCommit, rerender: (next: Partial<FieldProps>) => view.rerender(<SettingNumberField {...props} {...next} />) };
}

const type = (input: HTMLInputElement, value: string) => fireEvent.change(input, { target: { value } });

describe("a solver number", () => {
  test("is stored once, on leaving the field or pressing Enter, not at every digit", () => {
    const { input, onCommit } = field();
    type(input, "0.0");
    type(input, "0.00");
    type(input, "0.002");
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onCommit.mock.calls).toEqual([[0.002]]);
    type(input, "0.003");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCommit.mock.calls).toEqual([[0.002], [0.003]]);
  });

  test("brings up digits alone on a phone only where no unit can be typed", () => {
    expect(field().input.getAttribute("inputmode")).toBeNull();
    cleanup();
    expect(field({ unit: undefined }).input.getAttribute("inputmode")).toBe("decimal");
    cleanup();
    expect(field({ unit: undefined, integer: true }).input.getAttribute("inputmode")).toBe("numeric");
  });

  test("is stored before Ctrl+S saves the project", () => {
    const { input, onCommit } = field();
    type(input, "0.002");
    fireEvent.keyDown(input, { key: "s", ctrlKey: true });
    expect(onCommit).toHaveBeenCalledWith(0.002);
  });

  test("that is not allowed stays on screen with the reason and the way back", () => {
    const { input, onCommit } = field();
    type(input, "2");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.value).toBe("2");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Enter a number from 0.0001 to 1 s. A run lasts at least one time step. Or press Esc to go back to 0.005 s.");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
    type(input, "0.5");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("that was refused is stored once another setting makes it fit", () => {
    const { input, onCommit, rerender } = field();
    type(input, "0.00005");
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    rerender({ limits: { lower: { value: 0.00001 } } });
    expect(onCommit.mock.calls).toEqual([[0.00005]]);
  });

  test("returns to the stored value on Escape and when it changes elsewhere", () => {
    const { input, onCommit, rerender } = field();
    type(input, "7");
    fireEvent.blur(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("0.005");
    expect(screen.queryByRole("alert")).toBeNull();
    type(input, "7");
    fireEvent.blur(input);
    rerender({ value: 0.001 });
    expect(input.value).toBe("0.001");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
  });

  test("is converted from the unit that was typed with it, which shows before it is stored", () => {
    // A number box of the browser dropped the unit, so "5 ms" was stored as 5 s.
    const { input, onCommit } = field({ limits: { upper: { value: 10 } } });
    type(input, "2 ms");
    expect(input.nextElementSibling!.textContent).toBe("= 0.002 s");
    fireEvent.blur(input);
    expect(onCommit.mock.calls).toEqual([[0.002]]);
  });

  test.each([
    { patch: {}, typed: "5 mm", reason: "mm measures length, which does not fit here. Use s." },
    { patch: { label: "Load steps", unit: undefined, integer: true, value: 25, limits: {} }, typed: "5 ms", reason: "ms measures time, which does not fit here. Use a number without a unit." },
    { patch: {}, typed: "fast", reason: "Start with a number, for example 12." }
  ])("with a unit that does not fit is not stored without it ($typed)", ({ patch, typed, reason }) => {
    const { input, onCommit } = field(patch);
    type(input, typed);
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.value).toBe(typed);
    expect(screen.getByRole("alert").textContent).toContain(reason);
  });

  test("is stepped by the arrow keys within its limits, as in a number box", () => {
    const { input, onCommit } = field({ label: "Number of modes", unit: undefined, integer: true, value: 29, limits: { lower: { value: 1 }, upper: { value: 30 } }, step: 1 });
    expect([input.getAttribute("aria-valuemin"), input.getAttribute("aria-valuemax"), input.getAttribute("aria-valuenow")]).toEqual(["1", "30", "29"]);
    for (const shown of ["30", "30"]) {
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(input.value).toBe(shown);
    }
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.blur(input);
    expect(onCommit.mock.calls).toEqual([[28]]);
  });

  test("of the view alone takes effect at every number typed, and keeps the last one while the text is none", () => {
    const { input, onCommit, rerender } = field({ label: "Infill density", unit: "%", value: 100, limits: { lower: { value: 1 }, upper: { value: 100 } }, step: 1, viewOnly: true });
    onCommit.mockImplementation((value) => rerender({ value }));
    type(input, "4");
    type(input, "40.");
    expect(onCommit.mock.calls).toEqual([[4], [40]]);
    expect(input.value).toBe("40.");
    type(input, "40 mm");
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert").textContent).toBe("mm measures length, which does not fit here. Use %. Or press Esc to go back to 40 %.");
  });

  test("can be left to the solver by emptying the field, where the solver has a value of its own", () => {
    const { input, onCommit } = field({ label: "Load steps", unit: undefined, integer: true, value: 25, automatic: 10, limits: { lower: { value: 1 }, upper: { value: 200 } } });
    expect(input.placeholder).toBe("Automatic (10)");
    type(input, "");
    fireEvent.blur(input);
    expect(onCommit.mock.calls).toEqual([[undefined]]);
  });

  test("cannot be emptied otherwise", () => {
    const { input, onCommit } = field();
    type(input, "");
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Or press Esc to go back to 0.005 s.");
  });
});

describe("limits in words", () => {
  test("name the range that is allowed", () => {
    expect(limitsMessage({ lower: { value: 1 }, upper: { value: 30 } }, undefined, true)).toBe("Enter a whole number from 1 to 30.");
    expect(limitsMessage({ lower: { value: 0, exclusive: true }, upper: { value: 1, exclusive: true } })).toBe("Enter a number above 0 and below 1.");
    expect(limitsMessage({ lower: { value: 0.005 } }, "s")).toBe("Enter a number of at least 0.005 s.");
  });

  test("give the reason only for the limit that was broken", () => {
    const limits = { lower: { value: 0 }, upper: { value: 500, exclusive: true as const, because: "It must stay below the highest frequency." } };
    expect(refusedNumberMessage("600", limits, "Hz")).toContain("It must stay below the highest frequency.");
    expect(refusedNumberMessage("500", limits, "Hz")).toContain("It must stay below the highest frequency.");
    expect(refusedNumberMessage("-1", limits, "Hz")).not.toContain("It must stay below");
  });

  test("decide what is accepted", () => {
    expect(acceptedNumber("6.5", {}, true)).toBeNull();
    expect(acceptedNumber("6", {}, true)).toBe(6);
    expect(acceptedNumber("", {})).toBeNull();
    expect(acceptedNumber("1e400", {})).toBeNull();
    expect(acceptedNumber("0", { lower: { value: 0, exclusive: true } })).toBeNull();
    expect(acceptedNumber("0", { lower: { value: 0 } })).toBe(0);
  });
});
