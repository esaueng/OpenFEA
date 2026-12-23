import { bracketDisplayModel } from "@openfea/samples";
import type { Load } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { directionProblem, loadDirectionDescription, storedLoadDirection } from "./loadDirection";
import { directionVectorFor } from "./loadPreview";

const top = bracketDisplayModel.faces.find(({ id }) => id === "face-load-top")!;

describe("the direction of a load by the name that was chosen for it", () => {
  // On this face -Z is also the inward normal.
  const added: Load = { id: "load-2", type: "force", selectionRef: "selection-top", parameters: { value: 500, units: "N", direction: directionVectorFor("-Z", top, bracketDisplayModel), directionMode: "-Z" }, status: "complete" };
  // The sample's own load: a vector only, no stored mode.
  const older: Load = { ...added, id: "load-1", parameters: { value: 500, units: "N", direction: [0, -1, 0] } };

  test("the chosen one leads, and the other reading follows", () => {
    expect(storedLoadDirection(added, bracketDisplayModel, top)).toBe("-Z");
    expect(loadDirectionDescription(added, bracketDisplayModel, top)).toBe("along global -Z (into the face)");
    expect(storedLoadDirection(older, bracketDisplayModel, top)).toBe("Opposite normal");
    expect(loadDirectionDescription(older, bracketDisplayModel, top)).toBe("into the face (along global -Z)");
  });

  test("a name that no longer fits never overrides the vector", () => {
    expect(storedLoadDirection({ ...added, parameters: { ...added.parameters, directionMode: "+X" } }, bracketDisplayModel, top)).toBe("Opposite normal");
  });
});

test("a face without one direction gives none to a force, but to a pressure", () => {
  const bore = { ...top, normal: [0, 0, 1] as [number, number, number], area: 100, surfaceType: "curved" as const, normalConcentration: 0 };
  expect(directionProblem("force", [0, 0, 0], top)).toBe("X, Y and Z cannot all be zero.");
  expect(directionProblem("force", "Normal", top)).toBeNull();
  expect(directionProblem("force", "-Z", bore)).toBeNull();
  expect(directionProblem("pressure", "Normal", bore)).toBeNull();
});
