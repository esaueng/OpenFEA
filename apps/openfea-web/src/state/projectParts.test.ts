import { describe, expect, test } from "vitest";
import { PartRegistry } from "./projectParts";

const model = { contentBase64: "STEP" };
const record = { project: { geometry: [{ embeddedModel: model }], name: "a" }, undo: [{ project: { geometry: [{ embeddedModel: model }] } }] };

describe("PartRegistry", () => {
  test("a piece shared by the project and its history is one part", () => {
    const { setup, parts } = new PartRegistry().split(record);
    expect(parts.size).toBe(1);
    expect(JSON.stringify(setup)).not.toContain("STEP");
  });

  test("a split record joins to the same content, and splits into the same parts again", () => {
    const { setup, parts } = new PartRegistry().split(record);
    const registry = new PartRegistry();
    const joined = registry.join(JSON.parse(JSON.stringify(setup)), parts) as typeof record;
    expect(joined).toEqual(record);
    expect([...registry.split({ ...joined, name: "edited" }).parts.keys()]).toEqual([...parts.keys()]);
  });

  test("a record with a missing part cannot be joined", () => {
    const { setup } = new PartRegistry().split(record);
    expect(new PartRegistry().join(setup, new Map())).toBeNull();
  });
});
