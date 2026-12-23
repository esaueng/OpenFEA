// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { createOpenEdits } from "../../state/openEdits";
import { createWorkspaceStore, initialWorkspaceState } from "../../state/workspaceState";
import type { UnitSystem } from "../../unitDisplay";
import { OpenEditsContext } from "../panels/useOpenEdit";
import { JudgeField } from "./JudgeField";

afterEach(cleanup);

function show({ stored = 4, unitSystem = "SI" as UnitSystem } = {}) {
  const seen = { stored: [] as Array<number | undefined>, live: null as number | null };
  const edits = createOpenEdits({ store: createWorkspaceStore(initialWorkspaceState({})) });
  let drag: (mm: number) => void;
  function Field() {
    const [storedMm, setStored] = useState(stored);
    const [live, setLive] = useState<number | null>(null);
    seen.live = live;
    drag = setLive;
    return (
      <OpenEditsContext value={edits}>
        <JudgeField
          mm={live ?? storedMm} storedMm={storedMm} usualMm={4} unitSystem={unitSystem}
          onMove={setLive}
          onStore={(mm) => { seen.stored.push(mm); setLive(null); setStored(mm ?? 4); }}
        />
      </OpenEditsContext>
    );
  }
  render(<Field />);
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Judge the stress from" });
  return { seen, field, edits, dragTo: (mm: number) => drag(mm), type: (text: string) => fireEvent.change(field, { target: { value: text } }), alert: () => screen.queryByRole("alert")?.textContent };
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

test.each([["-5", "Type a distance of 0 or more."], ["21", "The stress is kept up to 20 mm from it. Type that or less."], ["abc", "Type a distance, such as 4 mm."]])("%s moves nothing, stays with its reason and holds a run back until Escape takes it back", (text, reason) => {
  const { seen, field, edits, type, alert } = show();
  type("9");
  type(text);
  expect(field.value).toBe(text);
  expect(seen.live).toBeNull();
  fireEvent.blur(field);
  expect(seen.stored).toEqual([]);
  expect(field.value).toBe(text);
  expect(alert()).toBe(reason);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  act(() => expect(edits.commit()).toBe(false));
  fireEvent.keyDown(field, { key: "Escape" });
  expect(field.value).toBe("4");
  expect(alert()).toBeUndefined();
  expect(edits.commit()).toBe(true);
  expect(seen.stored).toEqual([]);
});

test("a run stores a distance that is still being typed, once", () => {
  const { seen, field, edits, type } = show();
  type("6");
  act(() => void edits.commit());
  fireEvent.blur(field);
  expect(seen.stored).toEqual([6]);
});

test("an empty field means the usual distance, which it shows meanwhile", () => {
  const { seen, field, type } = show({ stored: 2 });
  type("");
  expect(field.placeholder).toBe("4");
  fireEvent.blur(field);
  expect(seen.stored).toEqual([undefined]);
  expect(field.value).toBe("4");
});

test("the field follows a line that is dragged", async () => {
  const { field, dragTo, seen } = show();
  dragTo(7);
  expect((await screen.findByDisplayValue("7"))).toBe(field);
  expect(seen.stored).toEqual([]);
});
