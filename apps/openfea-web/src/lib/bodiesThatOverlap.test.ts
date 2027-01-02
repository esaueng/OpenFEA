// Bodies that overlap, joined and meshed by the mesher that the app ships and
// solved as the app does it.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fixed, force, stepPart, studyOf, type Part } from "../freeMotion.testSupport";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { faceAt } from "../testing/bodyStudies";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { meshBy, solve } from "../testing/twoMeshers";
import { generateOverlappingTBarStep, generateRodWithBallStep, generateSameBlockTwiceOnPlateStep, generateSameBodyTwiceStep, generateSameCubeTwiceStep } from "../../../../libs/openfea-mesh-intake/src/stepFixtures";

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

const CANNOT_BE_JOINED = /^Bodies 1 and 2 overlap at \(.*\) mm, and they cannot be joined here\. Join them or remove the overlap in your CAD program/;
const steel = "mat-steel";
const aluminum = "mat-aluminum-6061";

/** Held at one end and pushed down at the other. */
function bent(on: Part, materials?: string[]) {
  const study = studyOf(on, { supports: [fixed(faceAt(on, [-10, 0, 5]))], loads: [force(faceAt(on, [160, 0, 5]), [0, 0, -1], 200)] });
  return materials ? { ...study, materialAssignments: assigned(study, materials) } : study;
}
const assigned = (study: ReturnType<typeof studyOf>, materials: string[]) => materials.map((materialId, body) => ({ ...study.materialAssignments[0]!, id: `material-${body}`, materialId, bodyId: `step-object-${body + 1}` }));

/** Of the elements with their edges straight, in mm³. */
function volumeOf(coordinates: Float64Array, tets: Uint32Array) {
  let volume = 0;
  for (let tet = 0; tet < tets.length; tet += 10) {
    const [from, ...to] = [0, 1, 2, 3].map((corner) => coordinates.subarray(3 * tets[tet + corner]!, 3 * tets[tet + corner]! + 3));
    const [a, b, c] = to.map((at) => [0, 1, 2].map((axis) => at[axis]! - from![axis]!));
    volume += (a![0]! * (b![1]! * c![2]! - b![2]! * c![1]!) + a![1]! * (b![2]! * c![0]! - b![0]! * c![2]!) + a![2]! * (b![0]! * c![1]! - b![1]! * c![0]!)) / 6;
  }
  return volume;
}

describe("bodies that overlap", { timeout: 120_000 }, () => {
  let tee: Part;
  beforeAll(async () => {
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

  it("are joined where they are fused", async () => {
    const contacts = [{ type: "fuse" as const, source: faceAt(tee, [-10, 0, 5]), target: faceAt(tee, [160, 0, 5]) }];
    const meshed = await meshBy("openfea", tee, studyOf(tee, { supports: [fixed(faceAt(tee, [-10, 0, 5]))], contacts }));
    expect(meshed.study.meshSettings.summary!.artifacts!.meshConnectivity).toEqual({ connectedComponents: 1, joinedBodies: [[0, 1]] });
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
    if (typeof made === "string") expect(made).toMatch(CANNOT_BE_JOINED);
    else expect(made.artifacts!.meshConnectivity).toEqual({ connectedComponents: 1, joinedBodies: [[0, 1]] });
    if (shape === "block") expect(made).not.toBeTypeOf("string");
  });

  // As the app asks for them, at sizes up to more than the whole body, which the app does not take.
  it.each([2, 8, 10, 15])("are one when they are the same cube twice, at %s mm", async (size) => {
    const reader = await loadCadReaderFromDisk();
    const { bodies, joined, coordinates, tets } = reader.meshStep(new TextEncoder().encode(await generateSameCubeTwiceStep()), { size, bodies: { share: true, fuse: "overlapping" } });
    expect(joined).toHaveLength(1);
    expect(bodies!.map(({ bodies }) => bodies)).toEqual([[0, 1]]);
    expect(volumeOf(coordinates, tets)).toBeCloseTo(1000, 6);
  });

  it.each([3, 5, 8])("are told from the plate that both stand on, also when it comes last, at %s mm", async (size) => {
    const reader = await loadCadReaderFromDisk();
    const { bodies, joined, walls } = reader.meshStep(new TextEncoder().encode(await generateSameBlockTwiceOnPlateStep()), { size, bodies: { share: true, fuse: "overlapping" } });
    expect(joined).toHaveLength(1);
    expect(bodies!.map(({ bodies }) => bodies)).toEqual([[0, 1], [2]]);
    expect(walls!.map(({ bodies }) => bodies)).toEqual([[0, 2]]);
  });

  it("are named where joining them fails", async () => {
    const ball = await stepPart(await generateRodWithBallStep(), 5);
    const study = studyOf(ball, { supports: [fixed(faceAt(ball, [0, 0, 0]))] });
    await expect(meshBy("openfea", ball, study)).rejects.toThrow(CANNOT_BE_JOINED);
  });
});
