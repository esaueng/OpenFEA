import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { elevateTet4MeshToTet10, extractBoundarySurfaceFacets, type OpenFEAModelJson } from "@openfea/core";
import { bracketDemoProject, bracketDisplayModel } from "@openfea/samples";
import { isModalResultSummary, type Project, type ResultField, type ResultSummary, type Study } from "@openfea/schema";
import { parseResultBundle } from "../appPersistence";
import { withFieldRunIds, type ResultsResponse } from "../lib/api";
import { openLocalProjectPayload } from "../localProjectFactory";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import { buildReportData } from "./reportData";

const PROJECTION_LINE = "Mesh projection for solve: Tet10 → Tet4 (local-modal-performance). Results are computed on the projected mesh.";

/**
 * An aluminum bar with a 10 mm square section, Kuhn-split and elevated to
 * Tet10: just above the 50,000 DOFs where earlier releases solved modes on a
 * Tet4 projection. The x = 0 face carries the bracket demo's fixed-support
 * selection.
 */
function largeModalBarModel(): OpenFEAModelJson {
  const [length, width] = [0.275, 0.01];
  const [along, across] = [110, 4];
  const nodeIndex = (i: number, j: number, k: number) => (i * (across + 1) + j) * (across + 1) + k;
  const coordinates: number[] = [];
  for (let i = 0; i <= along; i += 1) {
    for (let j = 0; j <= across; j += 1) {
      for (let k = 0; k <= across; k += 1) coordinates.push((length * i) / along, (width * j) / across, (width * k) / across);
    }
  }
  const tet4: number[][] = [];
  for (let i = 0; i < along; i += 1) {
    for (let j = 0; j < across; j += 1) {
      for (let k = 0; k < across; k += 1) {
        const c = [
          nodeIndex(i, j, k), nodeIndex(i + 1, j, k), nodeIndex(i + 1, j + 1, k), nodeIndex(i, j + 1, k),
          nodeIndex(i, j, k + 1), nodeIndex(i + 1, j, k + 1), nodeIndex(i + 1, j + 1, k + 1), nodeIndex(i, j + 1, k + 1)
        ] as const;
        tet4.push([c[0], c[1], c[2], c[6]], [c[0], c[2], c[3], c[6]], [c[0], c[3], c[7], c[6]], [c[0], c[7], c[4], c[6]], [c[0], c[4], c[5], c[6]], [c[0], c[5], c[1], c[6]]);
      }
    }
  }
  const elevated = elevateTet4MeshToTet10({ coordinates, elements: tet4 });
  const base: OpenFEAModelJson = {
    schema: "opencae.model",
    schemaVersion: "0.4.0",
    nodes: { coordinates: elevated.coordinates },
    materials: [{ name: "mat-aluminum-6061", type: "isotropicLinearElastic", youngModulus: 68.9e9, poissonRatio: 0.33, yieldStrength: 276e6, density: 2700 }],
    elementBlocks: [{ name: "actual-volume", type: "Tet10", material: "mat-aluminum-6061", connectivity: elevated.elements.flat() }],
    nodeSets: [],
    elementSets: [],
    boundaryConditions: [],
    loads: [],
    steps: [],
    coordinateSystem: { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" },
    meshProvenance: { kind: "opencae_core_fea", solver: "opencae-core-local", resultSource: "computed", meshSource: "actual_volume_mesh" }
  };
  const surfaceFacets = extractBoundarySurfaceFacets(base).map((facet) => (
    facet.nodes.every((node) => elevated.coordinates[node * 3] === 0)
      ? { ...facet, sourceSelectionRef: "selection-fixed-face", sourceFaceId: "face-base-left" }
      : facet
  ));
  return { ...base, surfaceFacets };
}

function modalStudyWithStoredMesh(model: OpenFEAModelJson): Study {
  const base = bracketDemoProject.studies[0]!;
  return {
    ...base,
    id: "study-modal-projected",
    name: "Modal Analysis",
    type: "modal_analysis",
    loads: [],
    loadCases: undefined,
    loadCombinations: undefined,
    solverSettings: { backend: "opencae_core_local", fidelity: "standard", modeCount: 1 },
    meshSettings: {
      preset: "fine",
      status: "complete",
      meshRef: "project-bracket-demo/mesh/core-volume-model.json",
      summary: {
        nodes: model.nodes.coordinates.length / 3,
        elements: model.elementBlocks[0]!.connectivity.length / 10,
        warnings: [],
        source: "actual_volume_mesh",
        artifacts: { meshConnectivity: { connectedComponents: 1 }, actualCoreModel: { model } }
      }
    } as Study["meshSettings"]
  } as Study;
}

function reportDiagnostics(study: Study, resultSummary: ResultSummary, resultFields: ResultField[], unitSystem: "SI" | "US" = "SI"): string[] {
  const project: Project = { ...bracketDemoProject, studies: [study] };
  return buildReportData({
    project,
    study,
    displayModel: bracketDisplayModel,
    resultSummary,
    answer: null,
    statement: { actions: [] },
    resultFields,
    solverMeshSummary: null,
    runTiming: null,
    unitSystem,
    captures: {},
    generatedAt: new Date("2026-11-13T12:00:00.000Z")
  }).diagnostics;
}

describe("modal Tet10 → Tet4 mesh projection in saved results and reports", () => {
  test("a large quadratic mesh is solved at full order, and a projection saved by an earlier release still reports", { timeout: 60_000 }, () => {
    const model = largeModalBarModel();
    const dofs = model.nodes.coordinates.length;
    expect(dofs).toBeGreaterThan(50_000);
    const study = modalStudyWithStoredMesh(model);

    const outcome = trySolveOpenFeaCoreStudy({ study, runId: "run-modal", displayModel: bracketDisplayModel });
    expect(outcome.ok, outcome.ok ? undefined : outcome.reason).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.solverBackend).toBe("opencae-core-modal-tet");
    const summary = outcome.result.summary;
    if (!isModalResultSummary(summary)) throw new Error("Expected a modal summary.");
    expect(summary.massParticipation?.computedOnProjectedModel).toBe(false);
    expect(summary.provenance).toMatchObject({ kind: "opencae_core_fea", resultSource: "computed", meshSource: "actual_volume_mesh" });
    expect(summary.diagnostics?.some((diagnostic) => diagnostic.meshProjection) ?? false).toBe(false);
    // Euler-Bernoulli first bending frequency of the clamped bar.
    const expected = (1.8751 ** 2 / (2 * Math.PI)) * Math.sqrt((68.9e9 * 0.01 ** 2) / (12 * 2700 * 0.275 ** 4));
    expect(Math.abs(summary.modes[0]!.frequencyHz / expected - 1)).toBeLessThan(0.02);

    const stamped = withFieldRunIds("run-modal", outcome.result as ResultsResponse);
    // What earlier releases stored for the same model.
    const projectionDiagnostic = {
      id: "modal-mesh-projection",
      severity: "warning",
      source: "solver",
      message: PROJECTION_LINE,
      suggestedActions: [],
      meshProjection: { sourceElementOrder: "Tet10", solveElementOrder: "Tet4", sourceDofs: dofs, solveDofs: 8_325, reason: "local-modal-performance" }
    };
    const earlierSummary = {
      ...stamped.summary,
      diagnostics: [projectionDiagnostic],
      massParticipation: { ...summary.massParticipation, computedOnProjectedModel: true }
    };
    const saved = JSON.parse(JSON.stringify({ completedRunId: "run-modal", summary: earlierSummary, fields: stamped.fields }));
    const reopened = parseResultBundle(saved, { provenance: "keep" });
    expect(reopened).toBeDefined();
    expect(reopened!.summary.diagnostics?.find((diagnostic) => diagnostic.id === "modal-mesh-projection")?.meshProjection)
      .toEqual(projectionDiagnostic.meshProjection);

    for (const unitSystem of ["SI", "US"] as const) {
      expect(reportDiagnostics(study, stamped.summary, stamped.fields, unitSystem)).not.toContain(PROJECTION_LINE);
      const diagnostics = reportDiagnostics(study, reopened!.summary, reopened!.fields, unitSystem);
      // Printed once, though both the message and the payload produce it.
      expect(diagnostics.filter((line) => line === PROJECTION_LINE)).toHaveLength(1);
    }
  });

  test("a project saved before the projection was persisted still opens and reports", () => {
    // Version-2 file written by the previous release: a projected modal result whose
    // summary has no projection diagnostic (only massParticipation.computedOnProjectedModel).
    const file = JSON.parse(readFileSync(resolve(__dirname, "../testdata/modal-projection/pre-projection-diagnostic-modal-project.openfea.json"), "utf8")) as Record<string, unknown>;
    const opened = openLocalProjectPayload(file);
    expect(opened.results).toBeDefined();
    const summary = opened.results!.summary;
    if (!isModalResultSummary(summary)) throw new Error("Expected a modal summary.");
    expect(summary.convergedModeCount).toBe(2);
    expect(summary.massParticipation?.computedOnProjectedModel).toBe(true);
    expect(summary.diagnostics?.some((diagnostic) => diagnostic.meshProjection)).toBe(false);
    const study = opened.project.studies[0]!;
    expect(study.type).toBe("modal_analysis");

    const diagnostics = reportDiagnostics(study, summary, opened.results!.fields);
    expect(diagnostics).toContain(summary.warning);
    // Nothing invents a projection payload the old file never stored.
    expect(diagnostics).not.toContain(PROJECTION_LINE);
  });

  test("results saved with the projection line but no structured payload still report it", () => {
    // Shape written after the summary started carrying solver warnings but before the
    // structured `meshProjection` payload was persisted.
    const file = JSON.parse(readFileSync(resolve(__dirname, "../testdata/modal-projection/pre-projection-diagnostic-modal-project.openfea.json"), "utf8")) as {
      project: Project;
      results: { summary: { diagnostics: unknown[] } };
    };
    file.results.summary.diagnostics = [{ id: "modal-mesh-projection", severity: "warning", source: "solver", message: PROJECTION_LINE, suggestedActions: [] }];
    const reopened = parseResultBundle(file.results, { provenance: "keep" });
    expect(reopened).toBeDefined();
    expect(reopened!.summary.diagnostics?.[0]).not.toHaveProperty("meshProjection");
    const diagnostics = reportDiagnostics(openLocalProjectPayload(file).project.studies[0]!, reopened!.summary, reopened!.fields);
    expect(diagnostics.filter((line) => line === PROJECTION_LINE)).toHaveLength(1);
  });

  test("an unreadable stored projection payload is dropped instead of rejecting the results", () => {
    const file = JSON.parse(readFileSync(resolve(__dirname, "../testdata/modal-projection/pre-projection-diagnostic-modal-project.openfea.json"), "utf8")) as {
      results: { summary: { diagnostics: unknown[] } };
    };
    file.results.summary.diagnostics = [{
      id: "modal-mesh-projection", severity: "warning", source: "solver", message: "Projected.", suggestedActions: [],
      meshProjection: { sourceElementOrder: "Hex27", solveElementOrder: "Tet4", sourceDofs: -1, solveDofs: 1, reason: "x" }
    }];
    const reopened = parseResultBundle((file as unknown as { results: unknown }).results, { provenance: "keep" });
    expect(reopened).toBeDefined();
    expect(reopened!.summary.diagnostics?.[0]?.message).toBe("Projected.");
    expect(reopened!.summary.diagnostics?.[0]?.meshProjection).toBeUndefined();
  });
});
