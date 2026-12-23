// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import type { UnitSystem } from "../../unitDisplay";
import { JudgeField } from "./JudgeField";

afterEach(cleanup);

function show({ stored = 4, unitSystem = "SI" as UnitSystem } = {}) {
  const seen = { stored: [] as Array<number | undefined>, live: null as number | null };
  function Field() {
    const [storedMm, setStored] = useState(stored);
    const [live, setLive] = useState<number | null>(null);
    seen.live = live;
    return (
      <JudgeField
        mm={live ?? storedMm} storedMm={storedMm} usualMm={4} isLive={live !== null} unitSystem={unitSystem}
        onMove={setLive}
        onStore={(mm) => { seen.stored.push(mm); setLive(null); setStored(mm ?? 4); }}
      />
    );
  }
  render(<Field />);
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Judge the stress from" });
  return { seen, field, type: (text: string) => fireEvent.change(field, { target: { value: text } }), alert: () => screen.queryByRole("alert")?.textContent };
}

test("what is typed stands as typed, key by key, also through an empty field", () => {
  const { seen, field, type } = show();
  for (const text of ["", ".", ".3", "", "2"]) {
    type(text);
    expect(field.value).toBe(text);
  }
  expect(seen.live).toBe(2);
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.blur(field);
  expect(seen.stored).toEqual([2]);
});

test("another unit is taken as it reads, and written in when the field is left", () => {
  const { seen, field, type } = show();
  type("0.3 in");
  expect(field.value).toBe("0.3 in");
  expect(seen.live).toBeCloseTo(7.62, 9);
  fireEvent.blur(field);
  expect(seen.stored).toEqual([expect.closeTo(7.62, 9)]);
  expect(field.value).toBe("7.62");
});

test.each([["-5", "Enter a distance of 0 or more."], ["21", "The stress is kept up to 20 mm from it. Enter that or less."], ["abc", /number/i]])("%s moves nothing, says why and gives way to the stored distance", (text, reason) => {
  const { seen, field, type, alert } = show();
  type("9");
  type(text);
  expect(field.value).toBe(text);
  expect(seen.live).toBeNull();
  expect(alert()).toMatch(reason);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.blur(field);
  expect(seen.stored).toEqual([]);
  expect(field.value).toBe("4");
  expect(alert()).toBeUndefined();
});

test("an empty field means the usual distance, which it shows meanwhile", () => {
  const { seen, field, type } = show({ stored: 2 });
  type("");
  expect(field.placeholder).toBe("4");
  fireEvent.blur(field);
  expect(seen.stored).toEqual([undefined]);
  expect(field.value).toBe("4");
});
