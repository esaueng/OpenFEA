// The check of a STEP part and the repair of its gaps, as the mesh worker answers
// them. Most tests replace our reader; the last ones use the committed file and
// hold it against Gmsh.
import { readFileSync } from "node:fs";
import { CadRefusal, createCadReader, type CadReader, type StepCheck, type StepRepair } from "@openfea/cad";
import * as intake from "@openfea/mesh-intake";
import { inspectStepGeometry, repairStepGeometry } from "@openfea/mesh-intake/gmsh";
import { describe, expect, it, vi } from "vitest";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { stepAttributionForRegistry, stepFaceRegistryFromBase64 } from "../stepFaces";
import { runMeshOperation } from "./meshOperations";
import type { MeshWorkerResults } from "./meshProtocol";

vi.mock("./stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtimportjs } = await import("occt-import-js");
    return readStepFileForDisplay(await occtimportjs(), content);
  }
}));

const BLOCK = readFileSync(new URL("../../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step", import.meta.url));
const HEALTHY: StepCheck = { solids: 1, faces: 7, looseFaces: 0, openEdges: 0, unreadFaces: 0, hasSolidWithoutVolume: false, insideOutSolids: 0, mixedSolids: 0, bodies: [] };
const CLOSED: StepRepair = {
  step: new Uint8Array([1, 2, 3]), tolerance: 0.0175, caps: 1, doubts: [],
  before: { solids: 0, openEdges: 4, looseFaces: 5, volume: null, diagonal: 17.5 },
  after: { solids: 1, openEdges: 0, looseFaces: 0, volume: 960, diagonal: 17.5, faces: 6, hasSolidWithoutVolume: false }
};

const contentOf = (bytes: Uint8Array) => Uint8Array.from(bytes).buffer;
const readerThat = (does: Partial<CadReader>) => async () => does as CadReader;
const inspect = (loadReader: () => Promise<CadReader>, { content = BLOCK as Uint8Array, preview = false } = {}) =>
  runMeshOperation(intake, { id: "1", operation: "inspectStepFile", payload: { stepContent: contentOf(content), includeSurfacePreview: preview } }, () => {}, loadReader) as Promise<MeshWorkerResults["inspectStepFile"]>;
const repair = (loadReader: () => Promise<CadReader>, content: Uint8Array = BLOCK) =>
  runMeshOperation(intake, { id: "1", operation: "repairStepFile", payload: { stepContent: contentOf(content) } }, () => {}, loadReader) as Promise<MeshWorkerResults["repairStepFile"]>;

describe("the check of a STEP part", { timeout: 60_000 }, () => {
  it("says that it is a closed solid", async () => {
    const answer = await inspect(readerThat({ checkStep: () => HEALTHY }));
    expect(answer).toEqual({
      inspection: { status: "solid", volumeCount: 1, surfaceCount: 7, orphanSurfaceCount: 0, openBoundaryCurveCount: 0, surfaceMeshValid: true, repairable: false }
    });
  });

  it.each([
    ["an empty file", { solids: 0, faces: 0 }, "import_failed"],
    ["no solid", { solids: 0, looseFaces: 7 }, "no_solid_volume"],
    ["a flat solid", { hasSolidWithoutVolume: true }, "degenerate_volume"],
    ["a solid that is inside out", { insideOutSolids: 1 }, "inside_out"],
    ["a solid that is so in part", { mixedSolids: 1 }, "mixed_sides"],
    ["a loose face", { looseFaces: 1 }, "orphan_surfaces"],
    ["a face that is not complete in the file", { unreadFaces: 1 }, "orphan_surfaces"]
  ])("takes %s as an answer about the part", async (_, change, issue) => {
    const { inspection } = await inspect(readerThat({ checkStep: () => ({ ...HEALTHY, ...change }) }));
    expect(inspection.issue).toBe(issue);
  });

  it.each(["unsupported", "damaged", "unreadable", "untriangulated"] as const)("is not an answer about the part when the reader says %s", async (code) => {
    const refusal = new CadRefusal(code, "#53 refers to #52");
    await expect(inspect(readerThat({ checkStep: () => { throw refusal; } }))).rejects.toBe(refusal);
  });

  it("fails when the reader could not be loaded", async () => {
    const error = new Error("A part of OpenFEA could not be loaded (HTTP 404).");
    await expect(inspect(() => Promise.reject(error))).rejects.toBe(error);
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
  });

  it("refuses an empty file before it loads anything", async () => {
    const load = vi.fn();
    await expect(inspect(load, { content: new Uint8Array(0) })).rejects.toMatchObject({ name: "StepGeometryError", message: "STEP input must be between 1 byte and 32 MiB." });
    expect(load).not.toHaveBeenCalled();
  });
});

describe("closing the gaps of a STEP part", { timeout: 60_000 }, () => {
  it("tells what was done", async () => {
    expect(await repair(readerThat({ repairStep: () => CLOSED }))).toEqual({
      stepContent: CLOSED.step,
      inspection: { status: "solid", volumeCount: 1, surfaceCount: 6, orphanSurfaceCount: 0, openBoundaryCurveCount: 0, surfaceMeshValid: true, repairable: false },
      repair: {
        method: "heal_and_cap", profile: "explicit", toleranceMm: 0.0175, cappedSurfaceCount: 1, originalVolumeCount: 0, repairedVolumeCount: 1,
        originalOpenBoundaryCurveCount: 4, repairedOpenBoundaryCurveCount: 0, originalOrphanSurfaceCount: 5, repairedOrphanSurfaceCount: 0,
        repairedVolumeMm3: 960, relativeBoundsChange: 0
      }
    });
  });

  it("accepts a guess, and says what it guessed", async () => {
    const answer = await repair(readerThat({ repairStep: () => ({ ...CLOSED, doubts: ["curved-face"] }) }));
    expect(answer.repair.doubts).toEqual(["curved-face"]);
    expect(answer.inspection.status).toBe("solid");
  });

  it.each([
    ["it stays open", { after: { ...CLOSED.after, solids: 0, volume: null } }, "still has open faces"],
    ["it became another part", { after: { ...CLOSED.after, diagonal: 18 } }, "changed the part too much"]
  ])("says that %s", async (_, change, message) => {
    await expect(repair(readerThat({ repairStep: () => ({ ...CLOSED, ...change }) }))).rejects.toMatchObject({ name: "StepGeometryError", message: expect.stringContaining(message) });
  });

  it("passes on that it can not be done", async () => {
    const refusal = new CadRefusal("unsupported", "the opening is not flat");
    await expect(repair(readerThat({ repairStep: () => { throw refusal; } }))).rejects.toBe(refusal);
  });
});

describe("the committed cad.wasm", { timeout: 60_000 }, () => {
  const load = () => createCadReader(readFileSync(new URL("../../../../libs/openfea-cad/src/generated/cad.wasm", import.meta.url)));

  it.each([
    ["box-with-bore.step", 7],
    ["filleted-block.step", 26],
    ["seed-holder-tray.step", 67]
  ])("says the same as Gmsh about the healthy %s", async (name, surfaceCount) => {
    const content = readFileSync(new URL(`../../../../libs/openfea-mesh-intake/fixtures/${name}`, import.meta.url));
    const { inspection } = await inspect(load, { content });
    expect(inspection).toMatchObject({ status: "solid", volumeCount: 1, surfaceCount, orphanSurfaceCount: 0 });
    // Gmsh also counts edges without a length, where a rounded corner closes.
    expect(inspection).toEqual({ ...await inspectStepGeometry(new Uint8Array(content)), openBoundaryCurveCount: 0 });
  });

  const damaged = (from: RegExp, to: string) => {
    const text = BLOCK.toString("utf8");
    const result = text.replace(from, to);
    expect(result).not.toBe(text);
    return Buffer.from(result);
  };

  it.each<[string, Buffer]>([
    // Ours drew 1,200 mm² for the face of 20 x 40 mm.
    ["with the edges of a face out of order", damaged(/(#19\s*=\s*EDGE_LOOP\('',\()#20,#55,#83,#111/, "$1#20,#83,#55,#111")],
    ["with a surface beside the solid that it does not count", damaged(/ADVANCED_BREP_SHAPE_REPRESENTATION\('',\(#11,#15\),#429\);/, `SHAPE_REPRESENTATION('',(#11,#15,#9006),#429);
#9000=CARTESIAN_POINT('',(100.,0.,0.));#9001=DIRECTION('',(0.,0.,1.));#9002=DIRECTION('',(1.,0.,0.));#9003=AXIS2_PLACEMENT_3D('',#9000,#9001,#9002);
#9004=PLANE('',#9003);#9005=RECTANGULAR_TRIMMED_SURFACE('',#9004,0.,10.,0.,10.,.T.,.T.);#9006=GEOMETRIC_SET('',(#9005));`)]
  ])("does not judge a part %s", async (_, content) => {
    await expect(inspect(load, { content, preview: true })).rejects.toMatchObject({ name: "CadRefusal", code: "unsupported" });
  });

  it("turns a part round that is inside out, and meshes it then", async () => {
    const content = Buffer.from(BLOCK.toString("utf8").replace(/(=\s*ADVANCED_FACE\([^;]*\.)([TF])(\.\))/g, (_, head: string, sense: string, tail: string) => `${head}${sense === "T" ? "F" : "T"}${tail}`));
    expect((await inspect(load, { content })).inspection).toMatchObject({ repairable: true, issue: "inside_out" });
    const mesh = async (part: Uint8Array) => {
      const attribution = stepAttributionForRegistry(await stepFaceRegistryFromBase64(Buffer.from(part).toString("base64")));
      const payload = { stepContent: contentOf(part), attribution, ownMesher: { sizeMm: 6, minSizeMm: 1.2, maxNodes: 100_000 } };
      return runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, load) as Promise<MeshWorkerResults["meshStepFile"]>;
    };
    await expect(mesh(content)).rejects.toMatchObject({ code: "inside-out" });
    const { stepContent, repair: { doubts, repairedVolumeMm3 }, inspection } = await repair(load, content);
    expect({ doubts, status: inspection.status }).toEqual({ doubts: ["turned-solids"], status: "solid" });
    // Gmsh does not look at the normals, and meshed the part as it came.
    const gmsh = await repairStepGeometry(new Uint8Array(content));
    expect(Math.abs(repairedVolumeMm3! / gmsh.repair.repairedVolumeMm3! - 1)).toBeLessThan(0.002);
    expect((await inspect(load, { content: stepContent })).inspection).toMatchObject({ status: "solid", surfaceCount: 7 });
    expect((await mesh(stepContent)).mesher).toBe("openfea");
  });

  it("closes a part without one of its faces, to the size that Gmsh gives it", async () => {
    // The flat face of 20 x 40 mm at one end is missing.
    const content = damaged(/(CLOSED_SHELL\('',\()#17,/, "$1");
    expect((await inspect(load, { content })).inspection.status).not.toBe("solid");
    const ours = await repair(load, content);
    const gmsh = await repairStepGeometry(new Uint8Array(content));
    expect(ours.inspection).toMatchObject({ status: "solid", volumeCount: 1, openBoundaryCurveCount: 0 });
    // Ours adds up triangles, which take a little off the hole.
    expect(Math.abs(ours.repair.repairedVolumeMm3! / gmsh.repair.repairedVolumeMm3! - 1)).toBeLessThan(0.002);
    expect((await inspect(load, { content: ours.stepContent })).inspection).toMatchObject({ status: "solid", surfaceCount: 7 });
  });
});
