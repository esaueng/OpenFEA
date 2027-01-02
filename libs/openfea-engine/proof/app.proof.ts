// The installed package against the app: the same study gives the same numbers
// as the way from a mesh to a result there.
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import type { ResultField, StructuralResultSummary } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { studyWithWasmMeshSummary } from "../../../apps/openfea-web/src/workers/stepProofScenario";
import { bodyNamed, intake, mmPerUnit, steelStudy, uploadedPart } from "../../openfea-mesher/accuracy/solve";
import type * as Engine from "../src/api";
import { app, arenaOf, mesher, solver } from "./installed";

describe("the same study as in the app", () => {
  const cases = [
    { name: "beam-inch", sizeMm: 10, constraints: [{ type: "fixed", face: 4 }], load: { type: "force", face: 5, parameters: { value: 1000, units: "N", direction: [0, 0, -1] } },
      supports: [{ type: "fixed", faces: [4] }], loads: [{ type: "force", faces: [5], forceN: [0, 0, -1000] }] },
    { name: "validation-plate", sizeMm: 6, constraints: [{ type: "fixed", face: 2 }], load: { type: "pressure", face: 3, parameters: { value: 5, units: "MPa", directionMode: "Opposite normal" } },
      supports: [{ type: "fixed", faces: [2] }], loads: [{ type: "pressure", faces: [3], pressureMPa: 5 }] },
    // Above 30,000 unknowns, where the solver does not factorize the matrix.
    { name: "shelled-filleted-box", sizeMm: 2.5, constraints: [{ type: "fixed", face: 12 }], load: { type: "pressure", face: 3, parameters: { value: 0.5, units: "MPa", directionMode: "Opposite normal" } },
      supports: [{ type: "fixed", faces: [12] }], loads: [{ type: "pressure", faces: [3], pressureMPa: 0.5 }] }
  ] satisfies { name: string; sizeMm: number; constraints: Parameters<typeof steelStudy>[0]; load: Parameters<typeof steelStudy>[1]; supports: Engine.Support[]; loads: Engine.Load[] }[];

  test.each(cases)("$name gives the same numbers", ({ name, sizeMm, constraints, load, supports, loads }) => {
    const { box, units } = bodyNamed(name);
    const mm = mmPerUnit(units);
    const mesh = mesher.mesh({ arena: arenaOf(name), unit: units as Engine.LengthUnit }, { sizeMm });
    const result = solver.solve(mesh, { type: "static", material: { youngsModulusMPa: 200_000, poissonsRatio: 0.29, yieldStrengthMPa: 250 }, supports, loads });

    const artifact = intake(app.meshArena(arenaOf(name), { size: sizeMm / mm, maxNodes: 100_000 }), mm);
    const size = [0, 1, 2].map((axis) => (box[axis + 3]! - box[axis]!) * mm) as [number, number, number];
    const outcome = trySolveOpenFeaCoreStudy({ study: studyWithWasmMeshSummary({ study: steelStudy(constraints, load), artifact }), runId: "run", displayModel: uploadedPart(size) });
    if (!outcome.ok) throw new Error(outcome.reason);
    const fields = outcome.result.fields as ResultField[];
    const atNodes = (type: string) => fields.find((field) => field.type === type && field.location === "node" && (type !== "stress" || field.component === "von_mises"))!;
    expect([...result.displacementMm]).toEqual(atNodes("displacement").vectors!.flat());
    expect([...result.vonMisesMPa]).toEqual([...atNodes("stress").values]);
    expect([...result.stressMPa]).toEqual([...atNodes("stress").tensorValues!]);
    expect([...result.safetyFactor]).toEqual([...atNodes("safety_factor").values]);
    const summary = outcome.result.summary as StructuralResultSummary;
    expect(result.summary.maxVonMisesMPa.value).toBe(summary.maxStress);
    expect(result.summary.maxDisplacementMm.value).toBe(summary.maxDisplacement);
    // Worked out in MPa here and in Pa there.
    expect(result.summary.minSafetyFactor / summary.safetyFactor).toBeCloseTo(1, 12);
  });
});
