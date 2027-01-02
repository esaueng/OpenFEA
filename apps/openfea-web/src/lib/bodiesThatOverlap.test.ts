// Bodies that overlap, meshed by a build of our mesher that can join them and
// solved as the app does it. The shipped file can not, so this runs only where
// CAD_REPAIR_WASM names one that can (docs/architecture/mesher.md).
import { existsSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fixed, force, stepPart, studyOf, type Part } from "../freeMotion.testSupport";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { faceAt } from "../testing/bodyStudies";
import { loadCadReaderFromDisk, readCadWasmFrom } from "../testing/cadReader";
import { meshBy, solve } from "../testing/twoMeshers";
import { generateOverlappingTBarStep, generateRodWithBallStep, generateSameBodyTwiceStep } from "../../../../libs/openfea-mesh-intake/src/stepFixtures";

vi.stubGlobal("Worker", class {});
vi.mock("../analytics", () => ({ countMeshMaker: () => {} }));
vi.mock("../workers/meshWorkerClient", async () => {
  const { meshHere } = await import("../testing/twoMeshers");
  return { meshStepFileInWorker: meshHere, cancelMeshWork: () => {} };
});
vi.mock("../workers/stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtimportjs } = await import("occt-import-js");
    return readStepFileForDisplay(await occtimportjs(), content);
  }
}));

const file = process.env.CAD_REPAIR_WASM;
if (file && !existsSync(file)) throw new Error(`There is no ${file}.`);

const steel = "mat-steel";
const aluminum = "mat-aluminum-6061";

/** Held at one end and pushed down at the other. */
function bent(on: Part, materials?: string[]) {
  const study = studyOf(on, { supports: [fixed(faceAt(on, [-10, 0, 5]))], loads: [force(faceAt(on, [160, 0, 5]), [0, 0, -1], 200)] });
  return materials ? { ...study, materialAssignments: assigned(study, materials) } : study;
}
const assigned = (study: ReturnType<typeof studyOf>, materials: string[]) => materials.map((materialId, body) => ({ ...study.materialAssignments[0]!, id: `material-${body}`, materialId, bodyId: `step-object-${body + 1}` }));

describe.skipIf(!file)("bodies that overlap, with a mesher that joins them", { timeout: 120_000 }, () => {
  let tee: Part;
  beforeAll(async () => {
    readCadWasmFrom(file!);
    expect((await loadCadReaderFromDisk()).canJoin).toBe(true);
    tee = await stepPart(await generateOverlappingTBarStep(), 5);
  }, 60_000);

  it("are joined, and the user is told which and where", async () => {
    const meshed = await meshBy("openfea", tee, bent(tee));
    const summary = meshed.study.meshSettings.summary!;
    expect(summary.warnings).toEqual(["Bodies 1 and 2 overlap at (10, 0, 10) mm. They were joined into one body for the mesh. Check that this is the shape you want."]);
    expect(summary.artifacts!.meshConnectivity).toEqual({ connectedComponents: 1, joinedBodies: [[0, 1]] });
    const solved = solve(tee, meshed);
    expect(solved.reaction).toBeCloseTo(200, 2);
    // Gmsh joins them too.
    const known = solve(tee, await meshBy("gmsh", tee, bent(tee)));
    const tip = { at: [158, 0, 10] as [number, number, number], across: 2 as const };
    expect(Math.abs(solved.displacementAt(tip)[2] / known.displacementAt(tip)[2] - 1)).toBeLessThan(0.01);
  });

  it("are joined where each has the same material", async () => {
    const { study } = await meshBy("openfea", tee, bent(tee, [aluminum, aluminum]));
    expect(solve(tee, { study, seconds: 0 }).reaction).toBeCloseTo(200, 2);
    // The mesh has no place that is of one of them only, so neither can be changed afterwards.
    const changed = { ...study, materialAssignments: assigned(study, [steel, aluminum]) };
    expect(() => solve(tee, { study: changed, seconds: 0 })).toThrow("The bodies 1, 2 overlap and were joined into one for the mesh, so they cannot have different materials. Give them the same material, or remove the overlap in your CAD program.");
  });

  it("are not joined where their materials differ", async () => {
    await expect(meshBy("openfea", tee, bent(tee, [steel, aluminum]))).rejects.toThrow(
      "Bodies 1 and 2 overlap and are not of the same material, so it is not clear what the place where they overlap is made of. Give them the same material, or remove the overlap in your CAD program."
    );
  });

  // Left as they are they would be two copies, one inside the other, and only one of them would be held.
  it.each(["block", "ball"] as const)("are no two copies when they are the same %s twice", async (shape) => {
    const twice = await stepPart(await generateSameBodyTwiceStep(shape), 5);
    const study = studyOf(twice, { supports: [fixed(twice.registry!.faces[0]!.faceId)] });
    const made = await meshBy("openfea", twice, study).then(({ study }) => study.meshSettings.summary!, (error: Error) => error.message);
    if (typeof made === "string") expect(made).toMatch(/^ours gave none: bodies 1 and 2 overlap at \(.*\) and can not be joined: /);
    else expect(made.artifacts!.meshConnectivity).toEqual({ connectedComponents: 1, joinedBodies: [[0, 1]] });
    if (shape === "block") expect(made).not.toBeTypeOf("string");
  });

  it("are named where joining them fails", async () => {
    const ball = await stepPart(await generateRodWithBallStep(), 5);
    const study = studyOf(ball, { supports: [fixed(faceAt(ball, [0, 0, 0]))] });
    await expect(meshBy("openfea", ball, study)).rejects.toThrow(/^ours gave none: bodies 1 and 2 overlap at \(.*\) and can not be joined: /);
  });
});

describe("bodies that overlap, with the mesher that is shipped", { timeout: 120_000 }, () => {
  it("go to Gmsh as before, as long as it does not join them", async () => {
    readCadWasmFrom("libs/openfea-cad/src/generated/cad.wasm");
    expect((await loadCadReaderFromDisk()).canJoin).toBe(false);
    const on = await stepPart(await generateOverlappingTBarStep(), 5);
    await expect(meshBy("openfea", on, bent(on))).rejects.toThrow(/^ours gave none: bodies 1 and 2: they overlap at /);
    for (const shape of ["block", "ball"] as const) {
      const twice = await stepPart(await generateSameBodyTwiceStep(shape), 5);
      await expect(meshBy("openfea", twice, studyOf(twice, { supports: [fixed(twice.registry!.faces[0]!.faceId)] }))).rejects.toThrow(/^ours gave none: bodies 1 and 2: they overlap at /);
    }
    expect((await meshBy("gmsh", on, bent(on))).study.meshSettings.summary!.warnings).toEqual([expect.stringContaining("They were fused into one for the mesh.")]);
  });
});
