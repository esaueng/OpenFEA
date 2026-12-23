import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { applySectionClippingToObject, isSectionCutHit, openSectionLabelPosition, sectionPlaneForBounds } from "./sectionClipping";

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

  test("a pick hits what the section shows: the wall of a cut hole, or the cut face, and nothing where the part is cut away", () => {
    // A block of 2 × 2 × 2 with a hole of radius 0.5 along Z, cut along the axis of the hole and seen from +Y.
    const outline = new THREE.Shape([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => new THREE.Vector2(x, y)));
    outline.holes.push(new THREE.Path().absarc(0, 0, 0.5, 0, 2 * Math.PI));
    const block = new THREE.Mesh(new THREE.ExtrudeGeometry(outline, { depth: 2, bevelEnabled: false, curveSegments: 64 }), new THREE.MeshStandardMaterial());
    const root = new THREE.Group();
    root.userData.openfeaSectionClippable = true;
    root.add(block);
    const raycast = block.raycast;
    const seenAt = (x: number, z = 1) => new THREE.Raycaster(new THREE.Vector3(x, 5, z), new THREE.Vector3(0, -1, 0)).intersectObject(root)[0];
    expect(seenAt(0)!.point.y).toBeCloseTo(1);

    const restore = applySectionClippingToObject(root, new THREE.Plane(new THREE.Vector3(0, -1, 0), 0));
    expect(seenAt(0)!.point.y).toBeCloseTo(-0.5, 2);
    expect(isSectionCutHit(seenAt(0)!)).toBe(false);
    expect(seenAt(0.75)!.point.y).toBeCloseTo(0);
    expect(isSectionCutHit(seenAt(0.75)!)).toBe(true);
    expect(seenAt(1.5)).toBeUndefined();

    restore();
    expect(block.raycast).toBe(raycast);
  });

  test("a pick hits the edges of the kept half only", () => {
    const root = new THREE.Group();
    root.userData.openfeaSectionClippable = true;
    root.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2, 2, 2))));
    // Down along an edge of either half.
    const hits = (y: number) => new THREE.Raycaster(new THREE.Vector3(1, y, 5), new THREE.Vector3(0, 0, -1), 0, 5).intersectObject(root).length > 0;
    expect([hits(-1), hits(1)]).toEqual([true, true]);

    const restore = applySectionClippingToObject(root, new THREE.Plane(new THREE.Vector3(0, -1, 0), 0));
    expect([hits(-1), hits(1)]).toEqual([true, false]);
    restore();
    expect(hits(1)).toBe(true);
  });

  test.each([[THREE.FrontSide, undefined], [THREE.DoubleSide, -1]] as const)("an open surface has no cut face, and is hit from inside only where that is drawn (side %i)", (side, y) => {
    // The far wall of a box without its other sides, facing away from the view.
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(Math.PI / 2).translate(0, -1, 0), new THREE.MeshStandardMaterial({ side }));
    const root = new THREE.Group();
    root.userData.openfeaSectionClippable = true;
    root.add(wall);
    applySectionClippingToObject(root, new THREE.Plane(new THREE.Vector3(0, -1, 0), 0));
    const [hit] = new THREE.Raycaster(new THREE.Vector3(0, 5, 0), new THREE.Vector3(0, -1, 0)).intersectObject(root);
    expect(hit?.point.y).toBe(y);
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
