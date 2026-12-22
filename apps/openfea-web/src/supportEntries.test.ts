import { describe, expect, test } from "vitest";
import { CONSTRAINT_TYPES, ConstraintSchema } from "@openfea/schema";
import { CONSTRAINT_DEFINITIONS, parameterProblems } from "@openfea/study-core";
import { newSupport, supportBlocking } from "./supportEntries";

describe("newSupport", () => {
  test("every support type starts complete, with its own label and message", () => {
    for (const type of CONSTRAINT_TYPES) {
      const { constraint, message } = newSupport([], { type }, "selection-a");
      expect(ConstraintSchema.parse(constraint)).toEqual(constraint);
      expect(parameterProblems(CONSTRAINT_DEFINITIONS[type], constraint.parameters)).toEqual([]);
      expect(constraint.parameters.label).toBe(`${CONSTRAINT_DEFINITIONS[type].labelPrefix} 1`);
      expect(message.toLowerCase()).toBe(`${CONSTRAINT_DEFINITIONS[type].noun} added.`);
    }
  });

  test("keeps what the form asked for, and stores no component list when all three are held", () => {
    expect(newSupport([], { type: "fixed", components: ["x", "y", "z"] }, "a").constraint.parameters).toEqual({ label: "FS 1" });
    expect(newSupport([], { type: "fixed", components: ["z", "x"] }, "a").constraint.parameters).toEqual({ label: "FS 1", components: ["x", "z"] });
    expect(newSupport([], { type: "prescribed_displacement", value: 2, component: "y" }, "a").constraint.parameters).toEqual({ label: "PD 1", value: 2, component: "y", units: "mm" });
    expect(newSupport([], { type: "prescribed_temperature", value: 80 }, "a").constraint.parameters).toEqual({ label: "T 1", value: 80, units: "°C" });
  });

  test("numbers after the existing supports and counts each face once", () => {
    const first = newSupport([], { type: "fixed" }, "a").constraint;
    const { constraint, message } = newSupport([first], { type: "fixed" }, "a", ["b", "a", "b", "c"]);
    expect(constraint).toMatchObject({ parameters: { label: "FS 2" }, selectionRef: "a", selectionRefs: ["b", "c"] });
    expect(message).toBe("Fixed support added on 3 faces.");
    expect(first).not.toHaveProperty("selectionRefs");
  });
});

describe("supportBlocking", () => {
  const moved = newSupport([], { type: "prescribed_displacement", component: "x" }, "a", ["b"]).constraint;

  test("one face takes displacements along different axes, but not two along one", () => {
    expect(supportBlocking([moved], "a", { type: "prescribed_displacement", component: "y" })).toBeUndefined();
    expect(supportBlocking([moved], "a", { type: "prescribed_displacement", component: "x" })).toBe(moved);
    expect(supportBlocking([moved], "a", { type: "fixed" })).toBe(moved);
  });

  test("a face another support already covers as an extra face counts as taken", () => {
    expect(supportBlocking([moved], "b", { type: "fixed" })).toBe(moved);
    expect(supportBlocking([moved], "c", { type: "fixed" })).toBeUndefined();
  });
});
