import { describe, expect, test } from "vitest";
import { finerMeshSizing } from "./meshCommands";

describe("the next finer mesh", () => {
  test("is the next preset, and none after the finest", () => {
    expect(finerMeshSizing({ preset: "coarse", status: "complete" })).toEqual({ preset: "medium" });
    expect(finerMeshSizing({ preset: "ultra", status: "complete" })).toBeNull();
  });

  test("shrinks a typed size, also under the finest preset", () => {
    expect(finerMeshSizing({ preset: "ultra", targetSizeMm: 7.5, status: "complete" })).toEqual({ preset: "ultra", targetSizeMm: 5.3 });
  });
});
