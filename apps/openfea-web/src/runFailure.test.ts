import type { Study } from "@openfea/schema";
import { expect, test } from "vitest";
import { newConnection } from "./connections";
import { describeRunFailure } from "./runFailure";

const study = (...contacts: Study["contacts"]) => ({ contacts });

test("a part that is free to move is sent to its supports, or to the contacts that let it slide", () => {
  expect(describeRunFailure(study(), "singular", "singular-system")).toMatchObject({ step: "supports", message: expect.stringContaining("Add a support") });
  expect(describeRunFailure(study(newConnection("tie", "a", "b")), "singular", "singular-system").step).toBe("supports");
  expect(describeRunFailure(study(newConnection("contact", "a", "b")), "singular", "singular-system")).toMatchObject({ step: "connections", message: expect.stringContaining("tie them") });
});

test("a solve that did not settle is sent to its contacts, or to the supports when it has none", () => {
  expect(describeRunFailure(study(newConnection("contact", "a", "b")), "No.", "not-converged")).toEqual({ step: "connections", message: "No." });
  expect(describeRunFailure(study(), "No.", "not-converged")).toEqual({ step: "supports", message: "No." });
});

test("supports that contradict each other are sent to the supports", () => {
  expect(describeRunFailure(study(), "Two supports move the same place by different distances.", "conflicting-prescribed-displacement"))
    .toEqual({ step: "supports", message: "Two supports move the same place by different distances. Give them the same distance, or put them on faces that do not touch." });
});

test("a load that does not buckle the part is sent to its loads", () => {
  expect(describeRunFailure(study(), "This load does not buckle the part.", "no-buckling-shape")).toEqual({ step: "loads", message: "This load does not buckle the part." });
});

test("other failures keep the solver's words, with the section to go to when there is one", () => {
  expect(describeRunFailure(study(), "Too large.", "factor-exceeds-memory")).toEqual({ step: "mesh", message: "Too large." });
  expect(describeRunFailure(study(), "Unknown.", undefined)).toEqual({ message: "Unknown." });
});
