import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { hatchCutFace, isClosedTriangleMesh, isPointCutAwayBySection, syncCapHelpers } from "./sectionView";
import { ResultSurfaceView } from "./viewer/results/resultSurfaceView";
import { sectionPlaneForBounds } from "./viewer/section/sectionClipping";

describe("section view marker culling", () => {
  const bounds = new THREE.Box3(new THREE.Vector3(-2, -1, -0.5), new THREE.Vector3(6, 3, 0.5));

  test("treats anchors on the clipped side as cut away and keeps the cut face and kept side", () => {
    // Same convention as three.js clipping planes: negative distance is discarded.
    const plane = sectionPlaneForBounds({ enabled: true, axis: "x", offset: 0.5, flipped: false }, bounds);
    expect(isPointCutAwayBySection(plane, new THREE.Vector3(0, 0, 0))).toBe(false);
    expect(isPointCutAwayBySection(plane, new THREE.Vector3(2, 0, 0))).toBe(false);
    expect(isPointCutAwayBySection(plane, new THREE.Vector3(5, 0, 0))).toBe(true);

    const flipped = sectionPlaneForBounds({ enabled: true, axis: "x", offset: 0.5, flipped: true }, bounds);
    expect(isPointCutAwayBySection(flipped, new THREE.Vector3(0, 0, 0))).toBe(true);
    expect(isPointCutAwayBySection(flipped, new THREE.Vector3(5, 0, 0))).toBe(false);

    expect(isPointCutAwayBySection(null, new THREE.Vector3(-100, 0, 0))).toBe(false);
  });
});

describe("section cap", () => {
  test("caps only closed meshes, welding split vertices", () => {
    const box = new THREE.BoxGeometry(1, 2, 3); // indexed, but faces do not share vertices
    expect(isClosedTriangleMesh(box)).toBe(true);
    expect(isClosedTriangleMesh(box.toNonIndexed())).toBe(true);
    expect(isClosedTriangleMesh(new THREE.TorusGeometry(1, 0.2, 8, 16))).toBe(true);
    // Open surfaces would corrupt the stencil count, so they stay uncapped.
    expect(isClosedTriangleMesh(new THREE.PlaneGeometry(1, 1, 2, 2))).toBe(false);
    expect(isClosedTriangleMesh(new THREE.CylinderGeometry(1, 1, 2, 12, 1, true))).toBe(false);
  });

  const stencil = () => ({ back: new THREE.MeshBasicMaterial(), front: new THREE.MeshBasicMaterial() });
  const plane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
  const clippable = (...meshes: THREE.Object3D[]) => {
    const root = new THREE.Group();
    root.userData.openfeaSectionClippable = true;
    return root.add(...meshes);
  };
  const tetrahedron = {
    id: "surface",
    nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]] as [number, number, number][],
    triangles: [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]] as [number, number, number][]
  };

  test("draws the stencil passes of a deformed result with the result's own displacement", () => {
    const view = new ResultSurfaceView(tetrahedron);
    const helpers: Parameters<typeof syncCapHelpers>[1] = new Map();
    const materials = stencil();
    syncCapHelpers(clippable(view.mesh), helpers, materials, plane);

    const pair = helpers.get(view.mesh)!;
    const material = pair.back.material as THREE.Material;
    const program = { ...THREE.ShaderLib.basic, uniforms: {} as Record<string, unknown> };
    material.onBeforeCompile(program as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
    // The undeformed outline would leave the cut open, or cap empty space, once deformed.
    expect(program.uniforms.deformationScale).toBe(view.uniforms.deformationScale);
    expect(material.clippingPlanes).toEqual([plane]);
    expect(material).not.toBe(materials.back);
  });

  test("follows the scene: releases passes of removed meshes and skips a cut face drawn from volume data", () => {
    const view = new ResultSurfaceView(tetrahedron);
    const solid = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    const root = clippable(view.mesh, solid);
    const helpers: Parameters<typeof syncCapHelpers>[1] = new Map();
    const materials = stencil();
    syncCapHelpers(root, helpers, materials, plane);
    expect([...helpers.keys()]).toEqual([view.mesh, solid]);
    let disposed = 0;
    (helpers.get(view.mesh)!.back.material as THREE.Material).addEventListener("dispose", () => { disposed += 1; });

    view.mesh.userData.openfeaSectionCapSupplied = true;
    root.remove(solid);
    syncCapHelpers(root, helpers, materials, plane);

    expect(helpers.size).toBe(0);
    expect(view.mesh.children).toHaveLength(0);
    expect(solid.children).toHaveLength(0);
    expect(disposed).toBe(1);
  });

  test("hatches the plain cut face, so its grey cannot be read off the legend", () => {
    const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    hatchCutFace(shader);
    expect(shader.fragmentShader).toContain("gl_FragCoord.x + gl_FragCoord.y");
  });
});
