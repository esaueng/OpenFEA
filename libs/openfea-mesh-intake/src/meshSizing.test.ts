import { describe, expect, it } from "vitest";
import { parseGmshMeshToCoreVolumeMesh } from "./gmshMeshParser";
import { estimateMeshSize } from "./localSizing";
import { structuralDofBudget, type StudySolver } from "@openfea/solve-pipeline/limits";
import { curvatureRadius, measurePart, meshNodeBudget, meshSizingForPart, sizeWithinNodeBudget, type MeshSizePreset, type PartMeasure, type SurfaceTriangles } from "./meshSizing";
import { generateBoxWithBoreStep, meshStepToMshV2 } from "./wasmMesher";

const PRESETS: MeshSizePreset[] = ["coarse", "medium", "fine", "ultra"];
const SOLVERS: StudySolver[] = ["multigrid", "factorization"];
const BUDGET_SHARES = { coarse: 0.1, medium: 0.25, fine: 0.3, ultra: 0.8 };

function box(x: number, y: number, z: number): SurfaceTriangles {
  return {
    positions: [[0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0], [0, 0, z], [x, 0, z], [x, y, z], [0, y, z]].flat(),
    indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]
  };
}

/** Closed tube around z with `sides` facets. */
function tube(outer: number, inner: number, length: number, sides: number): SurfaceTriangles {
  const positions: number[] = [];
  for (const [radius, z] of [[outer, 0], [outer, length], [inner, 0], [inner, length]] as const) {
    for (let side = 0; side < sides; side += 1) positions.push(radius * Math.cos(2 * Math.PI * side / sides), radius * Math.sin(2 * Math.PI * side / sides), z);
  }
  const indices: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => indices.push(a, b, c, a, c, d);
  for (let side = 0; side < sides; side += 1) {
    const next = (side + 1) % sides;
    const [o0, o1, i0, i1] = [0, sides, 2 * sides, 3 * sides];
    quad(o0 + side, o0 + next, o1 + next, o1 + side);
    quad(i0 + next, i0 + side, i1 + side, i1 + next);
    quad(o1 + side, o1 + next, i1 + next, i1 + side);
    quad(o0 + next, o0 + side, i0 + side, i0 + next);
  }
  return { positions, indices };
}

describe("measuring a part", () => {
  it("finds the size and the wall thickness of plates, blocks and tubes", () => {
    const plate = measurePart([box(100, 50, 2)]);
    expect(plate.volume).toBeCloseTo(10_000, 6);
    expect(plate.surfaceArea).toBeCloseTo(10_600, 6);
    expect(plate.diagonal).toBeCloseTo(Math.hypot(100, 50, 2), 9);
    expect(plate.thinnestSection).toBeCloseTo(2, 9);
    expect(measurePart([box(30, 30, 30)]).thinnestSection).toBeCloseTo(30, 9);
    expect(measurePart([tube(25, 22, 200, 48)]).thinnestSection).toBeCloseTo(3, 1);
  });

  it("sees a thin body beside a thick one, whatever the winding", () => {
    const flange = box(100, 60, 3);
    const inverted = { positions: flange.positions, indices: [...flange.indices as number[]].reverse() };
    expect(measurePart([box(40, 40, 40), inverted]).thinnestSection).toBeCloseTo(3, 9);
  });

  it("reads the radius of a tessellated cylinder and none from a flat face", () => {
    const sides = 32;
    const shell = tube(10, 5, 20, sides);
    // Eight triangles per side: outer wall first, then inner wall.
    const wall = (offset: number): SurfaceTriangles => ({
      positions: shell.positions,
      indices: Array.from({ length: sides }, (_, side) => (shell.indices as number[]).slice(side * 24 + offset, side * 24 + offset + 6)).flat()
    });
    expect(curvatureRadius(wall(0), [0, 2 * sides - 1])).toBeCloseTo(10, 6);
    expect(curvatureRadius(wall(6), [0, 2 * sides - 1])).toBeCloseTo(5, 6);
    expect(curvatureRadius(box(10, 10, 10), [0, 1])).toBeUndefined();
  });
});

describe("preset sizes", () => {
  const parts: Record<string, PartMeasure> = {
    "10 mm block": measurePart([box(10, 8, 6)]),
    "500 mm block": measurePart([box(500, 400, 300)]),
    "500 mm sheet, 2 mm thick": measurePart([box(500, 500, 2)]),
    "1 m bar": measurePart([box(1000, 20, 20)])
  };

  it.each(Object.entries(parts).flatMap(([name, part]) => SOLVERS.map((solver) => [name, solver, part] as const)))("get finer with every preset and stay inside its DOF share: %s, %s", (_name, solver, part) => {
    const sizings = PRESETS.map((preset) => meshSizingForPart({ part, solver, preset }));
    sizings.forEach((sizing, index) => {
      expect(sizing.estimate.tet10Dofs).toBeLessThanOrEqual(1.02 * BUDGET_SHARES[PRESETS[index]!] * structuralDofBudget(part, solver));
      if (index > 0) {
        expect(sizing.size).toBeLessThan(sizings[index - 1]!.size);
        expect(sizing.estimate.tet10Dofs).toBeGreaterThan(sizings[index - 1]!.estimate.tet10Dofs);
      }
    });
  });

  it.each(SOLVERS)("keep the quick presets as quick, and use the budget at the finest: %s", (solver) => {
    const dofs = (part: PartMeasure, preset: MeshSizePreset) => meshSizingForPart({ part, solver, preset }).estimate.tet10Dofs;
    const wire = measurePart([box(1000, 10, 10)]);
    const cube = measurePart([box(100, 100, 100)]);
    const thin = measurePart([box(100, 100, 1)]);
    // A factorization takes less memory for a slender part; multigrid does not.
    if (solver === "factorization") expect(meshNodeBudget(wire, solver)).toBeGreaterThan(1.5 * meshNodeBudget(cube, solver));
    else expect(meshNodeBudget(wire, solver)).toBe(meshNodeBudget(cube, solver));
    expect(dofs(thin, "coarse")).toBeLessThanOrEqual(1.02 * 15_000);
    expect(dofs(thin, "medium")).toBeLessThanOrEqual(1.02 * 37_500);
    expect(dofs(thin, "ultra")).toBeGreaterThan(200_000);
  });

  it("scale with the part", () => {
    for (const preset of PRESETS) {
      const small = meshSizingForPart({ part: measurePart([box(10, 8, 6)]), solver: "multigrid", preset });
      const large = meshSizingForPart({ part: measurePart([box(500, 400, 300)]), solver: "multigrid", preset });
      expect(large.size / small.size).toBeCloseTo(50, 0);
      expect(large.basis).toBe(small.basis);
    }
  });

  it("put an element through a thin wall when the budget allows, and say when it does not", () => {
    expect(meshSizingForPart({ part: measurePart([box(60, 40, 3)]), solver: "factorization", preset: "medium" })).toMatchObject({ size: 3, basis: "section" });
    expect(meshSizingForPart({ part: parts["500 mm sheet, 2 mm thick"]!, solver: "factorization", preset: "medium" }).basis).toBe("dof_budget");
  });

  it("ask our own mesher for smaller elements across a thin wall, within a limit, and leave the least size", () => {
    const sizes = (part: PartMeasure, preset: MeshSizePreset) => (["gmsh", "openfea"] as const).map((mesher) => meshSizingForPart({ part, solver: "multigrid", preset, mesher }));
    const bar = measurePart([box(300, 3, 3)]);
    for (const preset of PRESETS) {
      const [gmsh, ours] = sizes(bar, preset);
      expect(ours!.size, preset).toBeLessThan(0.85 * gmsh!.size);
      expect(ours).toMatchObject({ minSize: gmsh!.minSize, basis: "section", curvatureSegments: gmsh!.curvatureSegments });
    }
    // A block has no thin wall.
    expect(sizes(parts["500 mm block"]!, "medium").map(({ size }) => size)).toEqual([35.4, 31.9]);
    expect(sizes(parts["500 mm block"]!, "fine").map(({ size }) => size)).toEqual([23.6, 23.6]);
    // A large sheet would need too many elements for that.
    const [gmsh, ours] = sizes(parts["500 mm sheet, 2 mm thick"]!, "medium");
    expect(ours!.basis).toBe("dof_budget");
    expect(ours!.size).toBeLessThan(gmsh!.size);
    expect(ours!.estimate.tet10Dofs).toBeLessThanOrEqual(1.02 * 75_000);
    const [fine, ownFine] = sizes(parts["500 mm sheet, 2 mm thick"]!, "fine");
    expect(ownFine!.size).toBe(fine!.size);
  });

  it("get finer with every preset for our own mesher too", () => {
    for (const part of Object.values(parts)) {
      const sizings = PRESETS.map((preset) => meshSizingForPart({ part, solver: "multigrid", preset, mesher: "openfea" }));
      sizings.slice(1).forEach(({ size }, index) => expect(size).toBeLessThan(sizings[index]!.size));
    }
  });

  it("use a typed size as it is, and keep the preset's curvature", () => {
    const sizing = meshSizingForPart({ part: parts["10 mm block"]!, solver: "multigrid", preset: "fine", requestedSize: 0.123 });
    expect(sizing).toMatchObject({ size: 0.123, basis: "requested", curvatureSegments: 12 });
  });

  it("say which size Gmsh works with: up to a tenth of the diagonal, but never below its least size", () => {
    const part = measurePart([box(60, 40, 20)]);
    const at = (requestedSize: number) => meshSizingForPart({ part, solver: "multigrid", preset: "medium", requestedSize });
    // Gmsh divides the 60 mm edge into 9 up to a size of 37 mm, into 8 at 40 mm and into 7 at 45 mm.
    expect(at(37).usedSize).toBeCloseTo(7.483, 3);
    expect(at(40)).toMatchObject({ size: 40, usedSize: 8, minSize: 8 });
    expect(at(45).usedSize).toBe(9);
    expect(at(40).estimate).toEqual(estimateMeshSize({ volume: part.volume, surfaceArea: part.surfaceArea, globalSize: 8, faces: [] }));
    // A size that a preset or a user would ask for stays as it is.
    for (const size of [2, 3.74, 7.48]) expect(at(size)).toMatchObject({ size, usedSize: size, minSize: 0.2 * size });
  });

  it("count the elements curved faces need", () => {
    const part = parts["500 mm block"]!;
    const holes = { part, solver: "multigrid" as const, preset: "medium" as const, curvedFaces: [{ area: 2 * Math.PI * 10 * 300, radius: 10 }] };
    expect(meshSizingForPart(holes).estimate.elements).toBeGreaterThan(meshSizingForPart({ part, solver: "multigrid", preset: "medium" }).estimate.elements);
  });
});

describe("the DOF budget", () => {
  it("retries with a size that should fit, calibrated by the mesh that did not", () => {
    const part = { volume: 60_000, surfaceArea: 12_000, diagonal: 75 };
    const maxNodes = meshNodeBudget(part, "factorization");
    const estimated = estimateMeshSize({ ...part, globalSize: 1 }).tet10Nodes;
    const size = sizeWithinNodeBudget(part, 1, 2, 2 * estimated, maxNodes);
    expect(2 * estimateMeshSize({ ...part, globalSize: size }).tet10Nodes).toBeLessThan(0.92 * maxNodes);
    expect(sizeWithinNodeBudget(part, 1, 2, maxNodes + 1, maxNodes)).toBeGreaterThan(1.04);
  });

  it("keeps a real mesh quadratic and enlarges its elements", { timeout: 240_000 }, async () => {
    const step = await generateBoxWithBoreStep({ x: 60, y: 40, z: 20, boreDiameter: 10 });
    const meshed = await meshStepToMshV2(step, { elementOrder: 2, meshSizeMm: 0.4, curvatureSegments: 12 });
    const artifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm" });
    expect(artifact.elements.every((element) => element.type === "Tet10")).toBe(true);
    const { maxNodeCount } = meshed.budgetCoarsening!;
    const bored = { volume: 60 * 40 * 20 - Math.PI * 25 * 20, surfaceArea: 8_800 + Math.PI * 10 * 20 - 2 * Math.PI * 25, diagonal: Math.hypot(60, 40, 20) };
    expect(Math.abs(maxNodeCount - meshNodeBudget(bored, "factorization"))).toBeLessThan(100);
    expect(artifact.metadata.nodeCount).toBeLessThanOrEqual(maxNodeCount);
    // The budget is used, not abandoned.
    expect(artifact.metadata.nodeCount).toBeGreaterThan(0.6 * maxNodeCount);
    expect(meshed.budgetCoarsening).toMatchObject({ requestedMeshSizeMm: 0.4 });
    expect(meshed.budgetCoarsening!.requestedNodeCount).toBeGreaterThan(5 * maxNodeCount);
    expect(meshed.qualityRefinement).toBeUndefined();
  });
});
