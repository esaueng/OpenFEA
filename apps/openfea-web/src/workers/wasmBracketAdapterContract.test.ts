// A-M2 adapter contract at the coordinate-frame boundary (plan 016): the app's
// study is in the DISPLAY frame and only the adapter turns its directions into
// the mesh's solver frame, so the recorded
// bracket meshed again must reproduce the recorded result.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Study } from "@openfea/schema";
import { buildOpenFeaCoreModelForStudy, hasActualCoreVolumeMesh, openFeaCoreEligibility } from "@openfea/core-adapter";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import { parseGmshMeshToCoreVolumeMesh } from "@openfea/mesh-intake";
import { meshGeoScriptToMshV2 } from "@openfea/mesh-intake/gmsh";
import { beforeAll, describe, expect, it } from "vitest";
import { bracketGeoScript, bracketGeometrySourceMetadata } from "../../../../libs/openfea-mesh-intake/src/bracketScriptFixture";
import { createLocalSampleProject } from "../localProjectFactory";
import { studyWithWasmMeshSummary } from "./stepProofScenario";

type GoldenFixture = {
  request: {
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
  "../testdata/core-cloud-golden/bracket-static.json"
);

const FIXED_NOW = "2026-07-06T00:00:00.000Z";

describe("wasm-meshed bracket through the adapter (display-frame contract)", () => {
  let golden: GoldenFixture;
  let displayStudy: Study;
  let displayModel: DisplayModel;
  let study: Study;

  beforeAll(async () => {
    golden = JSON.parse(readFileSync(goldenPath, "utf8")) as GoldenFixture;
    expect(golden.request.solverSettings.elementOrder).toBe(1);

    // Display-frame inputs exactly as the app holds them.
    const sample = await createLocalSampleProject("bracket", "static_stress", FIXED_NOW);
    const baseStudy = sample.project.studies[0];
    if (!baseStudy) throw new Error("bracket sample produced no study");
    // The recorded run pushed 500 N straight down; the sample's own load is another one.
    const recordedLoad = { value: 500, units: "N", direction: [0, -1, 0] };
    displayStudy = { ...baseStudy, loads: baseStudy.loads.map((load) => ({ ...load, parameters: recordedLoad })) } as Study;
    displayModel = sample.displayModel;

    // Mesh with the golden's recorded settings, stored as lib/wasmMeshing.ts does.
    // The recorded run merged the coplanar sides of base and upright, where the
    // sample has a seam.
    const recordedScript = bracketGeoScript(golden.request.geometry.descriptor).replace("Geometry.OCCUnionUnify = 0;", "Geometry.OCCUnionUnify = 1;");
    const meshed = await meshGeoScriptToMshV2(recordedScript, {
      elementOrder: golden.request.solverSettings.elementOrder as 1
    });
    const artifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, {
      units: golden.request.geometry.units ?? "mm",
      sourceSelectionRefs: bracketGeometrySourceMetadata(),
      diagnostics: ["A-M2 adapter contract test"]
    });
    study = studyWithWasmMeshSummary({ study: displayStudy, artifact });
  }, 180_000);

  it("meshes the recorded script to about the recorded counts", () => {
    const { nodeCount, elementCount } = golden.response.artifacts.meshSummary;
    const { nodes, elements } = study.meshSettings.summary!;
    expect(Math.abs(nodes / nodeCount - 1)).toBeLessThan(0.1);
    expect(Math.abs(elements / elementCount - 1)).toBeLessThan(0.1);
  });

  it("turns a viewer-down load into the mesh's -Z and leaves the study alone", () => {
    const before = structuredClone(displayStudy);
    expect(displayStudy.loads[0]!.parameters.direction).toEqual([0, -1, 0]);
    const [load] = buildOpenFeaCoreModelForStudy(study, displayModel).model.loads;
    if (load?.type !== "surfaceForce") throw new Error(`Expected a surface force, got ${load?.type}.`);
    expect(load.totalForce.map((value) => value + 0)).toEqual([0, 0, -Number(displayStudy.loads[0]!.parameters.value)]);
    expect(displayStudy).toEqual(before);
  });

  it("solves the stored artifact within 2 percent of the golden summary", { timeout: 120_000 }, () => {
    expect(hasActualCoreVolumeMesh(study, displayModel)).toBe(true);
    const eligibility = openFeaCoreEligibility(study, displayModel);
    expect(eligibility.ok, eligibility.ok ? undefined : eligibility.reason).toBe(true);

    const outcome = trySolveOpenFeaCoreStudy({ study, runId: "run-a-m2-adapter-contract", displayModel });
    expect(outcome.ok, outcome.ok ? undefined : outcome.reason).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.solverBackend).toBe("opencae-core-sparse-tet");
    if (!isStructuralResultSummary(outcome.result.summary)) throw new Error("Expected structural adapter results.");
    const goldenSummary = golden.response.summary;
    expect(Math.abs(outcome.result.summary.maxStress - goldenSummary.maxStress) / goldenSummary.maxStress).toBeLessThan(0.02);
    expect(Math.abs(outcome.result.summary.maxDisplacement - goldenSummary.maxDisplacement) / goldenSummary.maxDisplacement).toBeLessThan(0.02);
    expect(Math.abs(outcome.result.summary.reactionForce / goldenSummary.reactionForce - 1)).toBeLessThan(0.001);
  });
});
