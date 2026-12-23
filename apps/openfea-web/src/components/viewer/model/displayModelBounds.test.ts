import * as THREE from "three";
import { describe, expect, test } from "vitest";
import type { OcctMesh } from "occt-import-js";
import { BLOCK_SAMPLE_BOXES, PAYLOAD_FACE_ID } from "../../../blockSampleGeometry";
import { createLocalSampleProject } from "../../../localProjectFactory";
import { buildStepFaceRegistry, stepRegistryDimensions } from "../../../stepFaces";
import { dimensionBoundsForDisplayModel, faceSnapAxesForDisplayModel, solverSurfaceDisplayBoundsForDisplayModel } from "./displayModelBounds";
import { createBeamPayloadGeometry, createBlockGeometry, createBracketGeometry } from "./sampleGeometry";

describe("display model bounds", () => {
  test("derives whole-unit snap axes from displayed model dimensions", () => {
    const displayModel = {
      id: "display-cantilever",
      name: "Cantilever",
      bodyCount: 1,
      dimensions: { x: 180, y: 24, z: 24, units: "mm" as const },
      faces: []
    };
    const face = {
      id: "face-load-top",
      label: "Free end load face",
      color: "#4da3ff",
      center: [1.9, 0.18, 0] as [number, number, number],
      normal: [1, 0, 0] as [number, number, number],
      stressValue: 96
    };

    const axes = faceSnapAxesForDisplayModel(displayModel, face);

    expect(axes).toHaveLength(2);
    const half = (3.8 * 24) / 180 / 2;
    [[0, 1, 0], [0, 0, 1]].forEach((direction, index) => {
      const axis = axes[index]!;
      expect(axis).toMatchObject({ direction, units: "mm", unitStep: 1 });
      const along = index + 1;
      expect(axis.minPoint[along]).toBeCloseTo(face.center[along]! - half);
      expect(axis.maxPoint[along]).toBeCloseTo(face.center[along]! + half);
      // One scale for the whole part: 180 mm is 3.8 units long.
      expect(axis.unitsPerWorld).toBeCloseTo(180 / 3.8);
    });
  });

  test("measures an uploaded part along its own Y and Z, which are drawn as they are", () => {
    // 100 x 40 x 20 mm, Z up: one triangle on the +X side and one on the -X side.
    const positions = [50, -20, -10, 50, 20, -10, 50, 0, 10, -50, -20, -10, -50, 0, 10, -50, 20, -10];
    const registry = buildStepFaceRegistry([{ attributes: { position: { array: positions } }, index: { array: [0, 1, 2, 3, 4, 5] }, brep_faces: [{ first: 0, last: 0 }, { first: 1, last: 1 }] } as unknown as OcctMesh]);
    const [end] = registry.displayFaces;
    const displayModel = { id: "display-uploaded", name: "bar.step", bodyCount: 1, dimensions: stepRegistryDimensions(registry)!, faces: registry.displayFaces, nativeCad: { format: "step" as const, filename: "bar.step", contentBase64: "" } };
    expect(displayModel.dimensions).toEqual({ x: 100, y: 40, z: 20, units: "mm" });

    const axes = faceSnapAxesForDisplayModel(displayModel, end!);

    expect(axes.map((axis) => axis.direction)).toEqual([[0, 1, 0], [0, 0, 1]]);
    const spans = axes.map((axis, index) => (axis.maxPoint[index + 1]! - axis.minPoint[index + 1]!) * axis.unitsPerWorld);
    expect(spans[0]).toBeCloseTo(40);
    expect(spans[1]).toBeCloseTo(20);
    // The preview is drawn at one scale in every direction.
    for (const axis of axes) expect(axis.unitsPerWorld).toBeCloseTo(1 / registry.normalization.scale);
  });

  test.each([
    ["plate", () => [createBlockGeometry("plate"), createBeamPayloadGeometry()]],
    ["cantilever", () => [createBlockGeometry("cantilever")]],
    ["column", () => [createBlockGeometry("column")]],
    ["bracket", () => [createBracketGeometry()]]
  ] as const)("holds everything that is drawn of the %s sample, and no more", async (sample, bodies) => {
    const { displayModel } = await createLocalSampleProject(sample);
    const drawn = new THREE.Box3();
    for (const body of bodies()) {
      body.computeBoundingBox();
      drawn.union(body.boundingBox!);
    }

    const bounds = dimensionBoundsForDisplayModel(displayModel)!;

    for (const corner of ["min", "max"] as const) {
      for (const axis of [0, 1, 2]) expect(bounds[corner].getComponent(axis), `${corner} ${"xyz"[axis]}`).toBeCloseTo(drawn[corner].getComponent(axis), 5);
    }
  });

  test("measures the samples, which are drawn Y up, at one scale in every direction", async () => {
    // Height and width differ on the column (360 and 30 mm) and the bracket (88 and 34 mm).
    for (const sample of ["column", "bracket"] as const) {
      const { displayModel } = await createLocalSampleProject(sample);
      const bounds = solverSurfaceDisplayBoundsForDisplayModel(displayModel, null)!;
      const unitsPerWorld = displayModel.dimensions!.y / (bounds.max.y - bounds.min.y);
      for (const face of displayModel.faces) {
        for (const axis of faceSnapAxesForDisplayModel(displayModel, face)) expect(axis.unitsPerWorld, `${sample} ${face.id}`).toBeCloseTo(unitsPerWorld);
      }
    }
  });

  test.each(["cantilever", "plate", "column"] as const)("draws the %s sample with the proportions that are solved, and its faces on it", async (sample) => {
    const { displayModel } = await createLocalSampleProject(sample);
    const size = solverSurfaceDisplayBoundsForDisplayModel(displayModel, null)!.getSize(new THREE.Vector3());
    const solved = displayModel.coreCloudGeometry!.descriptor as { length: number; width: number; height: number };

    expect(size.y / size.x).toBeCloseTo(solved.height / solved.length, 6);
    expect(size.z / size.x).toBeCloseTo(solved.width / solved.length, 6);

    const body = solverSurfaceDisplayBoundsForDisplayModel(displayModel, null)!;
    for (const id of ["face-base-left", "face-web-front"]) {
      const face = displayModel.faces.find((candidate) => candidate.id === id)!;
      const axis = face.normal.findIndex((value) => value !== 0);
      expect(face.center[axis]).toBeCloseTo((face.normal[axis]! > 0 ? body.max : body.min).getComponent(axis), 3);
    }
  });

  test("measures the beam of the Beam Demo from its own edges, on its faces and on the payload that rests on it", async () => {
    const { displayModel } = await createLocalSampleProject("plate");
    // The sizes are those of the beam: 160 mm is 3.8 units long. The payload block is wider, higher and not part of it.
    const { size, centerY } = BLOCK_SAMPLE_BOXES.plate;
    const beam = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(0, centerY, 0), new THREE.Vector3(...size));

    expect(displayModel.faces.map((face) => face.id)).toContain(PAYLOAD_FACE_ID);
    for (const face of displayModel.faces) {
      const axes = faceSnapAxesForDisplayModel(displayModel, face);
      expect(axes, face.id).toHaveLength(2);
      for (const axis of axes) {
        const along = axis.direction.indexOf(1);
        expect(axis.unitsPerWorld, `${face.id} axis ${along}`).toBeCloseTo(160 / 3.8);
        expect(axis.minPoint[along], `${face.id} axis ${along}`).toBeCloseTo(beam.min.getComponent(along));
        expect(axis.maxPoint[along], `${face.id} axis ${along}`).toBeCloseTo(beam.max.getComponent(along));
      }
    }
  });
});
