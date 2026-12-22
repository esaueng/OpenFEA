// @vitest-environment happy-dom

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { UnitKind } from "@openfea/units";
import type { UnitSystem } from "../../unitDisplay";
import { QuantityField } from "./QuantityField";

afterEach(cleanup);

function Field({ kind, initial, unitSystem = "SI", error, onStored }: { kind: UnitKind; initial: number; unitSystem?: UnitSystem; error?: string; onStored?: (value: number) => void }) {
  const [value, setValue] = useState(initial);
  return <QuantityField label="Size" kind={kind} value={value} unitSystem={unitSystem} error={error} onChange={(next) => { setValue(next); onStored?.(next); }} />;
}

const input = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Size" });
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });

describe("QuantityField", () => {
  test("a number alone is in the field's own unit", () => {
    const onStored = vi.fn();
    render(<Field kind="force" initial={500} unitSystem="US" onStored={onStored} />);
    expect(input().value).toBe("112.404");
    type("2");
    expect(onStored).toHaveBeenLastCalledWith(8.896443230521);
    expect(screen.getByText("lbf")).toBeTruthy();
    fireEvent.blur(input());
    expect(input().value).toBe("2");
  });

  test("a value with another unit is converted, shown while typing and written in on leaving", () => {
    const onStored = vi.fn();
    render(<Field kind="force" initial={500} onStored={onStored} />);
    type("5 kN");
    expect(onStored).toHaveBeenLastCalledWith(5000);
    expect(input().value).toBe("5 kN");
    expect(screen.getByText("= 5000 N")).toBeTruthy();
    fireEvent.blur(input());
    expect(input().value).toBe("5000");
    expect(screen.getByText("N")).toBeTruthy();
  });

  test("a unit of another dimension is an error in words, and no value goes out", () => {
    const onStored = vi.fn();
    render(<Field kind="length" initial={3} onStored={onStored} error="Enter a size." />);
    type("5 kN");
    expect(onStored).toHaveBeenLastCalledWith(Number.NaN);
    expect(screen.getByRole("alert").textContent).toBe("kN measures force, which does not fit here. Use mm or in.");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    // The text stays, so it can be corrected.
    fireEvent.blur(input());
    expect(input().value).toBe("5 kN");
    type("5 in");
    expect(onStored).toHaveBeenLastCalledWith(127);
  });

  test("text that cannot be read stays with its error when the project's units change", () => {
    // The field went blank, while the form still asked to correct the text in it.
    const { rerender } = render(<Field kind="length" initial={3} />);
    type("5 kN");
    rerender(<Field kind="length" initial={3} unitSystem="US" />);
    expect(input().value).toBe("5 kN");
    expect(screen.getByRole("alert").textContent).toContain("kN measures force");
    type("2");
    rerender(<Field kind="length" initial={3} />);
    expect(input().value).toBe("50.8");
  });

  test("an empty field gives the form's own error, described to assistive technology", () => {
    render(<Field kind="length" initial={3} error="Enter a size." />);
    type("");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Enter a size.");
    expect(input().getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
  });
});
