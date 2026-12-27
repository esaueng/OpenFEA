import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OcctImportResult } from "occt-import-js";
import type { CadBody } from "@openfea/cad";
import { displayMeshOf } from "@openfea/cad/agreement";

const remus = vi.fn<(content: Uint8Array, lod: string) => Promise<CadBody[]>>();
const openCascade = vi.fn<(content: Uint8Array, lod: string) => Promise<OcctImportResult>>();
vi.mock("./workers/stepRemusWorkerClient", () => ({ readStepFileWithRemus: remus }));
vi.mock("./workers/stepDisplayWorkerClient", () => ({ readStepFileInDisplayWorker: openCascade, StepReaderStopped: class extends Error {} }));

/** A box whose faces come in the given order, with two triangles each. */
function box(order = [0, 1, 2, 3, 4, 5], height = 30): CadBody {
  const [x, y, z] = [10, 20, height];
  const faces = [
    [[0, 0, 0], [0, y, 0], [x, y, 0], [x, 0, 0]],
    [[0, 0, z], [x, 0, z], [x, y, z], [0, y, z]],
    [[0, 0, 0], [x, 0, 0], [x, 0, z], [0, 0, z]],
    [[0, y, 0], [0, y, z], [x, y, z], [x, y, 0]],
    [[0, 0, 0], [0, 0, z], [0, y, z], [0, y, 0]],
    [[x, 0, 0], [x, y, 0], [x, y, z], [x, 0, z]]
  ];
  return {
    name: "Box",
    positions: Float32Array.from(order.flatMap((face) => faces[face]!.flat())),
    normals: new Float32Array(72),
    indices: Uint32Array.from(order.flatMap((_, face) => [0, 1, 2, 0, 2, 3].map((corner) => 4 * face + corner))),
    faceOffsets: Uint32Array.from([0, 6, 12, 18, 24, 30, 36]),
    surfaces: order.map(() => ({ kind: "plane" as const }))
  };
}

const reference = (): OcctImportResult => ({ success: true, meshes: [displayMeshOf(box())] });
const content = new Uint8Array([1, 2, 3]);

async function fresh() {
  vi.resetModules();
  const [{ readStepFile }, choice] = [await import("./stepReader"), await import("./stepReaderChoice")];
  return { readStepFile, report: choice.stepReaderReport };
}

beforeEach(() => {
  remus.mockReset();
  openCascade.mockReset().mockImplementation(async () => reference());
});

describe("reading a STEP file", () => {
  it("leaves Remus alone unless it is switched on", async () => {
    const { readStepFile, report } = await fresh();
    await readStepFile("QUJD", content);
    expect(remus).not.toHaveBeenCalled();
    expect(report()).toBeNull();
  });

  it("uses Remus when it finds the same faces in the same order", async () => {
    const found = box();
    remus.mockResolvedValue([found]);
    const { readStepFile, report } = await fresh();
    const result = await readStepFile("QUJD", content, "detailed", "remus");
    expect(result.meshes![0]!.attributes!.position!.array).toBe(found.positions);
    expect(report()).toEqual({ reader: "remus", lod: "detailed" });
  });

  it.each([
    ["two faces trade places", async () => [box([1, 0, 2, 3, 4, 5])], "body 1, face 1"],
    ["the part has another size", async () => [box(undefined, 31)], "the size or the place of the part"],
    ["a body is missing", async () => [], "1 and 0 bodies"],
    ["Remus refuses the file", async () => { throw new Error("no solid bodies"); }, "Remus did not read the file: no solid bodies"]
  ])("keeps OpenCASCADE when %s", async (_, answer, reason) => {
    remus.mockImplementation(answer);
    const { readStepFile, report } = await fresh();
    const result = await readStepFile("QUJD", content, "detailed", "remus");
    expect(result).toEqual(reference());
    expect(report()).toMatchObject({ reader: "opencascade", reason: expect.stringContaining(reason) });
  });

  it("reads once for the view and the faces to pick", async () => {
    remus.mockResolvedValue([box()]);
    const { readStepFile } = await fresh();
    const [view, faces] = await Promise.all([readStepFile("QUJD", content, "detailed", "remus"), readStepFile("QUJD", content, "detailed", "remus")]);
    expect(faces).toBe(view);
    expect(openCascade).toHaveBeenCalledTimes(1);
  });

  // The faces of the first read may still be in use, and triangles are counted per reader.
  it("never changes the reader of a file it has read before", async () => {
    const { readStepFile } = await fresh();
    remus.mockRejectedValueOnce(new Error("it took longer than 20 seconds")).mockResolvedValue([box()]);
    await readStepFile("QUJD", content, "detailed", "remus");
    await readStepFile("REVG", content, "detailed", "remus");
    expect(await readStepFile("QUJD", content, "detailed", "remus")).toEqual(reference());
    expect(remus).toHaveBeenCalledTimes(2);

    remus.mockRejectedValueOnce(new Error("it took longer than 20 seconds"));
    await expect(readStepFile("REVG", content, "detailed", "remus")).rejects.toThrow("Load the page again");
  });

  // The view and the faces to pick of a part can be asked for at different times, with another part between.
  it("shares a read that is not finished, whatever was opened since", async () => {
    let finish = (_: CadBody[]): void => undefined;
    remus.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce([box()]).mockRejectedValue(new Error("stopped"));
    const { readStepFile, report } = await fresh();
    const faces = readStepFile("QUJD", content, "detailed", "remus");
    await readStepFile("REVG", content, "detailed", "remus");
    const view = readStepFile("QUJD", content, "detailed", "remus");
    finish([box([1, 0, 2, 3, 4, 5])]);
    expect(await faces).toBe(await view);
    expect(remus).toHaveBeenCalledTimes(2);
    expect(report()).toMatchObject({ reader: "opencascade", reason: expect.stringContaining("body 1, face 1") });
  });

  it("reports on the part that was opened last, also when it was read before", async () => {
    remus.mockRejectedValueOnce(new Error("no solid bodies")).mockResolvedValue([box()]);
    const { readStepFile, report } = await fresh();
    await readStepFile("QUJD", content, "detailed", "remus");
    const refused = report();
    await readStepFile("REVG", content, "detailed", "remus");
    expect(report()).toEqual({ reader: "remus", lod: "detailed" });
    await readStepFile("QUJD", content, "detailed", "remus");
    expect(report()).toEqual(refused);
    expect(refused).toMatchObject({ reader: "opencascade", reason: expect.stringContaining("no solid bodies") });

    // A slow read of a part that is no longer open does not change it.
    let finish = (): void => undefined;
    openCascade.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve(reference()); }));
    const slow = readStepFile("R0hJ", content, "detailed", "remus");
    await readStepFile("QUJD", content, "detailed", "remus");
    finish();
    await slow;
    expect(report()).toEqual(refused);
  });

  it("compares a part once", async () => {
    remus.mockResolvedValue([box()]);
    const { readStepFile } = await fresh();
    await readStepFile("QUJD", content, "detailed", "remus");
    await readStepFile("REVG", content, "detailed", "remus");
    await readStepFile("QUJD", content, "detailed", "remus");
    expect(remus).toHaveBeenCalledTimes(3);
    expect(openCascade).toHaveBeenCalledTimes(2);
  });

  it("does not report on a file that gives no part", async () => {
    remus.mockResolvedValue([box()]);
    let finish = (): void => undefined;
    openCascade.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve(reference()); })).mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true, meshes: [] });
    const { readStepFile, report } = await fresh();
    const open = readStepFile("QUJD", content, "detailed", "remus");
    expect(await readStepFile("REVG", content, "detailed", "remus")).toEqual({ success: false });
    expect(await readStepFile("R0hJ", content, "detailed", "remus")).toEqual({ success: true, meshes: [] });
    expect(report()).toBeNull();
    finish();
    await open;
    expect(report()).toEqual({ reader: "remus", lod: "detailed" });
  });

  it("passes on that OpenCASCADE could not start", async () => {
    remus.mockResolvedValue([box()]);
    openCascade.mockRejectedValue(new Error("stopped"));
    const { readStepFile } = await fresh();
    await expect(readStepFile("QUJD", content, "detailed", "remus")).rejects.toThrow("stopped");
  });
});
