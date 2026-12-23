import type { ResultField, ResultSummary } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import type { SolverSurfaceMesh } from "./projectFile";
import { createRunCopy, packCasePicture, packSurface, pictureBytes, resultDataOfPicture } from "./runCopy";
import { setupFingerprint } from "./state/runInputs";
import { dynamicResults, sampleProject, staticResults } from "./state/testSupport";

const { project, displayModel, study } = await sampleProject();
const { summary, fields: ownFields, surfaceMesh: ownSurface } = staticResults("run-1", 60);
const surfaceMesh: SolverSurfaceMesh = { ...ownSurface!, distancesMm: { corner: [0.1, 5, 9] } };
const vectors: ResultField["vectors"] = [[0, 0, 0], [0.003, 0, 0.004], [0, 0.006, 0.008]];
const fields = ownFields.map((field) => (field.type === "displacement" ? { ...field, vectors } : field));
const field = (patch: Partial<ResultField>): ResultField => ({ ...ownFields[0]!, id: `${patch.type}-${patch.component}-${patch.modeIndex}`, ...patch });
const copyWith = (ofCase: ResultSummary) => createRunCopy({ runId: "run-1", project, study, displayModel }, [{ id: "", name: "", summary: ofCase }], undefined);

/** Packed and read back. */
function drawn(solved: { summary: ResultSummary; fields: ResultField[] }, surface = surfaceMesh) {
  const copy = copyWith(solved.summary);
  return resultDataOfPicture(copy, copy.cases[0]!, packSurface(surface), packCasePicture(solved, surface)!);
}

describe("the picture of a run", () => {
  test("comes back with the surface, the distances and the values drawn on it", () => {
    const { surfaceMesh: surface, fields: read } = drawn({ summary, fields });
    expect(surface).toMatchObject({ id: "surface", nodes: ownSurface!.nodes, triangles: ownSurface!.triangles });
    expect(surface!.distancesMm!.corner![0]).toBeCloseTo(0.1, 6);
    // Nothing of the volume is left to look up.
    expect(surface).not.toHaveProperty("nodeMap");
    const displacement = read.find(({ type }) => type === "displacement")!;
    displacement.vectors!.flat().forEach((value, index) => expect(value).toBeCloseTo(vectors.flat()[index]!, 8));
    expect(displacement.values.map((value) => Number(value.toPrecision(6)))).toEqual([0, 0.005, 0.01]);
    expect(read.find(({ type }) => type === "stress")!.values).toEqual([1, 2, 60]);
  });

  test("leaves out what is not drawn on the surface", () => {
    const others = [
      field({ type: "stress", component: "max_shear" }),
      field({ type: "velocity", units: "mm/s" }),
      field({ type: "stress", component: "von_mises", location: "element" }),
      field({ type: "displacement", surfaceMeshRef: "another surface" })
    ];
    expect(packCasePicture({ summary, fields: [...fields, ...others] }, surfaceMesh)!.fields.map(({ type }) => type)).toEqual(["stress", "displacement"]);
    expect(packCasePicture({ summary, fields: others }, surfaceMesh)).toBeNull();
  });

  test("stores the safety factor only where it is not the strength over the stress", () => {
    const factors = (...values: number[]) => field({ type: "safety_factor", component: undefined, units: "", values, min: Math.min(...values), max: Math.max(...values) });
    const typesWith = (...values: number[]) => packCasePicture({ summary, fields: [...fields, factors(...values)] }, surfaceMesh)!.fields.map(({ type }) => type);
    const derived = drawn({ summary, fields }).fields.find(({ type }) => type === "safety_factor")!;
    expect(derived.values.at(-1)).toBeCloseTo(276 / 60, 5);
    expect(typesWith(...derived.values)).toEqual(["stress", "displacement"]);
    // A part of two materials.
    expect(typesWith(...derived.values.slice(0, 2), 1.5)).toEqual(["stress", "displacement", "safety_factor"]);
  });

  test("of a run over time is the moment of its highest stress, with the range of that moment", () => {
    const { summary: ofRun, fields: frames, surfaceMesh: surface } = dynamicResults("run-1");
    const wholeRun = frames.map((frame) => ({ ...frame, min: 0, max: 99 }));
    const read = drawn({ summary: ofRun, fields: wholeRun }, surface!);
    expect(read.fields.filter(({ type }) => type !== "safety_factor").map(({ type, timeSeconds, min, max }) => [type, timeSeconds, min, max])).toEqual([["stress", 0.015, 0, 4], ["displacement", 0.015, 0, 0.01]]);
    expect(read.fields.every(({ frameIndex }) => frameIndex === undefined)).toBe(true);
  });

  test("of a mode analysis is its first shape", () => {
    const modal = { analysisType: "modal_analysis", modes: [{ modeIndex: 1, frequencyHz: 10 }, { modeIndex: 2, frequencyHz: 20 }] } as unknown as ResultSummary;
    const shapes = [1, 2].map((modeIndex) => field({ type: "mode_shape", component: undefined, modeIndex, vectors }));
    expect(packCasePicture({ summary: modal, fields: shapes }, surfaceMesh)!.fields.map(({ type, modeIndex }) => [type, modeIndex])).toEqual([["mode_shape", 1]]);
  });

  test("a surface of an earlier version has no distances", () => {
    expect(drawn({ summary, fields }, ownSurface!).surfaceMesh).not.toHaveProperty("distancesMm");
  });

  test("counts the bytes of its arrays", () => {
    expect(pictureBytes(packSurface(surfaceMesh))).toBe(3 * 12 + 12 + 12);
    // A stress and three parts of a movement for each of three nodes.
    expect(pictureBytes(packCasePicture({ summary, fields }, surfaceMesh)!)).toBe(3 * 16);
  });
});

test("a copy has the setup without its mesh and its files, and still tells which setup it was", () => {
  const content = "c29saWQ=".repeat(1000);
  const withFile = { ...displayModel, nativeCad: { format: "step", filename: "part.step", contentBase64: content } } as unknown as typeof displayModel;
  const meshed = { ...study, meshSettings: { ...study.meshSettings, summary: { ...study.meshSettings.summary, artifacts: { mesh: "m".repeat(5000) } } } } as unknown as typeof study;
  const copy = createRunCopy({ runId: "run-1", project, study: meshed, displayModel: withFile }, [], undefined);
  const text = JSON.stringify(copy);
  expect(text).not.toContain(content);
  expect(text).not.toContain("mmmmmmmmmm");
  expect(copy.setupFingerprint).toBe(setupFingerprint(project, meshed, withFile));
  expect(setupFingerprint(copy.project as typeof project, copy.study, copy.displayModel)).toBe(copy.setupFingerprint);
});
