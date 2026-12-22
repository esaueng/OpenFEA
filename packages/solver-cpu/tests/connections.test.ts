import { describe, expect, test } from "vitest";
import { normalizeModelJson, OPENFEA_MODEL_SCHEMA_VERSION, type MeshConnectionJson, type OpenFEAModelJson } from "@openfea/core";
import { assembleMeshConnectionStiffness, createSparseMatrixBuilder, solveStaticLinearTet, solveStaticLinearTet4Cpu, solveSteadyStateThermal, toCsrMatrix } from "../src";
import { assembly, barModel } from "./bar-model";

function assemblyModel(connection: MeshConnectionJson): OpenFEAModelJson {
  return {
    schema: "opencae.model",
    schemaVersion: OPENFEA_MODEL_SCHEMA_VERSION,
    nodes: { coordinates: [
      0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, -1,
      0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1
    ] },
    materials: [{ name: "steel", type: "isotropicLinearElastic", youngModulus: 200e9, poissonRatio: 0.29, density: 7850, yieldStrength: 250e6 }],
    elementBlocks: [{ name: "parts", type: "Tet4", material: "steel", connectivity: [0, 2, 1, 3, 4, 5, 6, 7] }],
    nodeSets: [{ name: "fixed", nodes: [0, 1, 2, 3] }, { name: "loaded", nodes: [7] }],
    elementSets: [],
    surfaceFacets: [
      { id: 0, element: 0, elementFace: 3, nodes: [0, 1, 2], normal: [0, 0, 1] },
      { id: 1, element: 1, elementFace: 3, nodes: [4, 6, 5], normal: [0, 0, -1] }
    ],
    surfaceSets: [{ name: "lower-top", facets: [0] }, { name: "upper-bottom", facets: [1] }],
    boundaryConditions: [{ name: "fixed", type: "fixed", nodeSet: "fixed", components: ["x", "y", "z"] }],
    loads: [{ name: "load", type: "nodalForce", nodeSet: "loaded", vector: [0, 0, 100] }],
    steps: [{ name: "load", type: "staticLinear", boundaryConditions: ["fixed"], loads: ["load"] }],
    meshConnections: [connection]
  };
}

describe("assembly mesh connections", () => {
  test("ties duplicated interface nodes", () => {
    const solved = solveStaticLinearTet4Cpu(assemblyModel({ type: "tie", source: "upper-bottom", target: "lower-top", searchTolerance: 1e-6 }), {
      solverMode: "sparse",
      tolerance: 1e-9
    });
    expect(solved.ok).toBe(true);
    if (!solved.ok) return;
    expect(solved.result.displacement[7 * 3 + 2]).toBeGreaterThan(0);
    const reactionZ = [0, 1, 2, 3].reduce((sum, node) => sum + solved.result.reactionForce[node * 3 + 2], 0);
    expect(reactionZ).toBeCloseTo(-100, 4);
  });

  test("frictionless contact assembles normal equations without tangential coupling", () => {
    const normalized = normalizeModelJson(assemblyModel({ type: "contact", source: "upper-bottom", target: "lower-top", searchTolerance: 1e-6 }));
    expect(normalized.ok).toBe(true);
    if (!normalized.ok) return;
    const builder = createSparseMatrixBuilder(normalized.model.counts.nodes * 3);
    const assembly = assembleMeshConnectionStiffness(builder, normalized.model);
    expect(assembly.ok).toBe(true);
    if (!assembly.ok) return;
    const matrix = toCsrMatrix(builder);
    expect(assembly.diagnostics.equationCount).toBe(3);
    expect(assembly.diagnostics.unmatchedSourceNodes).toBe(0);
    const xRows = [4 * 3, 5 * 3, 6 * 3];
    expect(xRows.every((row) => matrix.rowPtr[row] === matrix.rowPtr[row + 1])).toBe(true);
    expect(matrix.values.length).toBeGreaterThan(0);
  });

  test("contact diagnostics count partially matched source nodes", () => {
    // Shift the source interface far off the target plane: one corner node may
    // still project within tolerance, but most source nodes must miss.
    const shifted = assemblyModel({ type: "contact", source: "upper-bottom", target: "lower-top", searchTolerance: 1e-6 });
    shifted.nodes.coordinates = [
      0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, -1,
      0, 0, 5, 1, 0, 5, 0, 1, 5, 0, 0, 6
    ];
    const normalized = normalizeModelJson(shifted);
    expect(normalized.ok).toBe(true);
    if (!normalized.ok) return;
    const builder = createSparseMatrixBuilder(normalized.model.counts.nodes * 3);
    const assembly = assembleMeshConnectionStiffness(builder, normalized.model);
    // Matched-nothing fails; mostly-unmatched succeeds but must be counted.
    if (!assembly.ok) {
      expect(assembly.error.code).toBe("contact-surfaces-apart");
      return;
    }
    expect(assembly.diagnostics.unmatchedSourceNodes).toBeGreaterThan(0);
  });

  test("static solves surface connection diagnostics for contact interfaces", () => {
    const solved = solveStaticLinearTet4Cpu(assemblyModel({ type: "contact", source: "upper-bottom", target: "lower-top", searchTolerance: 1e-6 }), {
      solverMode: "sparse",
      tolerance: 1e-9
    });
    expect(solved.ok).toBe(true);
    if (!solved.ok) return;
    expect(solved.diagnostics.connections).toMatchObject({
      connectionCount: 1,
      equationCount: 3,
      unmatchedSourceNodes: 0
    });
  });

  test.each([["Tet4", 3, 2], ["Tet4", 4, 5], ["Tet10", 3, 2], ["Tet10", 4, 5]] as const)("ties %s meshes of %i and %i cells without disturbing a uniform stress", (order, base, top) => {
    const part = (cells: number) => barModel({ size: [20, 10, 10], cells: [2, cells, cells], order, poissonRatio: 0 });
    const model = assembly([{ prefix: "base.", offset: [0, 0, 0], model: part(base) }, { prefix: "top.", offset: [20, 0, 0], model: part(top) }]);
    const solved = solveStaticLinearTet({
      ...model,
      boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
      loads: [{ name: "pull", type: "surfaceForce", surfaceSet: "top.right", totalForce: [10_000, 0, 0] }],
      meshConnections: [{ type: "tie", source: "top.left", target: "base.right" }],
      steps: [{ name: "static", type: "staticLinear", boundaryConditions: ["clamp"], loads: ["pull"] }]
    }, { method: "sparse" });
    if (!solved.ok) throw new Error(solved.error.message);
    // Node-to-surface ties missed this by up to 33%.
    for (const stress of solved.result.vonMisesPeak!) expect(Math.abs(stress / 100 - 1)).toBeLessThan(2e-3);
  });

  // Two bars in series: q = ΔT / (L1/k1 + L2/k2), and the temperature at the joint follows.
  test.each([["tie", "Tet4", 3, 2], ["tie", "Tet10", 4, 5], ["contact", "Tet10", 3, 2]] as const)("conducts heat across a %s between %s meshes of %i and %i cells", (type, order, base, top) => {
    const part = (cells: number, thermalConductivity: number) => {
      const model = barModel({ size: [20, 10, 10], cells: [2, cells, cells], order });
      return { ...model, materials: model.materials.map((material) => ({ ...material, thermalConductivity })) };
    };
    const model = assembly([{ prefix: "base.", offset: [0, 0, 0], model: part(base, 0.2) }, { prefix: "top.", offset: [20, 0, 0], model: part(top, 0.05) }]);
    const solved = solveSteadyStateThermal({
      ...model,
      boundaryConditions: [
        { name: "hot", type: "prescribedTemperature", nodeSet: "base.leftNodes", value: 100 },
        { name: "cold", type: "prescribedTemperature", nodeSet: "top.rightNodes", value: 0 }
      ],
      meshConnections: [{ type, source: "top.left", target: "base.right" }],
      steps: [{ name: "heat", type: "steadyStateThermal", boundaryConditions: ["hot", "cold"], loads: [] }]
    });
    if (!solved.ok) throw new Error(solved.error.message);
    const flux = 100 / (20 / 0.2 + 20 / 0.05);
    for (const magnitude of solved.result.heatFluxMagnitude) expect(Math.abs(magnitude / flux - 1)).toBeLessThan(1e-3);
    const joint = model.nodeSets.find((set) => set.name === "base.rightNodes")!.nodes;
    for (const node of joint) expect(solved.result.temperature[node]).toBeCloseTo(80, 1);
    expect(solved.diagnostics.connections).toMatchObject({ connectionCount: 1, unmatchedSourceNodes: 0 });
    expect(solved.diagnostics.energyBalanceRelativeError).toBeLessThan(1e-9);
  });
});
