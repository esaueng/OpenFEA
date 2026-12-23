import { bracketDisplayModel } from "@openfea/samples";
import type { DisplayFace, DisplayModel } from "@openfea/schema";
import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { BLOCK_SAMPLE_FACES, PAYLOAD_FACE_ID } from "../../blockSampleGeometry";
import { BRACKET_DISPLAY_FACES } from "../../bracketDisplayGeometry";
import { modelDirectionToViewerSpace } from "../../modelOrientation";
import { sampleProject } from "../../state/testSupport";
import type { StepFaceRegistry } from "../../stepFaces";
import type { UnitSystem } from "../../unitDisplay";
import { faceNames, faceNameText, nextFace } from "./faceNames";
import { getViewCubeFaceDescriptors } from "./gizmo/viewCubeLayout";
import { partFaces } from "./results/solvedFaces";

/** Display units per millimetre. */
const SCALE = 0.05;
const flat = (id: string, center: [number, number, number], normal: [number, number, number]): DisplayFace => ({ id, label: `${id} planar face`, color: "#ffffff", center, normal, stressValue: 0, area: 200, surfaceType: "planar" });

/** A part of flat faces, each given with its corners in millimetres. */
function stepPart(faces: Array<{ face: DisplayFace; corners: number[][] }>) {
  const positions = faces.flatMap(({ corners }) => corners.flat());
  const indices: number[] = [];
  const faceRanges: Array<{ first: number; last: number }> = [];
  let start = 0;
  for (const { corners } of faces) {
    const first = indices.length / 3;
    for (let corner = 2; corner < corners.length; corner += 1) indices.push(start, start + corner - 1, start + corner);
    faceRanges.push({ first, last: indices.length / 3 - 1 });
    start += corners.length;
  }
  const registry = { meshes: [{ positions, indices, faceRanges }], normalization: { scale: SCALE, offset: [0, 0, 0] } } as unknown as StepFaceRegistry;
  const displayModel = { id: "part", name: "Part", bodyCount: 1, nativeCad: { format: "step" }, faces: faces.map(({ face }) => face) } as unknown as DisplayModel;
  return (unitSystem: UnitSystem = "SI") => {
    const nameOf = faceNames({ displayModel, part: partFaces("uploaded", registry), registry, unitSystem });
    return displayModel.faces.map((face) => faceNameText(nameOf(face)));
  };
}

const rectangle = (length: number, width: number, height: number) => [[0, 0, height], [length, 0, height], [length, width, height], [0, width, height]];
const disc = (radius: number, height: number) => Array.from({ length: 48 }, (_, at) => [radius * Math.cos(at / 48 * 2 * Math.PI), radius * Math.sin(at / 48 * 2 * Math.PI), height]);

describe("the name of a face", () => {
  test("is its side of the view cube with its length and width, longest first", () => {
    const names = stepPart([
      { face: flat("step-face-0", [1, 1.5, 0], [0, 0, -1]), corners: rectangle(40, 60, 0) },
      { face: flat("step-face-1", [1, 1.5, 0.5], [0, 0, 1]), corners: rectangle(40, 60, 10) },
      // It looks up too, but lies below the top.
      { face: flat("step-face-2", [1, 1.5, 0.25], [0, 0, 1]), corners: rectangle(10, 5, 5) }
    ]);
    expect(names()).toEqual(["Bottom, 60 × 40 mm", "Top, 60 × 40 mm", "Flat face, 10 × 5 mm"]);
    expect(names("US")[0]).toBe("Bottom, 2.362 × 1.575 in");
  });

  test("has one width when it is round, and the width along its own edges when it is turned", () => {
    const turn = new THREE.Matrix4().makeRotationZ(Math.PI / 6);
    const turned = rectangle(30, 20, 10).map(([x, y, z]) => new THREE.Vector3(x, y, z).applyMatrix4(turn).toArray());
    expect(stepPart([
      { face: flat("step-face-0", [0, 0, 0], [0, 0, -1]), corners: disc(8, 0) },
      { face: flat("step-face-1", [0, 0, 0.5], [0, 0, 1]), corners: turned }
    ])()).toEqual(["Bottom, 16 mm wide", "Top, 30 × 20 mm"]);
  });

  test("tells a hole from a pin, a whole one from its half, and both from a rounding", () => {
    const round = (id: string, face: Partial<DisplayFace>): { face: DisplayFace; corners: number[][] } => ({
      face: { ...flat(id, [0, 0, 0], [0, 0, 0]), surfaceType: "cylindrical", surfaceRadius: 4 * SCALE, surfaceAxis: [0, 0, 1], surfaceLength: 1, ...face },
      corners: rectangle(1, 1, 0)
    });
    // The middle of half a wall lies beside the axis, by its mean normal.
    const beside = 0.6 * 4 * SCALE;
    const names = stepPart([
      round("step-face-0", { interiorSurface: true }),
      round("step-face-1", { center: [2, 0, 0] }),
      round("step-face-2", { interiorSurface: true, center: [5 - beside, 5, 0], normal: [0.6, 0, 0] }),
      round("step-face-3", { interiorSurface: true, center: [5 + beside, 5, 0], normal: [-0.6, 0, 0] }),
      round("step-face-4", { center: [9, 0, 0], normal: [0.7, 0.7, 0] }),
      round("step-face-5", { surfaceType: "curved", surfaceRadius: undefined, surfaceAxis: undefined })
    ])();
    expect(names).toEqual(["Hole, 8 mm wide", "Pin, 8 mm wide", "Half of a hole, 8 mm wide", "Half of a hole, 8 mm wide", "Rounded face, 8 mm wide", "Curved face, 200 mm²"]);
  });

  test("is the sample's own where it has one", () => {
    const nameOf = faceNames({ displayModel: bracketDisplayModel, part: partFaces("bracket", null), registry: null, unitSystem: "SI" });
    expect(faceNameText(nameOf(bracketDisplayModel.faces.find(({ id }) => id === "face-load-top")!))).toBe("Top load face, 34 × 18 mm");
  });

  test("of a sample's front and back is that of the view cube", () => {
    const cube = Object.fromEntries(getViewCubeFaceDescriptors().map(({ label, normal }) => [label, new THREE.Vector3(...normal)]));
    for (const { label, normal } of [BRACKET_DISPLAY_FACES, ...Object.values(BLOCK_SAMPLE_FACES)].flat()) {
      const side = / (front|back|left|right) /.exec(label)?.[1];
      if (side) expect(modelDirectionToViewerSpace(new THREE.Vector3(...normal), bracketDisplayModel).dot(cube[side[0]!.toUpperCase() + side.slice(1)]!), label).toBeCloseTo(1);
    }
  });

  test("gives the area that the payload of the beam rests on, for it is no single face", async () => {
    const { displayModel } = await sampleProject("static_stress", "plate");
    const nameOf = faceNames({ displayModel, part: partFaces("plate", null), registry: null, unitSystem: "SI" });
    expect(faceNameText(nameOf(displayModel.faces.find(({ id }) => id === PAYLOAD_FACE_ID)!))).toBe("End payload mass, 370.2 mm²");
  });
});

test("the arrow keys walk through the faces both ways and round, from the picked one", () => {
  const faces = ["a", "b", "c"].map((id) => ({ id }));
  const walk = (key: string, from: string | null) => nextFace(key, faces, from)?.id;
  expect([walk("ArrowRight", null), walk("ArrowDown", "a"), walk("ArrowRight", "c")]).toEqual(["a", "b", "a"]);
  expect([walk("ArrowLeft", null), walk("ArrowUp", "c"), walk("ArrowLeft", "a")]).toEqual(["c", "b", "c"]);
  expect(walk("Enter", "a")).toBeUndefined();
  expect(nextFace("ArrowRight", [], null)).toBeNull();
});
