// Files with several bodies and parts with sizes on faces, meshed by our mesher
// and solved as the app does it. The results are held against fine meshes by Gmsh.
import { describe, expect, it, vi } from "vitest";
import { force, stepPart, studyOf, fixed } from "../freeMotion.testSupport";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { BODY_STUDIES, bodyStudy, faceAt } from "../testing/bodyStudies";
import { meshBy, solve } from "../testing/twoMeshers";
import { generateSeriesBarsStep, generateStripOnPlateStep } from "../../../../libs/openfea-mesh-intake/src/stepFixtures";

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

/** Distance between two lists of numbers, as a share of the size of the second. */
const off = (found: readonly number[], known: readonly number[]) => Math.hypot(...found.map((value, at) => value - known[at]!)) / Math.hypot(...known);

describe("a study on our mesh", { timeout: 120_000 }, () => {
  it.each(BODY_STUDIES.filter(({ known }) => known))("comes to the same as on a fine one by Gmsh: $name", async ({ part, how, tip, probe, known, within }) => {
    const on = await part();
    const meshed = await meshBy("openfea", on, bodyStudy(on, how));
    const solved = solve(on, meshed);
    const newtons = "kg" in how.load ? 9.80665 * how.load.kg : how.load.newtons;
    expect(Math.abs(solved.reaction / newtons - 1)).toBeLessThan(1e-4);
    expect(off(solved.displacementAt(tip), known!.moved)).toBeLessThan(within ?? 0.035);
    expect(off(solved.stressAt(probe), known!.stress)).toBeLessThan(within ?? 0.03);
  });

  it.each(BODY_STUDIES.filter(({ known }) => !known))("is refused, and was meshed by Gmsh: $name", async ({ part, how }) => {
    const on = await part();
    await expect(meshBy("openfea", on, bodyStudy(on, how))).rejects.toThrow(/^This part cannot be meshed here: bodies 1 and 2: they (overlap|touch only along a line)/);
    const { study } = await meshBy("gmsh", on, bodyStudy(on, how));
    expect(study.meshSettings.summary!.artifacts!.meshConnectivity).toEqual({ connectedComponents: 1 });
  });
});

describe("what a mesh can not carry", { timeout: 120_000 }, () => {
  // Both meshers leave out what is inside the piece, so neither load goes anywhere else.
  it.each(["openfea", "gmsh"] as const)("is a load on a face that is inside, by %s", async (by) => {
    const on = await stepPart(await generateStripOnPlateStep(), 8);
    const inside = faceAt(on, [50, 20, 10, 1]);
    const study = studyOf(on, { supports: [fixed(faceAt(on, [0, 20, 5]))], loads: [force(inside, [0, 0, -1])] });
    await expect((async () => solve(on, await meshBy(by, on, study)))()).rejects.toThrow(/^Load L1: the mesh has no surface for .* Another body may cover the face/);
  });

  it.each(["openfea", "gmsh"] as const)("is a contact within one fused piece, by %s", async (by) => {
    const on = await stepPart(await generateSeriesBarsStep(), 8);
    const [one, other] = [faceAt(on, [60, 10, 10, 0]), faceAt(on, [60, 10, 10, 1])];
    const study = studyOf(on, { supports: [fixed(faceAt(on, [0, 10, 10]))], loads: [force(faceAt(on, [100, 10, 10]), [0, 0, -1])], contacts: [{ type: "fuse", source: one, target: other }, { type: "contact", source: one, target: other }] });
    await expect((async () => solve(on, await meshBy(by, on, study)))()).rejects.toThrow(/^Contact 2: the mesh has no surface for .* Another body may cover the face/);
  });
});
