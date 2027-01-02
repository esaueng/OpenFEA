// Bodies that touch only along a line, and projects and files in metres, meshed
// by the mesher that the app ships and solved as the app does it.
import { describe, expect, it, vi } from "vitest";
import { fixed, force, pressure, stepPart, studyOf, type Part } from "../freeMotion.testSupport";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { faceAt } from "../testing/bodyStudies";
import { meshBy, solve } from "../testing/twoMeshers";
import { generateBoxWithBoreStep } from "@openfea/mesh-intake/gmsh";
import { generateBallOnPlateStep, generateBlocksEdgeToEdgeStep, generateCornerBlocksStep, generateRollerOnPlateStep } from "../../../../libs/openfea-mesh-intake/src/stepFixtures";

vi.stubGlobal("Worker", class {});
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

describe("bodies that touch only along a line", { timeout: 120_000 }, () => {
  const PLATE = [0, 20, 5] as const;
  const ROLLER = [40, 20, 16] as const;
  const LOOSE = "Bodies 1 and 2 touch only along a line or at a point, at (0, 20, 10) mm. They are not connected there, and no load passes. "
    + "The mesh has 2 separate pieces: body 1; body 2. A load on one does not reach the others. Join them with ties or contacts under Connections, or join them in your CAD program if only their edges or corners meet.";

  // No support holds the roller in the first two. In the last each body has its own.
  it.each([
    ["is held by nothing", [PLATE]],
    ["holds the other", [ROLLER]],
    ["has a support of its own", [PLATE, ROLLER]]
  ])("give no result without a connection where one %s", async (_, held) => {
    const on = await stepPart(await generateRollerOnPlateStep(), 5);
    const study = studyOf(on, { supports: held.map((spot) => fixed(faceAt(on, [...spot]))), loads: [force(faceAt(on, [40, 20, 5]), [0, 0, -1])] });
    await expect(meshBy("openfea", on, study)).rejects.toThrow(LOOSE);
  });

  it.each(["tie", "contact"] as const)("carry a load over a %s", async (type) => {
    for (const [step, other, pushed] of [[generateRollerOnPlateStep(), [20, 20, 16, 1], ROLLER], [generateBallOnPlateStep(), [20, 20, 18, 1], [20, 20, 18, 1]]] as const) {
      const on = await stepPart(await step, 5);
      const joined = { type, source: faceAt(on, [20, 20, 10, 0]), target: faceAt(on, [...other]) };
      const held = { supports: [fixed(faceAt(on, [...PLATE]))], loads: [force(faceAt(on, [...pushed]), [0, 0, -1], 10)] };
      const meshed = await meshBy("openfea", on, studyOf(on, { ...held, contacts: [joined] }));
      expect(meshed.study.meshSettings.summary!.warnings.filter((note) => note.includes("touch only"))).toEqual([]);
      expect(solve(on, meshed).reaction).toBeCloseTo(10, 2);
      await expect(meshBy("openfea", on, studyOf(on, held))).rejects.toThrow(/^Bodies 1 and 2 touch only along a line or at a point, at \(\d+, 20, 10\) mm\. .* The mesh has 2 separate pieces: body 1; body 2\./);
    }
  });

  it("are named where only edges meet, which no tie can hold", async () => {
    const on = await stepPart(await generateBlocksEdgeToEdgeStep(), 5);
    const held = { supports: [fixed(faceAt(on, [0, 10, 5]))], loads: [force(faceAt(on, [40, 30, 5]), [0, 0, -1])] };
    await expect(meshBy("openfea", on, studyOf(on, held))).rejects.toThrow(/^Bodies 1 and 2 touch only .* at \(20, 20, 5\) mm\. .* if only their edges or corners meet\.$/);
    const tie = { type: "tie" as const, source: faceAt(on, [20, 10, 5]), target: faceAt(on, [20, 30, 5]) };
    await expect((async () => solve(on, await meshBy("openfea", on, studyOf(on, { ...held, contacts: [tie] }))))()).rejects.toThrow(/too far apart, or do not face each other/);
  });

  it("stay apart there and are told, where both hang on a third", async () => {
    const on = await stepPart(await generateCornerBlocksStep(), 5);
    const study = studyOf(on, { supports: [fixed(faceAt(on, [30, 30, 0]))], loads: [force(faceAt(on, [20, 20, 30]), [1, 0, 0])] });
    const meshed = await meshBy("openfea", on, study);
    const summary = meshed.study.meshSettings.summary!;
    expect(summary.artifacts!.meshConnectivity).toEqual({ connectedComponents: 1 });
    expect(summary.warnings).toEqual([
      "The STEP file contains 3 solid bodies that touch. They were meshed as one piece.",
      "Bodies 2 and 3 touch only along a line or at a point, at (30, 30, 20) mm. They are not connected there, and no load passes. If it should, add a tie or a contact between them under Connections, or join them in your CAD program if only their edges or corners meet."
    ]);
    const solved = solve(on, meshed);
    expect(solved.reaction).toBeCloseTo(100, 2);
    // The plate is held, so the pushed cube leans, and the other one does not go along.
    const [pushed, other] = [[20, 20, 30], [40, 40, 30]].map((at) => solved.displacementAt({ at: at as [number, number, number], across: 2 })[0]);
    expect(Math.abs(other!)).toBeLessThan(0.5 * pushed!);
  });
});

describe("a part in metres", { timeout: 120_000 }, () => {
  const box = (step: string, sizeMm: number) => stepPart(step, sizeMm);
  const inMetres = (part: Part): Part => ({ ...part, displayModel: { ...part.displayModel, dimensions: { ...part.displayModel.dimensions!, units: "m" } } });
  const studied = (on: Part, scale = 1) => {
    const at = (x: number, y: number, z: number) => faceAt(on, [x * scale, y * scale, z * scale]);
    return studyOf(on, { supports: [fixed(at(0, 20, 10))], loads: [pressure(at(60, 20, 10)), force(at(30, 20, 0), [0, 0, -1], 50)] });
  };
  const measured = (study: ReturnType<typeof studied>) => {
    const { model } = (study.meshSettings.summary!.artifacts as { actualCoreModel: { model: { nodes: { coordinates: number[] }; elementBlocks: Array<{ connectivity: number[] }> } } }).actualCoreModel;
    const node = (at: number) => model.nodes.coordinates.slice(3 * at, 3 * at + 3);
    let volume = 0;
    for (const { connectivity } of model.elementBlocks) for (let start = 0; start < connectivity.length; start += 10) {
      const [a, b, c, d] = [0, 1, 2, 3].map((corner) => node(connectivity[start + corner]!)) as [number[], number[], number[], number[]];
      const [u, v, w] = [b, c, d].map((end) => end.map((value, axis) => value - a[axis]!)) as [number[], number[], number[]];
      volume += (u[0]! * (v[1]! * w[2]! - v[2]! * w[1]!) - u[1]! * (v[0]! * w[2]! - v[2]! * w[0]!) + u[2]! * (v[0]! * w[1]! - v[1]! * w[0]!)) / 6;
    }
    return { volume, longest: Math.max(...model.nodes.coordinates) };
  };
  const tip = { at: [55, 20, 20] as [number, number, number], across: 2 as const };
  const probe = { at: [12, 20, 20] as [number, number, number], across: 2 as const };
  const SIZES = { x: 60, y: 40, z: 20, boreDiameter: 10 };

  it("has the sizes, areas, volume, loads and results of the same one in millimetres", async () => {
    const known = await box(await generateBoxWithBoreStep(SIZES), 5);
    const [one, other] = [known, inMetres(known)];
    const [first, second] = [await meshBy("openfea", one, studied(one)), await meshBy("openfea", other, studied(other))];
    expect(measured(first.study)).toEqual(measured(second.study));
    expect(measured(second.study).longest).toBeCloseTo(0.06, 9);
    expect(measured(second.study).volume / (60 * 40 * 20 * 1e-9 - Math.PI * 25 * 20 * 1e-9)).toBeCloseTo(1, 2);
    const [left, right] = [solve(one, first), solve(other, second)];
    // 1 MPa on 40 x 20 mm, and 50 N across it.
    expect(right.reaction).toBeCloseTo(Math.hypot(800, 50), 1);
    expect(right.reaction).toBe(left.reaction);
    expect(right.displacementAt(tip)).toEqual(left.displacementAt(tip));
    expect(right.stressAt(probe)).toEqual(left.stressAt(probe));
  });

  // The same numbers in a file that says they are metres: a thousand times as long.
  it("is meshed and solved as what its file says", async () => {
    const step = await generateBoxWithBoreStep(SIZES);
    const long = step.replace("SI_UNIT(.MILLI.,.METRE.)", "SI_UNIT($,.METRE.)");
    expect(long).not.toBe(step);
    const [small, large] = [await box(step, 5), inMetres(await box(long, 5_000))];
    const [first, second] = [await meshBy("openfea", small, studied(small)), await meshBy("openfea", large, studied(large, 1_000))];
    expect(measured(second.study).longest).toBeCloseTo(60, 6);
    expect(measured(second.study).volume / measured(first.study).volume / 1e9).toBeCloseTo(1, 3);
    const thousand = (place: typeof tip) => ({ ...place, at: place.at.map((value) => 1_000 * value) as [number, number, number] });
    const area = 40_000 * 20_000;
    const solved = solve(large, second);
    expect(solved.reaction / Math.hypot(area, 50)).toBeCloseTo(1, 4);
    // Under the same pressure the stress is the same, and all moves a thousand times as far. The force is nothing there.
    const alone = { ...first, study: { ...first.study, loads: first.study.loads.slice(0, 1) } };
    const plain = solve(small, alone);
    expect(solved.displacementAt(thousand(tip))[0] / plain.displacementAt(tip)[0] / 1_000).toBeCloseTo(1, 2);
    expect(solved.stressAt(thousand(probe))[0]! / plain.stressAt(probe)[0]!).toBeCloseTo(1, 2);
  });
});
