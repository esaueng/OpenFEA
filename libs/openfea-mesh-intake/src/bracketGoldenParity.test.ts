// End-to-end A-M2 parity test: wasm-mesh the bracket with the EXACT meshing
// settings recorded in the B0 golden fixture (medium preset -> meshSize 12 mm,
// elementOrder 1 per the production api.ts bracket override), apply the
// recorded study to it, solve with @openfea/solver-cpu's
// solveCoreStatic (the same entry point the deployed runner calls), and
// compare against the frozen production response.
//
// Measured on record (2026-07-06, gmsh-wasm 0.1.2 vs native gmsh 4.15.2-git):
// nodes 611 vs 611 (exact), elements 1947 vs 1955 (-0.41%), maxStress -1.45%,
// maxDisplacement +0.90% — the different gmsh build places interior nodes
// slightly differently, so bit-identical results are not expected, but both
// engineering quantities sit comfortably inside the +/-2% gate.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OpenFEAModelJson } from "@openfea/core";
import { solveCoreStatic } from "@openfea/solver-cpu";
import { beforeAll, describe, expect, it } from "vitest";
import { bracketGeoScript, bracketGeometrySourceMetadata } from "./bracketGeo";
import { parseGmshMeshToCoreVolumeMesh } from "./gmshMeshParser";
import { coreModelOnMesh, studyFixture } from "./testStudy";
import type { CoreVolumeMeshArtifact } from "./types";
import { meshGeoScriptToMshV2 } from "./wasmMesher";

type GoldenFixture = {
  request: {
    study: Record<string, unknown>;
    geometry: { descriptor: Record<string, unknown>; units?: "mm" | "m" };
    solverSettings: Record<string, unknown> & { elementOrder?: number };
  };
  response: {
    summary: { maxStress: number; maxDisplacement: number; reactionForce: number };
    artifacts: { meshSummary: { nodeCount: number; elementCount: number } };
  };
};

const goldenPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../apps/openfea-web/src/testdata/core-cloud-golden/bracket-static.json"
);

describe("wasm-meshed bracket vs Core Cloud golden (plan A-M2)", () => {
  let golden: GoldenFixture;
  let artifact: CoreVolumeMeshArtifact;
  let model: OpenFEAModelJson;

  const meshScript = async (geoScript: string) => {
    const meshed = await meshGeoScriptToMshV2(geoScript, { elementOrder: golden.request.solverSettings.elementOrder as 1 });
    const parsed = parseGmshMeshToCoreVolumeMesh(meshed.msh, {
      units: golden.request.geometry.units ?? "mm",
      sourceSelectionRefs: bracketGeometrySourceMetadata(),
      diagnostics: ["A-M2 golden parity test"]
    });
    // The recorded request already holds solver-frame directions.
    return { artifact: parsed, model: coreModelOnMesh(parsed, studyFixture(golden.request.study)) };
  };

  beforeAll(async () => {
    golden = JSON.parse(readFileSync(goldenPath, "utf8")) as GoldenFixture;
    // The golden bracket was meshed with elementOrder 1 (production api.ts
    // override: curved native Tet10 can invert around the drilled holes).
    expect(golden.request.solverSettings.elementOrder).toBe(1);
    // The recorded run merged the coplanar sides of the base and the upright.
    // The product keeps their seam (see the last test), which moves nodes.
    const recorded = bracketGeoScript(golden.request.geometry.descriptor).replace("Geometry.OCCUnionUnify = 0;", "Geometry.OCCUnionUnify = 1;");
    expect(recorded).toContain("Geometry.OCCUnionUnify = 1;");
    ({ artifact, model } = await meshScript(recorded));
  }, 180_000);

  it("reproduces the golden mesh within 10 percent (same .geo, same settings, wasm gmsh build)", () => {
    const goldenMesh = golden.response.artifacts.meshSummary;
    expect(artifact.metadata.connectedComponentCount).toBe(1);
    expect(artifact.metadata.meshQuality.invertedElementCount).toBe(0);
    expect(artifact.elements.every((element) => element.type === "Tet4")).toBe(true);
    expect(artifact.metadata.nodeCount).toBeGreaterThan(goldenMesh.nodeCount * 0.9);
    expect(artifact.metadata.nodeCount).toBeLessThan(goldenMesh.nodeCount * 1.1);
    expect(artifact.metadata.elementCount).toBeGreaterThan(goldenMesh.elementCount * 0.9);
    expect(artifact.metadata.elementCount).toBeLessThan(goldenMesh.elementCount * 1.1);
  });

  it("solves with solveCoreStatic to within 2 percent of the golden summary", { timeout: 120_000 }, () => {
    const solved = solveCoreStatic(model, {
      ...golden.request.solverSettings,
      method: "sparse",
      solverMode: "sparse"
    });
    expect(solved.ok, solved.ok ? undefined : JSON.stringify(solved.error)).toBe(true);
    if (!solved.ok) return;
    const summary = solved.result.summary;
    const goldenSummary = golden.response.summary;
    console.log(
      `[A-M2 parity] maxStress=${summary.maxStress} MPa (golden ${goldenSummary.maxStress}, ` +
        `${deltaPct(summary.maxStress, goldenSummary.maxStress)}) ` +
        `maxDisplacement=${summary.maxDisplacement} mm (golden ${goldenSummary.maxDisplacement}, ` +
        `${deltaPct(summary.maxDisplacement, goldenSummary.maxDisplacement)}) ` +
        `nodes=${artifact.metadata.nodeCount}/${golden.response.artifacts.meshSummary.nodeCount} ` +
        `elements=${artifact.metadata.elementCount}/${golden.response.artifacts.meshSummary.elementCount}`
    );
    expect(Math.abs(summary.maxStress - goldenSummary.maxStress) / goldenSummary.maxStress).toBeLessThan(0.02);
    expect(Math.abs(summary.maxDisplacement - goldenSummary.maxDisplacement) / goldenSummary.maxDisplacement).toBeLessThan(0.02);
    expect(Math.abs(summary.reactionForce - goldenSummary.reactionForce) / goldenSummary.reactionForce).toBeLessThan(0.001);
  });

  it("moves the deflection less than 2 percent and the peak stress less than 3 by keeping the seam between base and upright", { timeout: 180_000 }, async () => {
    const seamed = await meshScript(bracketGeoScript(golden.request.geometry.descriptor));
    const solved = solveCoreStatic(seamed.model, { ...golden.request.solverSettings, method: "sparse", solverMode: "sparse" });
    if (!solved.ok) throw new Error(JSON.stringify(solved.error));
    const { maxStress, maxDisplacement, reactionForce } = solved.result.summary;
    const goldenSummary = golden.response.summary;
    expect(Math.abs(maxStress - goldenSummary.maxStress) / goldenSummary.maxStress).toBeLessThan(0.03);
    expect(Math.abs(maxDisplacement - goldenSummary.maxDisplacement) / goldenSummary.maxDisplacement).toBeLessThan(0.02);
    expect(Math.abs(reactionForce - goldenSummary.reactionForce) / goldenSummary.reactionForce).toBeLessThan(0.001);
  });

  // The adapter-contract test lives in
  // apps/openfea-web/src/workers/wasmBracketAdapterContract.test.ts: the adapter
  // expects the DISPLAY-frame study (it applies displayDirectionToSolverFrame
  // itself), and this fixture's request.study is already dispatched/solver-frame —
  // feeding it back in double-remaps the load.
});

function deltaPct(actual: number, golden: number): string {
  return `${((100 * (actual - golden)) / golden).toFixed(2)}%`;
}
