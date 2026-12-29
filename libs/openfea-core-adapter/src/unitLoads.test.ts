import type { Load, Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { studyOfUnitLoads, unitLoadFactor, unitLoadsFor } from "./index";

const load = (id: string, type: string, parameters: Record<string, unknown> = {}): Load => ({ id, type, selectionRef: "face", status: "complete", parameters }) as unknown as Load;
const study = (loads: Load[], more: Record<string, unknown> = {}): Study => ({ id: "study", type: "static_stress", loads, constraints: [], ...more }) as unknown as Study;

describe("unit loads", () => {
  test("turn with the force: three for one that turns freely, whatever its size and direction", () => {
    const force = load("f", "force", { value: 500, units: "N", direction: [0, 3, 4], label: "L1" });
    const units = unitLoadsFor(study([force]))!;
    expect(units.map(({ load: { id, parameters } }) => [id, parameters.value, parameters.direction, parameters.label])).toEqual([["f/0", 1, [1, 0, 0], undefined], ["f/1", 1, [0, 1, 0], undefined], ["f/2", 1, [0, 0, 1], undefined]]);
    expect(units.map(({ axis }) => unitLoadFactor(force, axis, 500))).toEqual([0, expect.closeTo(300, 9), expect.closeTo(400, 9)]);
    expect(unitLoadsFor(study([load("f", "force", { value: 9, units: "N", direction: [1, 0, 0] })]))).toEqual(units);
  });

  test("keep the direction of a load that acts another way in another direction", () => {
    const pressure = load("p", "pressure", { value: 2, direction: [0, 0, -1] });
    const [unit, ...others] = unitLoadsFor(study([pressure]))!;
    expect(others).toEqual([]);
    expect(unit!.axis).toBeUndefined();
    expect(unit!.load.parameters).toMatchObject({ value: 1, direction: [0, 0, -1] });
    expect(unitLoadFactor(pressure, undefined, 2)).toBe(2);
  });

  test("count a temperature from its reference", () => {
    const warm = load("t", "temperature", { value: 45, referenceTemperature: 20 });
    expect(unitLoadsFor(study([warm]))![0]!.load.parameters).toMatchObject({ value: 21, referenceTemperature: 20 });
    expect(unitLoadFactor(warm, undefined, 45)).toBe(25);
  });

  test("are not there for temperatures of another study, unless no case has them", () => {
    const linked = load("t", "temperature", { sourceStudyId: "thermal", referenceTemperature: 20 });
    const force = load("f", "force", { value: 5, direction: [1, 0, 0] });
    expect(unitLoadsFor(study([linked, force]))).toBeUndefined();
    expect(unitLoadsFor(study([linked, force], { loadCases: [{ id: "c", name: "C", enabled: true, loadIds: ["f"] }] }))).toHaveLength(3);
  });

  test("are solved in one case each", () => {
    const force = load("f", "force", { value: 5, direction: [1, 0, 0] });
    const cased = study([force], { loadCases: [{ id: "c", name: "C", enabled: true, loadIds: ["f"] }], loadCombinations: [] });
    const asked = studyOfUnitLoads(cased, unitLoadsFor(cased)!) as Study & { loadCases?: unknown };
    expect(asked.loads.map(({ id }) => id)).toEqual(["f/0", "f/1", "f/2"]);
    expect(asked.loadCases).toBeUndefined();
  });
});
