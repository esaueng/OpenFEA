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

test("other failures keep the solver's words, with the section to go to when there is one", () => {
  expect(describeRunFailure(study(), "Too large.", "factor-exceeds-memory")).toEqual({ step: "mesh", message: "Too large." });
  expect(describeRunFailure(study(), "Unknown.", undefined)).toEqual({ message: "Unknown." });
});
