import { normalizeModelJson } from "@openfea/core";
import { describe, expect, test } from "vitest";
import { solveStaticLinearTet, type StaticLinearTet4CpuSolveResult } from "../src";
import { assembleDenseStiffness, assembleSparseStiffness } from "../src/solver";
import { LinearSystem } from "../src/linear-system";
import { addCsrMatrices } from "../src/stiffness-assembly";
import { CooAccumulator, csrMatVec, type CsrMatrix } from "../src/sparse";
import { barModel } from "./bar-model";
import { createStructuredCantileverModel } from "./helpers";

function matrix(rows: number[][]): CsrMatrix {
  const coo = new CooAccumulator(rows.length);
  rows.forEach((row, i) => row.forEach((value, j) => coo.addEntry(i, j, value)));
  return coo.finalizeCsr();
}

function solved(result: StaticLinearTet4CpuSolveResult) {
  if (!result.ok) throw new Error(result.error.message);
  return result;
}

describe("linear system", () => {
  test("direct and iterative static solves agree", () => {
    const model = createStructuredCantileverModel({ length: 6, width: 1, height: 1, force: 100, xDivisions: 12, yDivisions: 2, zDivisions: 2 });
    const direct = solved(solveStaticLinearTet(model, { method: "sparse", linearSolver: "direct" }));
    const iterative = solved(solveStaticLinearTet(model, { method: "sparse", linearSolver: "iterative", tolerance: 1e-13 }));

    expect(direct.diagnostics.linearSolver).toMatchObject({ method: "direct", threads: 1 });
    expect(iterative.diagnostics.linearSolver).toEqual({ method: "iterative" });
    const scale = Math.max(...iterative.result.displacement.map(Math.abs));
    direct.result.displacement.forEach((value, index) => {
      expect(Math.abs(value - iterative.result.displacement[index])).toBeLessThan(1e-8 * scale);
    });
  });

  test("rejects a load that drives a free motion and accepts one that does not", () => {
    // Two masses joined by a spring, held nowhere.
    const spring = matrix([[1, -1], [-1, 1]]);
    const created = LinearSystem.create(spring, undefined);
    if (!created.ok) throw new Error(created.error.message);
    const { system } = created;
    expect(system.singular).toBe(true);
    expect(system.solve(Float64Array.of(1, 0))).toMatchObject({ ok: false, error: { code: "singular-system" } });

    const stretched = system.solve(Float64Array.of(-2, 2));
    if (!stretched.ok) throw new Error(stretched.error.message);
    expect(stretched.solution[1] - stretched.solution[0]).toBeCloseTo(2, 12);
    expect(system.diagnostics().unconstrainedMotionWarning).toContain("free to move");
  });

  test("cancels before factoring", () => {
    const created = LinearSystem.create(matrix([[2]]), undefined, { hooks: { shouldCancel: () => true } });
    expect(created).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });
});

describe("kernel assembly", () => {
  test("matches the TypeScript reference elements", () => {
    const model = createStructuredCantileverModel({ length: 3, width: 1, height: 2, force: 1, xDivisions: 3, yDivisions: 1, zDivisions: 2 });
    const normalized = normalizeModelJson(model);
    if (!normalized.ok) throw new Error("fixture");
    const sparse = assembleSparseStiffness(normalized.model);
    const dense = assembleDenseStiffness(normalized.model);
    if (!sparse.ok || !dense.ok) throw new Error("assembly");
    const size = sparse.stiffness.rowCount;
    const scale = Math.max(...dense.stiffness.map(Math.abs));
    for (let column = 0; column < size; column += 1) {
      const unit = new Float64Array(size);
      unit[column] = 1;
      csrMatVec(sparse.stiffness, unit).forEach((value, row) => {
        expect(Math.abs(value - dense.stiffness[row * size + column])).toBeLessThan(1e-14 * scale);
      });
    }
  });

  test("explains a flat element with the reference routine's reason", () => {
    const model = createStructuredCantileverModel({ length: 1, width: 1, height: 1, force: 1, xDivisions: 1, yDivisions: 1, zDivisions: 1 });
    const normalized = normalizeModelJson(model);
    if (!normalized.ok) throw new Error("fixture");
    const connectivity = normalized.model.elementBlocks[0].connectivity.slice();
    [connectivity[0], connectivity[1]] = [connectivity[1], connectivity[0]];
    const flipped = { ...normalized.model, elementBlocks: [{ ...normalized.model.elementBlocks[0], connectivity }] };
    expect(assembleSparseStiffness(flipped)).toMatchObject({
      ok: false,
      error: { code: "inverted-element", message: expect.stringContaining("(element 0)") as string }
    });
  });

  test("adds matrices with different patterns", () => {
    const sum = addCsrMatrices(matrix([[1, 0, 2], [0, 3, 0], [2, 0, 4]]), matrix([[1, 5, 0], [5, 0, 0], [0, 0, 1]]));
    expect(Array.from({ length: 3 }, (_, column) => Array.from(csrMatVec(sum, Float64Array.from([0, 1, 2], (i) => (i === column ? 1 : 0))))))
      .toEqual([[2, 5, 2], [5, 3, 0], [2, 0, 5]]);
    expect(Array.from(sum.colInd)).toEqual([0, 1, 2, 0, 1, 0, 2]);
  });
});

describe("parts that are free to move", () => {
  const cells: [number, number, number] = [12, 8, 8];
  const block = barModel({ size: [120, 80, 80], cells, order: "Tet10" });
  const nodesWhere = (holds: (x: number, z: number) => boolean) => Array.from({ length: block.nodes.coordinates.length / 3 }, (_, node) => node)
    .filter((node) => holds(block.nodes.coordinates[node * 3], block.nodes.coordinates[node * 3 + 2]));
  const heldBy = (nodes: number[], components: Array<"x" | "y" | "z">, totalForce: [number, number, number]) => solveStaticLinearTet({
    ...block,
    nodeSets: [...block.nodeSets, { name: "held", nodes }],
    boundaryConditions: [{ name: "held", type: "fixed", nodeSet: "held", components }],
    loads: [{ name: "push", type: "surfaceForce", surfaceSet: "right", totalForce }],
    steps: [{ name: "static", type: "staticLinear", boundaryConditions: ["held"], loads: ["push"] }]
  }, { method: "sparse" });

  // On a mesh this size, rounding leaves the vanishing pivots just large enough to divide by.
  test.each([
    ["sliding on rollers", nodesWhere((_, z) => z < 1e-9), ["z"], [1000, 0, 0]],
    ["turning on a hinge", nodesWhere((x, z) => x < 1e-9 && z < 1e-9), ["x", "y", "z"], [0, 0, -1000]]
  ] as const)("refuses a block %s", (_, nodes, components, force) => {
    expect(heldBy(nodes, [...components], [...force])).toMatchObject({ ok: false, error: { code: "singular-system" } });
  });

  test("solves a strip 2,000 times as long as it is thick", () => {
    const strip = barModel({ size: [6000, 3, 3], cells: [1000, 1, 1], order: "Tet10" });
    const bent = solved(solveStaticLinearTet({
      ...strip,
      loads: [{ name: "tip", type: "surfaceForce", surfaceSet: "right", totalForce: [0, 0, 1e-3] }],
      steps: [{ name: "static", type: "staticLinear", boundaryConditions: ["clamp"], loads: ["tip"] }]
    }, { method: "sparse" }));
    const youngModulus = strip.materials[0].youngModulus;
    const beam = (1e-3 * 6000 ** 3) / (3 * youngModulus * (3 * 3 ** 3 / 12));
    expect(bent.diagnostics.maxDisplacement / beam).toBeCloseTo(1, 2);
    expect(bent.diagnostics.linearSolver?.unconstrainedMotionWarning).toBeUndefined();
  });
});
