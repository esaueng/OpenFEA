// Who checks a STEP part and closes its gaps: our own reader, and Gmsh only
// when ours can not tell. Most tests replace our reader; Gmsh is the real one.
import { readFileSync } from "node:fs";
import { CadRefusal, createCadReader, type CadReader, type StepCheck, type StepRepair } from "@openfea/cad";
import * as intake from "@openfea/mesh-intake";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runMeshOperation } from "./meshOperations";
import type { MeshWorkerResults } from "./meshProtocol";

// Every start of Gmsh asks for these options first; in the browser that is what downloads its program.
const gmsh = { loads: 0 };
beforeAll(() => intake.configureGmshWasmModuleOptions(async () => { gmsh.loads += 1; return {}; }));
afterAll(() => intake.configureGmshWasmModuleOptions(null));
beforeEach(() => { gmsh.loads = 0; });

const BLOCK = readFileSync(new URL("../../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step", import.meta.url));
const HEALTHY: StepCheck = { solids: 1, faces: 7, looseFaces: 0, openEdges: 0, unreadFaces: 0, hasSolidWithoutVolume: false, bodies: [] };
const CLOSED: StepRepair = {
  step: new Uint8Array([1, 2, 3]), tolerance: 0.0175, caps: 1, doubts: [],
  before: { solids: 0, openEdges: 4, looseFaces: 5, volume: null, diagonal: 17.5 },
  after: { solids: 1, openEdges: 0, looseFaces: 0, volume: 960, diagonal: 17.5, faces: 6, hasSolidWithoutVolume: false }
};

const contentOf = (bytes: Uint8Array) => Uint8Array.from(bytes).buffer;
const readerThat = (does: Partial<CadReader>) => async () => does as CadReader;
const inspect = (loadReader?: () => Promise<CadReader>, { content = BLOCK as Uint8Array, preview = false } = {}) =>
  runMeshOperation(intake, { id: "1", operation: "inspectStepFile", payload: { stepContent: contentOf(content), includeSurfacePreview: preview } }, () => {}, loadReader) as Promise<MeshWorkerResults["inspectStepFile"]>;
const repair = (loadReader?: () => Promise<CadReader>) =>
  runMeshOperation(intake, { id: "1", operation: "repairStepFile", payload: { stepContent: contentOf(BLOCK) } }, () => {}, loadReader) as Promise<MeshWorkerResults["repairStepFile"]>;

describe("the check of a STEP part", { timeout: 60_000 }, () => {
  it("does not load Gmsh when ours answers", async () => {
    const answer = await inspect(readerThat({ checkStep: () => HEALTHY }));
    expect(answer).toEqual({
      answeredBy: { name: "openfea" },
      inspection: { status: "solid", volumeCount: 1, surfaceCount: 7, orphanSurfaceCount: 0, openBoundaryCurveCount: 0, surfaceMeshValid: true, repairable: false }
    });
    expect(gmsh.loads).toBe(0);
  });

  it.each([
    ["an empty file", { solids: 0, faces: 0 }, "import_failed"],
    ["no solid", { solids: 0, looseFaces: 7 }, "no_solid_volume"],
    ["a flat solid", { hasSolidWithoutVolume: true }, "degenerate_volume"],
    ["a loose face", { looseFaces: 1 }, "orphan_surfaces"],
    ["a face that is not complete in the file", { unreadFaces: 1 }, "orphan_surfaces"]
  ])("takes %s as an answer about the part, without Gmsh", async (_, change, issue) => {
    const { inspection, answeredBy } = await inspect(readerThat({ checkStep: () => ({ ...HEALTHY, ...change }) }));
    expect(inspection.issue).toBe(issue);
    expect(answeredBy).toEqual({ name: "openfea" });
    expect(gmsh.loads).toBe(0);
  });

  it.each<[string, (() => Promise<CadReader>) | undefined, string]>([
    ["does not support the file", readerThat({ checkStep: () => { throw new CadRefusal("unsupported", "the file holds a BLOCK"); } }), "unsupported"],
    ["calls the file damaged", readerThat({ checkStep: () => { throw new CadRefusal("damaged", "#53 refers to #52, which the file does not state"); } }), "damaged"],
    ["could not read the file", readerThat({ checkStep: () => { throw new CadRefusal("unreadable", "unknown surface"); } }), "unreadable"],
    ["gave a face no triangles", readerThat({ checkStep: () => { throw new CadRefusal("untriangulated", "face 3"); } }), "untriangulated"],
    ["broke down", readerThat({ checkStep: () => { throw new WebAssembly.RuntimeError("unreachable"); } }), "stopped"],
    ["could not be loaded", () => Promise.reject(new Error("its program was not found (HTTP 404)")), "stopped"],
    ["has no check", readerThat({}), "unsupported"],
    ["is not there", undefined, "unsupported"]
  ])("asks Gmsh, and calls nothing damaged, when ours %s", async (_, loadReader, code) => {
    const { inspection, answeredBy } = await inspect(loadReader);
    expect(gmsh.loads).toBe(1);
    expect(answeredBy).toMatchObject({ name: "gmsh", reason: { code } });
    expect(inspection).toEqual(await intake.inspectStepGeometry(new Uint8Array(BLOCK)));
    expect(inspection).toMatchObject({ status: "solid", volumeCount: 1, surfaceCount: 7 });
  });

  it("gives the picture with one inclusive range of triangles per face", async () => {
    const solid = { positions: new Float32Array(12), indices: new Uint32Array(12), faceOffsets: new Uint32Array([0, 3, 12]) };
    const sheets = { positions: new Float32Array(9), indices: new Uint32Array(3), faceOffsets: new Uint32Array([0, 3]) };
    const checkStep = vi.fn((_: Uint8Array, { triangles }: { triangles: boolean }) => ({ ...HEALTHY, looseFaces: 1, bodies: triangles ? [solid, sheets] : [] }));
    const { surfacePreview } = await inspect(readerThat({ checkStep }), { preview: true });
    expect(surfacePreview!.meshes.map(({ name, faceRanges }) => ({ name, faceRanges }))).toEqual([
      { name: "STEP body 1", faceRanges: [{ first: 0, last: 0 }, { first: 1, last: 3 }] },
      { name: "STEP surfaces", faceRanges: [{ first: 0, last: 0 }] }
    ]);
    expect(await inspect(readerThat({ checkStep }))).not.toHaveProperty("surfacePreview");
    expect(gmsh.loads).toBe(0);
  });

  it("refuses an empty file before it loads anything", async () => {
    const load = vi.fn();
    await expect(inspect(load, { content: new Uint8Array(0) })).rejects.toMatchObject({ name: "StepGeometryError", message: "STEP input must be between 1 byte and 32 MiB." });
    expect(load).not.toHaveBeenCalled();
    expect(gmsh.loads).toBe(0);
  });
});

describe("a healthy STEP part with the committed cad.wasm", { timeout: 60_000 }, () => {
  const load = () => createCadReader(readFileSync(new URL("../../../../libs/openfea-cad/src/generated/cad.wasm", import.meta.url)));

  it.each([
    ["box-with-bore.step", 7],
    ["filleted-block.step", 26],
    ["seed-holder-tray.step", 67]
  ])("does not load Gmsh for %s", async (name, surfaceCount) => {
    const content = readFileSync(new URL(`../../../../libs/openfea-mesh-intake/fixtures/${name}`, import.meta.url));
    const { inspection, answeredBy } = await inspect(load, { content });
    expect(inspection).toMatchObject({ status: "solid", volumeCount: 1, surfaceCount, orphanSurfaceCount: 0 });
    expect(answeredBy).toEqual({ name: "openfea" });
    expect(gmsh.loads).toBe(0);
  });

  // There is no room for our repair in the app as long as Gmsh is in it.
  const damaged = (from: RegExp, to: string) => {
    const text = BLOCK.toString("utf8");
    const result = text.replace(from, to);
    expect(result).not.toBe(text);
    return Buffer.from(result);
  };
  const areaOf = ({ positions, indices, faceRanges }: { positions: ArrayLike<number>; indices: ArrayLike<number>; faceRanges: Array<{ first: number; last: number }> }, face: number) => {
    let area = 0;
    for (let triangle = faceRanges[face]!.first; triangle <= faceRanges[face]!.last; triangle++) {
      const [a, b, c] = [0, 1, 2].map((corner) => [0, 1, 2].map((axis) => positions[3 * indices[3 * triangle + corner]! + axis]!)) as [number[], number[], number[]];
      const [u, v] = [b.map((value, axis) => value - a[axis]!), c.map((value, axis) => value - a[axis]!)] as [number[], number[]];
      area += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    }
    return area;
  };

  it("leaves a part to Gmsh in which the edges of a face are out of order, and takes its picture from there", async () => {
    const content = damaged(/(#19\s*=\s*EDGE_LOOP\('',\()#20,#55,#83,#111/, "$1#20,#83,#55,#111");
    const { inspection, surfacePreview, answeredBy } = await inspect(load, { content, preview: true });
    expect(answeredBy).toMatchObject({ name: "gmsh", reason: { code: "unsupported" } });
    expect(gmsh.loads).toBeGreaterThan(0);
    // Gmsh sorts them. Ours drew 1,200 mm² for the face of 20 x 40 mm.
    expect(inspection).toMatchObject({ status: "solid", surfaceCount: 7 });
    expect(areaOf(surfacePreview!.meshes[0]!, 0)).toBeCloseTo(800, 3);
  });

  it("leaves a part to Gmsh with a surface beside the solid that ours does not count", async () => {
    const content = damaged(/ADVANCED_BREP_SHAPE_REPRESENTATION\('',\(#11,#15\),#429\);/, `SHAPE_REPRESENTATION('',(#11,#15,#9006),#429);
#9000=CARTESIAN_POINT('',(100.,0.,0.));#9001=DIRECTION('',(0.,0.,1.));#9002=DIRECTION('',(1.,0.,0.));#9003=AXIS2_PLACEMENT_3D('',#9000,#9001,#9002);
#9004=PLANE('',#9003);#9005=RECTANGULAR_TRIMMED_SURFACE('',#9004,0.,10.,0.,10.,.T.,.T.);#9006=GEOMETRIC_SET('',(#9005));`);
    const { inspection, answeredBy } = await inspect(load, { content });
    expect(answeredBy).toMatchObject({ name: "gmsh", reason: { code: "unsupported" } });
    expect(inspection).toMatchObject({ status: "open_shell", issue: "orphan_surfaces", surfaceCount: 8, orphanSurfaceCount: 1 });
  });

  it("still asks Gmsh to close the gaps of a part", async () => {
    const { answeredBy, repair: report } = await repair(load);
    expect(answeredBy).toMatchObject({ name: "gmsh", reason: { code: "unsupported" } });
    expect(gmsh.loads).toBe(1);
    expect(report).toMatchObject({ method: "heal", originalVolumeCount: 1, repairedVolumeCount: 1 });
  });
});

describe("closing the gaps of a STEP part", { timeout: 60_000 }, () => {
  it("does not load Gmsh when ours does it", async () => {
    expect(await repair(readerThat({ repairStep: () => CLOSED }))).toEqual({
      answeredBy: { name: "openfea" },
      stepContent: CLOSED.step,
      inspection: { status: "solid", volumeCount: 1, surfaceCount: 6, orphanSurfaceCount: 0, openBoundaryCurveCount: 0, surfaceMeshValid: true, repairable: false },
      repair: {
        method: "heal_and_cap", profile: "explicit", toleranceMm: 0.0175, cappedSurfaceCount: 1, originalVolumeCount: 0, repairedVolumeCount: 1,
        originalOpenBoundaryCurveCount: 4, repairedOpenBoundaryCurveCount: 0, originalOrphanSurfaceCount: 5, repairedOrphanSurfaceCount: 0,
        repairedVolumeMm3: 960, relativeBoundsChange: 0
      }
    });
    expect(gmsh.loads).toBe(0);
  });

  it("accepts a guess, and says what it guessed", async () => {
    const answer = await repair(readerThat({ repairStep: () => ({ ...CLOSED, doubts: ["curved-face"] }) }));
    expect(answer.repair.doubts).toEqual(["curved-face"]);
    expect(answer.inspection.status).toBe("solid");
    expect(gmsh.loads).toBe(0);
  });

  it.each([
    ["it stays open", { after: { ...CLOSED.after, solids: 0, volume: null } }, "still has open faces"],
    ["it became another part", { after: { ...CLOSED.after, diagonal: 18 } }, "changed the part too much"]
  ])("says that %s, without Gmsh", async (_, change, message) => {
    await expect(repair(readerThat({ repairStep: () => ({ ...CLOSED, ...change }) }))).rejects.toMatchObject({ name: "StepGeometryError", message: expect.stringContaining(message) });
    expect(gmsh.loads).toBe(0);
  });

  it("asks Gmsh when ours can not do it", async () => {
    const { answeredBy, repair: report, stepContent } = await repair(readerThat({ repairStep: () => { throw new CadRefusal("unsupported", "the opening is not flat"); } }));
    expect(gmsh.loads).toBe(1);
    expect(answeredBy).toEqual({ name: "gmsh", reason: { code: "unsupported", message: "ours gave none: the opening is not flat" } });
    expect(report).toMatchObject({ method: "heal", repairedVolumeCount: 1 });
    expect(stepContent.length).toBeGreaterThan(1000);
  });
});
