import { describe, expect, test } from "vitest";
import { CONSTRAINT_TYPES, ConstraintSchema } from "@openfea/schema";
import { CONSTRAINT_DEFINITIONS, parameterProblems } from "@openfea/study-core";
import { newSupport, supportOnFaces, type SupportOptions } from "./supportEntries";

describe("newSupport", () => {
  test("every support type starts complete but for the number that only the user knows, with its own label and message", () => {
    for (const type of CONSTRAINT_TYPES) {
      const { constraint, message } = newSupport([], { type }, "selection-a");
      expect(ConstraintSchema.parse(constraint)).toEqual(constraint);
      const typed = { ...constraint.parameters, ...Object.fromEntries(CONSTRAINT_DEFINITIONS[type].quantities.filter(({ defaultValue }) => defaultValue === undefined).map(({ key }) => [key, 50])) };
      expect(parameterProblems(CONSTRAINT_DEFINITIONS[type], typed)).toEqual([]);
      expect(constraint.parameters.label).toBe(`${CONSTRAINT_DEFINITIONS[type].labelPrefix} 1`);
      expect(message).toBe(`${String(constraint.parameters.label)} ${CONSTRAINT_DEFINITIONS[type].noun} added.`);
    }
  });

  test("keeps what it was asked for", () => {
    expect(newSupport([], { type: "prescribed_displacement", value: 2, component: "y" }, "a").constraint.parameters).toEqual({ label: "PD 1", value: 2, component: "y", units: "mm" });
    expect(newSupport([], { type: "prescribed_temperature", value: 80 }, "a").constraint.parameters).toEqual({ label: "T 1", value: 80, units: "°C" });
  });

  test("numbers after the existing supports and counts each face once", () => {
    const first = newSupport([], { type: "fixed" }, "a").constraint;
    const { constraint, message } = newSupport([first], { type: "fixed" }, "a", ["b", "a", "b", "c"]);
    expect(constraint).toMatchObject({ parameters: { label: "FS 2" }, selectionRef: "a", selectionRefs: ["b", "c"] });
    expect(message).toBe("FS 2 fixed support added on 3 faces.");
    expect(first).not.toHaveProperty("selectionRefs");
  });
});

describe("supportOnFaces", () => {
  const moved = newSupport([], { type: "prescribed_displacement", component: "x" }, "a", ["b"]).constraint;
  const name = (id: string, ...faces: string[]) => ({ id, name: id, entityType: "face" as const, geometryRefs: faces.map((entityId) => ({ bodyId: "body", entityType: "face" as const, entityId, label: entityId })), fingerprint: id });
  const namedSelections = [name("a", "a"), name("b", "b"), name("group", "a", "d")];
  const on = (faceId: string, options: SupportOptions, exceptId?: string) => supportOnFaces({ constraints: [moved], namedSelections }, [faceId], options, exceptId);

  test("one face takes displacements along different axes, but not two along one", () => {
    expect(on("a", { type: "prescribed_displacement", component: "y" })).toBeUndefined();
    expect(on("a", { type: "prescribed_displacement", component: "x" })).toBe(moved);
    expect(on("a", { type: "fixed" })).toBe(moved);
  });

  test("a face another support already covers as an extra face counts as taken", () => {
    expect(on("b", { type: "fixed" })).toBe(moved);
    expect(on("c", { type: "fixed" })).toBeUndefined();
  });

  test("a face is taken by what holds it, under whichever name, and never by the support itself", () => {
    const held = newSupport([], { type: "fixed" }, "group").constraint;
    expect(supportOnFaces({ constraints: [held], namedSelections }, ["d"], { type: "symmetry" })).toBe(held);
    expect(on("a", { type: "fixed" }, moved.id)).toBeUndefined();
  });
});
