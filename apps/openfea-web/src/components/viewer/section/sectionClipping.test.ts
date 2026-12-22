import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { applySectionClippingToObject, openSectionLabelPosition, sectionPlaneForBounds } from "./sectionClipping";

describe("section clipping", () => {
  test("clips solid and feature-edge materials while leaving annotations excluded", () => {
    const root = new THREE.Group();
    const geometryRoot = new THREE.Group();
    geometryRoot.userData.openfeaSectionClippable = true;
    const solidMaterial = new THREE.MeshStandardMaterial();
    const edgeMaterial = new THREE.LineBasicMaterial();
    geometryRoot.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), solidMaterial));
    geometryRoot.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), edgeMaterial));
    const excluded = new THREE.Group();
    excluded.userData.openfeaSectionExclude = true;
    const excludedMaterial = new THREE.MeshBasicMaterial();
    excluded.add(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), excludedMaterial));
    geometryRoot.add(excluded);
    const annotationMaterial = new THREE.MeshBasicMaterial();
    root.add(geometryRoot, new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), annotationMaterial));
    const plane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);

    const restore = applySectionClippingToObject(root, plane);

    expect(solidMaterial.clippingPlanes).toEqual([plane]);
    expect(edgeMaterial.clippingPlanes).toEqual([plane]);
    expect(excludedMaterial.clippingPlanes).toBeNull();
    expect(annotationMaterial.clippingPlanes).toBeNull();
    restore();
    expect(solidMaterial.clippingPlanes).toBeNull();
    expect(edgeMaterial.clippingPlanes).toBeNull();
  });

  test("maps a normalized section offset into model bounds and keeps the half behind the cut in the home view", () => {
    const bounds = new THREE.Box3(new THREE.Vector3(-2, -1, -0.5), new THREE.Vector3(6, 3, 0.5));
    const plane = sectionPlaneForBounds({ enabled: true, axis: "x", offset: 0.25, flipped: false }, bounds);
    const flipped = sectionPlaneForBounds({ enabled: true, axis: "x", offset: 0.25, flipped: true }, bounds);

    expect(plane?.distanceToPoint(new THREE.Vector3(0, 0, 0))).toBeCloseTo(0);
    // The home view looks from +X +Y +Z: what lies behind the plane stays, so the cut faces it.
    expect(plane?.distanceToPoint(new THREE.Vector3(-2, 0, 0))).toBeCloseTo(2);
    expect(plane?.distanceToPoint(new THREE.Vector3(6, 0, 0))).toBeCloseTo(-6);
    expect(flipped?.distanceToPoint(new THREE.Vector3(6, 0, 0))).toBeCloseTo(6);
  });

  test.each(["x", "y", "z"] as const)("keeps the open section label on a %s section and outside the part", (axis) => {
    const bounds = new THREE.Box3(new THREE.Vector3(-2, -1, -0.5), new THREE.Vector3(6, 3, 0.5));
    const state = { enabled: true, axis, offset: 0.3, flipped: false };
    const position = openSectionLabelPosition(state, bounds)!;

    expect(sectionPlaneForBounds(state, bounds)!.distanceToPoint(position)).toBeCloseTo(0);
    expect(bounds.containsPoint(position)).toBe(false);
    expect(openSectionLabelPosition({ ...state, enabled: false }, bounds)).toBeNull();
  });
});
