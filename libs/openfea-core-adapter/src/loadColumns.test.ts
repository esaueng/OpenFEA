import { describe, expect, test } from "vitest";
import { StudySchema, RunVariantResultSchema, type DisplayModel, type Load, type RunVariantResult, type StructuralResultSummary, type Study } from "@openfea/schema";
import { storedColumns, type LoadColumn } from "@openfea/study-core";
import { trySolveOpenFeaCoreStudy } from "./solve";

/* A load case of loads with factors against the same loads scaled by hand, on a block along X. */

const FACES = { left: [-1, 0, 0], right: [1, 0, 0], front: [0, 0, 1], back: [0, 0, -1], bottom: [0, -1, 0], top: [0, 1, 0] } as const;
const block: DisplayModel = {
  id: "display-block",
  name: "block",
  bodyCount: 1,
  dimensions: { x: 60, y: 20, z: 20, units: "mm" },
  faces: Object.entries(FACES).map(([name, normal]) => ({ id: name, label: name, color: "#fff", center: [30 * normal[0], 10 * normal[1], 10 * normal[2]], normal: [...normal], stressValue: 0 }))
};

const load = (id: string, type: Load["type"], face: keyof typeof FACES, parameters: Record<string, unknown>) => ({ id, type, selectionRef: face, parameters: { ...parameters, label: id }, status: "complete" }) as Load;
const column = (id: string, factors: Record<string, number>, enabled = true): LoadColumn => ({ id, name: id, enabled, factors: new Map(Object.entries(factors)) });

function studyOf(loads: Load[], overrides: Partial<Study> = {}): Study {
  return StudySchema.parse({
    id: "study", projectId: "project", name: "Study", type: "static_stress", geometryScope: [],
    materialAssignments: [{ id: "assignment", materialId: "mat-aluminum-6061", selectionRef: "body", parameters: {}, status: "complete" }],
    namedSelections: Object.keys(FACES).map((id) => ({ id, name: id, entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: id, label: id }], fingerprint: id })),
    contacts: [],
    constraints: [{ id: "held", type: "fixed", selectionRef: "left", parameters: {}, status: "complete" }],
    loads,
    meshSettings: { preset: "medium", status: "complete" },
    solverSettings: {},
    ...overrides
  });
}

function solve(study: Study): RunVariantResult[] {
  const outcome = trySolveOpenFeaCoreStudy({ study, displayModel: block, runId: "run" });
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome.result.variants!;
}

/** The highest difference between two results, as a share of the highest value of the field. */
function difference(left: RunVariantResult, right: RunVariantResult): number {
  return Math.max(...left.fields.filter(({ type }) => type !== "safety_factor").map((field, index) => {
    const other = right.fields.filter(({ type }) => type !== "safety_factor")[index]!;
    expect([field.type, field.component]).toEqual([other.type, other.component]);
    const highest = Math.max(...other.values.map(Math.abs));
    return highest ? Math.max(...field.values.map((value, node) => Math.abs(value - other.values[node]!))) / highest : 0;
  }));
}

const LOADS = [
  load("force", "force", "right", { value: 500, units: "N", direction: [0, -1, 0] }),
  load("pressure", "pressure", "top", { value: 2, units: "MPa", direction: [0, -1, 0] }),
  load("traction", "surface_traction", "front", { value: 1, units: "MPa", direction: [1, 0, 0] }),
  load("volume", "volume_force", "right", { value: 1e5, units: "N/m^3", direction: [0, -1, 0] }),
  load("remote", "remote_force", "right", { value: 200, units: "N", direction: [0, 0, 1], remotePoint: [50, 0, 0] }),
  load("mass", "gravity", "top", { value: 3, units: "kg", direction: [0, -1, 0] }),
  load("bolt", "bolt_preload", "front", { value: 800, units: "N", direction: [0, 0, -1], secondarySelectionRef: "back" }),
  load("heat", "temperature", "left", { value: 70, referenceTemperature: 20, units: "degC" })
];
const FACTORS: Record<string, number> = { force: 1.35, pressure: 0.5, traction: 1.5, volume: 2, remote: -0.7, mass: 1.2, bolt: 1.1, heat: 0.6 };

function scaledByHand({ parameters, ...entry }: Load, factor: number): Load {
  const value = entry.type === "temperature" ? 20 + factor * (Number(parameters.value) - 20) : Math.abs(factor) * Number(parameters.value);
  const direction = factor < 0 ? (parameters.direction as number[]).map((part) => -part) : parameters.direction;
  return { ...entry, parameters: { ...parameters, value, ...(direction ? { direction } : {}) } } as Load;
}

describe("a load case of loads with factors", () => {
  test.each(LOADS.map(({ id }) => [id, { [id]: FACTORS[id]! }] as const).concat([["all together", FACTORS]]))("gives what the loads scaled by hand give: %s", (_name, factors) => {
    const loads = LOADS.filter(({ id }) => factors[id] !== undefined);
    const [combined] = solve(studyOf(loads, storedColumns(loads, [column("storm", factors)])));
    const [byHand] = solve(studyOf(loads.map((entry) => scaledByHand(entry, factors[entry.id]!))));
    expect(combined).toMatchObject({ id: "combination:storm", kind: "combination", combinationId: "storm" });
    expect(difference(combined!, byHand!)).toBeLessThan(1e-9);
    expect((combined!.summary as StructuralResultSummary).reactionForce).toBeCloseTo((byHand!.summary as StructuralResultSummary).reactionForce, 6);
  });

  test("gives to the last digit what a combination of load cases typed by hand gives", () => {
    const loads = LOADS.slice(0, 3);
    const typed = studyOf(loads, {
      loadCases: loads.map(({ id }) => ({ id: `case-${id}`, name: id, enabled: true, loadIds: [id] })),
      loadCombinations: [{ id: "storm", name: "storm", enabled: true, factors: [...loads].reverse().map(({ id }) => ({ caseId: `case-${id}`, factor: FACTORS[id]! })) }]
    } as Partial<Study>);
    const table = studyOf(loads, storedColumns(loads, [column("first", { force: 1, pressure: 1 }), column("storm", { force: 1.35, pressure: 0.5, traction: 1.5 })]));
    const storm = (study: Study) => solve(study).find(({ id }) => id === "combination:storm")!;
    expect(storm(table)).toEqual(storm(typed));
  });

  test("is all a run solves and reports: not the cases it is stored with", () => {
    const loads = LOADS.slice(0, 2);
    const columns = [column("both", { force: 1, pressure: 1 }), column("storm", { force: 1.5 }), column("off", { pressure: 2 }, false)];
    expect(solve(studyOf(loads, storedColumns(loads, columns))).map(({ id }) => id)).toEqual(["combination:both", "combination:storm", "envelope"]);
  });

  test("whose loads cancel gives a result a project can hold, beside those of the others", () => {
    const loads = [load("a", "force", "right", { value: 100, units: "N", direction: [0, -1, 0] }), load("b", "force", "right", { value: 100, units: "N", direction: [0, -1, 0] })];
    const variants = solve(studyOf(loads, storedColumns(loads, [column("both", { a: 1, b: 1 }), column("none", { a: 1, b: -1 })])));
    expect(variants.map(({ summary }) => (summary as StructuralResultSummary).maxStress > 0)).toEqual([true, false, true]);
    for (const variant of variants) expect(RunVariantResultSchema.safeParse(JSON.parse(JSON.stringify(variant))).success).toBe(true);
  });

  test("yields under the sum of its loads, not under each of them", () => {
    const push = (id: string, value: number) => load(id, "force", "right", { value, units: "N", direction: [0, -1, 0] });
    const loads = [push("a", 4000), push("b", 2400)];
    const yielding = { solverSettings: { yielding: true } } as Partial<Study>;
    const factors = { a: 1.2, b: 1.25 };
    const [combined, alone] = solve(studyOf(loads, { ...yielding, ...storedColumns(loads, [column("storm", factors), column("a", { a: 1 })]) } as Partial<Study>));
    const [byHand] = solve(studyOf(loads.map((entry) => scaledByHand(entry, factors[entry.id as "a" | "b"])), yielding));
    const yielded = ({ summary }: RunVariantResult) => (summary as StructuralResultSummary).nonlinear!.plasticity!.yieldedElements;
    expect(yielded(alone!)).toBeLessThan(yielded(combined!));
    expect(yielded(combined!)).toBe(yielded(byHand!));
    expect((combined!.summary as StructuralResultSummary).nonlinear!.loadFraction).toBe(1);
    expect(difference(combined!, byHand!)).toBeLessThan(1e-6);
  });
});
