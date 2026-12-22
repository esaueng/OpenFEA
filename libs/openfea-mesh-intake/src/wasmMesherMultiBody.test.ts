// Multi-body STEP conditioning (fuseImportedStepVolumes): a file exported as
// several touching or overlapping solids must mesh as ONE conformal part, not
// as per-volume tetrahedra the solver later rejects as disconnected
// components. Also pins the honest diagnosis for gmsh/TetGen's raw
// "PLC Error: A segment and a facet intersect" boundary-recovery failure.
import { solveStaticLinearTet } from "@openfea/solver-cpu";
import { describe, expect, it } from "vitest";
import { parseGmshMeshToCoreVolumeMesh } from "./gmshMeshParser";
import { generateDisjointBarsStep, generateOverlappingTBarStep, generateSeriesBarsStep, generateTouchingTBarStep } from "./stepFixtures";
import { coreModelOnMesh, studyFixture } from "./testStudy";
import { diagnoseStepMeshFailure, loadGmshWasm, meshStepToMshV2, StepGeometryError } from "./wasmMesher";

describe("multi-body STEP fusion", () => {
  it("fuses two overlapping solids into one meshable part", { timeout: 300_000 }, async () => {
    const step = await generateOverlappingTBarStep();
    const result = await meshStepToMshV2(step, { elementOrder: 1, meshSizeMm: 8 });
    expect(result.multiBodyFusion).toEqual({ inputVolumeCount: 2, fusedVolumeCount: 1 });
    const artifact = parseGmshMeshToCoreVolumeMesh(result.msh, { units: "mm" });
    expect(artifact.elements.length).toBeGreaterThan(0);
    expect(artifact.metadata.connectedComponentCount).toBe(1);
  });

  it("fuses two exactly-touching solids into one connected mesh", { timeout: 300_000 }, async () => {
    const step = await generateTouchingTBarStep();
    const result = await meshStepToMshV2(step, { elementOrder: 1, meshSizeMm: 8 });
    expect(result.multiBodyFusion).toEqual({ inputVolumeCount: 2, fusedVolumeCount: 1 });
    const artifact = parseGmshMeshToCoreVolumeMesh(result.msh, { units: "mm" });
    expect(artifact.metadata.connectedComponentCount).toBe(1);
  });

  it("honors an explicit pairwise fuse group while preserving part identity", { timeout: 300_000 }, async () => {
    const step = await generateTouchingTBarStep();
    const result = await meshStepToMshV2(step, {
      elementOrder: 1,
      meshSizeMm: 8,
      preservePartIdentity: true,
      fuseBodyGroups: [[
        { min: [0, -10, 0], max: [160, 10, 10] },
        { min: [-10, -30, 0], max: [0, 30, 10] }
      ]]
    });
    expect(result.multiBodyFusion).toEqual({ inputVolumeCount: 2, fusedVolumeCount: 1 });
    const artifact = parseGmshMeshToCoreVolumeMesh(result.msh, { units: "mm" });
    expect(artifact.metadata.connectedComponentCount).toBe(1);
  });

  it("leaves genuinely disjoint bodies un-fused with no fusion report", { timeout: 300_000 }, async () => {
    const step = await generateDisjointBarsStep();
    const result = await meshStepToMshV2(step, { elementOrder: 1, meshSizeMm: 8 });
    expect(result.multiBodyFusion).toBeUndefined();
    const artifact = parseGmshMeshToCoreVolumeMesh(result.msh, { units: "mm" });
    expect(artifact.metadata.connectedComponentCount).toBe(2);
  });
});

describe("per-body STEP meshing (plan 036 R1.3)", () => {
  const SERIES_BODIES = [
    { name: "body:step-object-1", shape: { min: [0, 0, 0] as [number, number, number], max: [60, 20, 20] as [number, number, number] } },
    { name: "body:step-object-2", shape: { min: [60, 0, 0] as [number, number, number], max: [100, 20, 20] as [number, number, number] } }
  ];
  /** Tet4 reproduces the linear series-bar field exactly; this absorbs linear-solve round-off. */
  const CLOSED_FORM_RELATIVE_TOLERANCE = 1e-6;

  it("keeps touching bodies as separate volumes on one conformal mesh and solves the series-bar closed form", { timeout: 300_000 }, async () => {
    const result = await meshStepToMshV2(await generateSeriesBarsStep(), { elementOrder: 1, meshSizeMm: 8, bodyIdentities: SERIES_BODIES });
    expect(result.multiBodyFusion).toBeUndefined();
    const artifact = parseGmshMeshToCoreVolumeMesh(result.msh, { units: "mm" });
    expect(artifact.metadata.connectedComponentCount).toBe(1);
    expect(new Set(artifact.elements.map((element) => element.physicalName))).toEqual(new Set(SERIES_BODIES.map((body) => body.name)));
    // The shared interface is interior: no boundary facet lies on x = 60 mm.
    expect(artifact.surfaceFacets.some((facet) => facet.center !== undefined && Math.abs(facet.center[0] - 0.06) < 1e-9)).toBe(false);

    // Tag the box faces for selection mapping, then pull the free end with
    // symmetry rollers on x0/y0/z0 so the exact state is uniaxial.
    const faceOf = (center: [number, number, number]) =>
      Math.abs(center[0]) < 1e-9 ? "x0" : Math.abs(center[0] - 0.1) < 1e-9 ? "xL" : Math.abs(center[1]) < 1e-9 ? "y0" : Math.abs(center[2]) < 1e-9 ? "z0" : undefined;
    const tagged = { ...artifact, surfaceFacets: artifact.surfaceFacets.map((facet) => ({ ...facet, sourceSelectionRef: facet.center && faceOf(facet.center) })) };
    const E1 = 200e9;
    const E2 = 70e9;
    // Equal lateral strain (nu/E) keeps the bonded interface free of transverse stress.
    const material = (id: string, youngsModulus: number, poissonRatio: number) => ({
      id, name: id, category: "metal" as const, youngsModulus, poissonRatio, density: 7850, yieldStrength: 250e6, verification: "user_supplied_unverified" as const
    });
    const model = coreModelOnMesh(tagged, studyFixture({
      materialAssignments: [["series-a", "step-object-1"], ["series-b", "step-object-2"]].map(([materialId, bodyId]) => ({
        id: bodyId, materialId, bodyId, selectionRef: "body", parameters: {}, status: "complete"
      })),
      constraints: (["x0", "y0", "z0"] as const).map((face, index) => ({
        id: `roller-${index}`, type: "prescribed_displacement", selectionRef: face, parameters: { component: face[0], value: 0 }, status: "complete"
      })),
      loads: [{ id: "pull", type: "force", selectionRef: "xL", parameters: { value: 8000, direction: [1, 0, 0] }, status: "complete" }]
    }), [material("series-a", E1, 0.3), material("series-b", E2, 0.3 * (E2 / E1))]);
    expect(model.elementBlocks.map((block) => [block.name, block.material])).toEqual([["body:step-object-1", "series-a"], ["body:step-object-2", "series-b"]]);

    const solved = solveStaticLinearTet(model);
    expect(solved.ok, solved.ok ? undefined : JSON.stringify(solved.error)).toBe(true);
    if (!solved.ok) return;
    const area = 0.02 * 0.02;
    const expectedTip = 8000 * (0.06 / (E1 * area) + 0.04 / (E2 * area));
    const coordinates = model.nodes.coordinates;
    let tipNodes = 0;
    for (let node = 0; node < coordinates.length / 3; node += 1) {
      if (Math.abs(coordinates[node * 3]! - 0.1) > 1e-9) continue;
      tipNodes += 1;
      expect(Math.abs(solved.result.displacement[node * 3]! - expectedTip) / expectedTip).toBeLessThan(CLOSED_FORM_RELATIVE_TOLERANCE);
    }
    expect(tipNodes).toBeGreaterThan(0);
    for (const vonMises of solved.result.vonMises) {
      expect(Math.abs(vonMises - 8000 / area) / (8000 / area)).toBeLessThan(CLOSED_FORM_RELATIVE_TOLERANCE);
    }
  });

  it("rejects overlapping bodies instead of giving the overlap two materials", { timeout: 300_000 }, async () => {
    await expect(meshStepToMshV2(await generateOverlappingTBarStep(), {
      elementOrder: 1,
      meshSizeMm: 8,
      bodyIdentities: [
        { name: "body:step-object-1", shape: { min: [0, -10, 0], max: [160, 10, 10] } },
        { name: "body:step-object-2", shape: { min: [-10, -30, 0], max: [10, 30, 10] } }
      ]
    })).rejects.toThrow(/STEP bodies overlap[\s\S]*use one material for the whole model\.$/);
  });
});

describe("a body that is left out as a payload, beside per-body materials", () => {
  /** A wedge too sharp for good elements, so that the mesher goes on to repair it, and a box above it. */
  async function wedgeAndPayloadStep(): Promise<string> {
    const gmsh = await loadGmshWasm();
    gmsh.initialize();
    try {
      gmsh.option.setNumber("General.Terminal", 0);
      const { occ } = gmsh.model;
      const corners = [[0, 0], [40, 0], [40, 0.4]].map(([x, z]) => occ.addPoint(x!, 0, z!));
      const edges = corners.map((corner, index) => occ.addLine(corner, corners[(index + 1) % 3]!));
      occ.extrude([2, occ.addPlaneSurface([occ.addCurveLoop(edges)])], 0, 20, 0);
      occ.addBox(5, 5, 8, 8, 6, 12);
      occ.synchronize();
      gmsh.write("/wedge.step");
      return gmsh.FS.readFile("/wedge.step", { encoding: "utf8" }) as string;
    } finally {
      gmsh.finalize();
    }
  }

  it("does not stop the repair of the body that stays", { timeout: 300_000 }, async () => {
    const wedge = { min: [0, 0, 0] as [number, number, number], max: [40, 20, 0.4] as [number, number, number] };
    const payload = { min: [5, 5, 8] as [number, number, number], max: [13, 11, 20] as [number, number, number] };
    const repairPhases: string[] = [];
    const result = await meshStepToMshV2(await wedgeAndPayloadStep(), {
      elementOrder: 1,
      meshSizeMm: 10,
      structuralBodies: [wedge],
      bodyIdentities: [{ name: "body:wedge", shape: wedge }, { name: "body:payload", shape: payload }],
      onPhase: ({ attempt, phase }) => { if (attempt?.stage === "repair") repairPhases.push(phase); }
    });
    expect(repairPhases).toContain("write");
    const artifact = parseGmshMeshToCoreVolumeMesh(result.msh, { units: "mm" });
    expect(new Set(artifact.elements.map((element) => element.physicalName))).toEqual(new Set(["body:wedge"]));
  });
});

describe("diagnoseStepMeshFailure", () => {
  it("translates TetGen PLC boundary-recovery failures into an honest geometry diagnosis", () => {
    const raw = new Error("gmshModelMeshGenerate: PLC Error:  A segment and a facet intersect at point (12.3, 4.5, 6.7).");
    const diagnosed = diagnoseStepMeshFailure(raw);
    expect(diagnosed).toBeInstanceOf(StepGeometryError);
    expect(diagnosed.message).toContain("surfaces pass through each other");
    expect(diagnosed.message).toContain("overlapping solid bodies or a self-intersecting boolean");
    // Sewing advice is wrong for a closed-but-self-intersecting shell.
    expect(diagnosed.message).not.toContain("Fix open surfaces");
    // The raw mesher wording stays available for diagnosis.
    expect(diagnosed.message).toContain("PLC Error");
  });

  it("keeps the existing open-surfaces action for non-intersection failures", () => {
    const raw = new StepGeometryError("The STEP import contains surfaces but no closed solid volume.");
    const diagnosed = diagnoseStepMeshFailure(raw);
    expect(diagnosed.message).toContain("Fix open surfaces");
  });

  it("passes unrelated errors through unchanged", () => {
    const raw = new Error("memory access out of bounds");
    expect(diagnoseStepMeshFailure(raw)).toBe(raw);
  });
});
