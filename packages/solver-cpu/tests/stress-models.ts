import type { OpenFEAModelJson } from "@openfea/core";
import { near, structuredModel, structuredTetMesh } from "./structured-mesh";

export const YIELD = 250e6;

/** A quarter ring under bore pressure: curved Tet10 with a steep stress gradient. */
export function ringModel(): OpenFEAModelJson {
  const mesh = structuredTetMesh({
    divisions: [2, 3, 1],
    order: "Tet10",
    map: (u, v, w) => [(1 + u) * Math.cos(v * Math.PI / 2), (1 + u) * Math.sin(v * Math.PI / 2), 0.5 * w]
  });
  return structuredModel(mesh, {
    material: { youngModulus: 210e9, poissonRatio: 0.3, density: 7850, yieldStrength: YIELD },
    supports: [
      { nodes: mesh.nodesWhere(([, v]) => near(v, 1)), components: ["x"] },
      { nodes: mesh.nodesWhere(([, v]) => near(v, 0)), components: ["y"] },
      { nodes: mesh.nodesWhere(([, , w]) => near(w, 0)), components: ["z"] }
    ],
    loads: [
      { name: "bore", type: "pressure", surfaceSet: "u0", pressure: 60e6 },
      { name: "top", type: "surfaceTraction", surfaceSet: "w1", traction: [20e6, 0, -35e6] }
    ]
  });
}

export const [strain, stiff, soft] = [1e-4, 200e9, 50e9];
export const [stiffYield, softYield] = [400e6, 20e6];

/**
 * A bar of two bonded halves, y < 0.5 and y > 0.5, stretched evenly. Without
 * lateral contraction each half carries its own uniform stress, E times the
 * strain, so the stress jumps at y = 0.5.
 */
export function bimaterialBar(order: "Tet4" | "Tet10") {
  const mesh = structuredTetMesh({ divisions: [2, 2, 1], order, map: (u, v, w) => [2 * u, v, w] });
  const base = structuredModel(mesh, {
    material: { youngModulus: stiff, poissonRatio: 0, density: 7850 },
    supports: [
      { nodes: mesh.nodesWhere(([u]) => near(u, 0)), components: ["x"] },
      { nodes: mesh.nodesWhere(([u, v]) => near(u, 0) && near(v, 0)), components: ["y"] },
      { nodes: mesh.nodesWhere(([u, , w]) => near(u, 0) && near(w, 0)), components: ["z"] }
    ],
    loads: []
  });
  // Elements are numbered along x, then y, so the first half fills y < 0.5.
  const half = mesh.connectivity.length / 2;
  const model: OpenFEAModelJson = {
    ...base,
    materials: [
      { name: "stiff", type: "isotropicLinearElastic", youngModulus: stiff, poissonRatio: 0, density: 7850, yieldStrength: stiffYield },
      { name: "soft", type: "isotropicLinearElastic", youngModulus: soft, poissonRatio: 0, density: 1200, yieldStrength: softYield }
    ],
    elementBlocks: [
      { name: "lower", type: order, material: "stiff", connectivity: mesh.connectivity.slice(0, half) },
      { name: "upper", type: order, material: "soft", connectivity: mesh.connectivity.slice(half) }
    ],
    nodeSets: [...base.nodeSets, { name: "pulled", nodes: mesh.nodesWhere(([u]) => near(u, 1)) }],
    boundaryConditions: [...base.boundaryConditions, { name: "pull", type: "prescribedDisplacement", nodeSet: "pulled", component: "x", value: 2 * strain }],
    steps: [{ ...base.steps[0]!, boundaryConditions: [...base.steps[0]!.boundaryConditions, "pull"] }]
  };
  return { mesh, model };
}
