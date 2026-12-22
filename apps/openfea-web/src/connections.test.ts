import type { NamedSelection, Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { bodyOfSelection, connectionProblem, EMPTY_CONNECTION_PAIR, isConnected, newConnection, pickConnectionFace, withConnectionType } from "./connections";
import type { ModelBody } from "./modelBodies";

const selection = (id: string, ...faces: string[]): NamedSelection => ({
  id, name: id, entityType: "face", geometryRefs: faces.map((entityId) => ({ bodyId: "body", entityType: "face", entityId, label: entityId })), fingerprint: id
});
const bodies: ModelBody[] = [
  { id: "step-object-1", label: "Body 1", meshIndex: 0, faceIds: new Set(["a", "b"]) },
  { id: "step-object-2", label: "Body 2", meshIndex: 1, faceIds: new Set(["c"]) }
];
const study = { namedSelections: [selection("A", "a"), selection("B", "b"), selection("C", "c"), selection("AB", "a", "b"), selection("AC", "a", "c")], contacts: [] as Study["contacts"] } as Study;

test("picks fill both sides, free a chosen face, and start over with a third", () => {
  const one = pickConnectionFace(EMPTY_CONNECTION_PAIR, "A");
  const both = pickConnectionFace(one, "C");
  expect([one, both]).toEqual([["A", null], ["A", "C"]]);
  expect(pickConnectionFace(both, "A")).toEqual([null, "C"]);
  expect(pickConnectionFace([null, "C"], "B")).toEqual(["B", "C"]);
  expect(pickConnectionFace(both, "B")).toEqual(["B", null]);
});

test("a selection belongs to a body only when all of it does", () => {
  expect(bodyOfSelection(study, bodies, "AB")?.label).toBe("Body 1");
  expect(bodyOfSelection(study, bodies, "AC")).toBeUndefined();
  expect(bodyOfSelection(study, [], "A")).toBeUndefined();
});

describe("what cannot be connected", () => {
  test.each([
    [["A", null], null],
    [["A", "C"], null],
    [["A", "A"], "Choose two different faces."],
    [["AC", "C"], "Choose two different faces."],
    [["A", "B"], "Both faces belong to Body 1. Choose faces of two bodies."]
  ] as const)("%j", (pair, problem) => {
    expect(connectionProblem(study, bodies, pair)).toBe(problem);
  });

  test("two faces that already are, in either order", () => {
    const connected = { ...study, contacts: [newConnection("tie", "A", "C")] };
    expect(isConnected(connected, ["C", "A"])).toBe(true);
    expect(isConnected(connected, ["B", "C"])).toBe(false);
  });
});

test("opening and friction stay with a contact and leave with it", () => {
  const contact = { ...newConnection("contact", "A", "C"), separation: true, frictionCoefficient: 0.2 };
  expect(withConnectionType(contact, "contact")).toEqual(contact);
  const { formulation: _formulation, separation: _separation, frictionCoefficient: _friction, ...tie } = contact;
  expect(withConnectionType(contact, "tie")).toEqual({ ...tie, type: "tie" });
});
