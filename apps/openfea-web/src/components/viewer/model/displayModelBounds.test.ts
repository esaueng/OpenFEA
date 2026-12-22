import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { createLocalSampleProject } from "../../../localProjectFactory";
import { faceSnapAxesForDisplayModel, solverSurfaceDisplayBoundsForDisplayModel } from "./displayModelBounds";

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
});
