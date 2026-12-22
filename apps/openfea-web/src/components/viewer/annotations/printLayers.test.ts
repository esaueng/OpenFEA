import type { DisplayModel } from "@openfea/schema";
import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { printLayerVisualizationForBounds } from "./printLayers";

describe("print layers", () => {
  test("builds layer visualization planes perpendicular to the selected viewer print direction", () => {
    const bounds = new THREE.Box3(new THREE.Vector3(-2, -1, -0.5), new THREE.Vector3(2, 1, 0.5));
    const sampleModel: DisplayModel = { id: "sample-bracket", name: "Sample bracket", bodyCount: 1, faces: [] };

    const zBuild = printLayerVisualizationForBounds(bounds, "z", sampleModel);
    const yBuild = printLayerVisualizationForBounds(bounds, "y", sampleModel);
    const xBuild = printLayerVisualizationForBounds(bounds, "x", sampleModel);

    expect(zBuild?.axis.toArray()).toEqual([0, 1, 0]);
    expect(zBuild).not.toHaveProperty("label");
    expect(zBuild?.planes).toHaveLength(7);
    expect(zBuild?.planes[0]?.every((point) => point[1] === -1)).toBe(true);
    expect(yBuild?.axis.toArray()).toEqual([0, 0, 1]);
    expect(yBuild?.planes[0]?.every((point) => point[2] === -0.5)).toBe(true);
    expect(xBuild?.axis.toArray()).toEqual([1, 0, 0]);
    expect(xBuild?.planes[0]?.every((point) => point[0] === -2)).toBe(true);

    const uploadedModel: DisplayModel = { id: "uploaded-step", name: "Uploaded STEP", bodyCount: 1, faces: [] };
    expect(printLayerVisualizationForBounds(bounds, "z", uploadedModel)?.axis.toArray()).toEqual([0, 0, 1]);
    expect(printLayerVisualizationForBounds(bounds, "y", uploadedModel)?.axis.toArray()).toEqual([0, 1, 0]);

    const rotatedUpload = { ...uploadedModel, orientation: { x: 0, y: 0, z: 90 } };
    expect(printLayerVisualizationForBounds(bounds, "y", rotatedUpload)?.axis.toArray()).toEqual([1, 0, 0]);
  });
});
