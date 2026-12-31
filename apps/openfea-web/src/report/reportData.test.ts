import { storedColumns } from "@openfea/study-core";
import { describe, expect, test } from "vitest";
import { bracketDemoProject, bracketDisplayModel } from "@openfea/samples";
import type { MeshConvergenceRecord, Project, ResultField, ResultProvenance, ResultSummary, SolveRecord, StructuralResultSummary, Study } from "@openfea/schema";
import { fromDisplayUnit } from "@openfea/units";
import { buildReportData, suggestedReportFilename } from "./reportData";
import type { ReportData } from "./reportTypes";
import type { CapturedFigureView, ResultViewCaptures } from "./captureResultViews";
import { createLocalSampleProject } from "../localProjectFactory";
import { convergenceSetupFingerprint } from "../meshConvergence";
import { bucklingSummary, harmonicSummary, nonlinearSummary } from "../newAnalysisFixtures";
import { resolveResultColorScale } from "../resultColorScale";
import { formatDeformationFactor, resolvedDeformation } from "../resultDeformation";
import { TET4_BENDING_LOCKING_NOTE } from "../runAdvisories";
import { rebaseSafetyFactorSummary, resolveSafetyFactorBasis } from "../safetyFactorBasis";
import { answerFor } from "../state/answer";
import { resultStatement } from "../state/answerStrip";
import { askRun, setupOf, summaryOf } from "../state/analysisAnswers.testSupport";
import { studyAnswerOf } from "../state/testSupport";
import { setupFingerprint } from "../state/runInputs";
import { resultSummaryForUnits } from "../unitDisplay";

const productionSummary: StructuralResultSummary = {
  maxStress: 142,
  maxStressUnits: "MPa",
  maxDisplacement: 0.184,
  maxDisplacementUnits: "mm",
  safetyFactor: 1.8,
  reactionForce: 500,
  reactionForceUnits: "N",
  loadSummary: { appliedLoadMagnitude: 500 },
  provenance: {
    kind: "opencae_core_fea",
    solver: "opencae-core-sparse-tet",
    coreVersion: "0.2.0",
    solverCpuVersion: "0.2.0",
    runnerVersion: "browser-0.2.0",
    meshSource: "actual_volume_mesh",
    resultSource: "computed",
    units: "mm-N-s-MPa"
  },
  diagnostics: [{ id: "solver-note", severity: "warning", source: "solver", message: "Fixture diagnostic, reproduced verbatim.", suggestedActions: [] }]
};

const fields: ResultField[] = [
  { id: "stress", runId: "run", type: "stress", location: "node", values: [0, 142], min: 0, max: 142, units: "MPa" },
  { id: "displacement", runId: "run", type: "displacement", location: "node", values: [0, 0.184], min: 0, max: 0.184, units: "mm" }
];

function report(overrides: Partial<Parameters<typeof buildReportData>[0]> = {}) {
  const project: Project = { ...bracketDemoProject, studies: bracketDemoProject.studies.map((study) => ({ ...study })) };
  const study = project.studies[0]!;
  const solved = { project, study, displayModel: bracketDisplayModel, resultSummary: productionSummary, ...overrides };
  const answer = overrides.answer ?? (solved.displayModel && studyAnswerOf({ ...solved, displayModel: solved.displayModel, result: { summary: solved.resultSummary, runId: "run", fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: null } }));
  return buildReportData({
    project,
    study,
    displayModel: bracketDisplayModel,
    resultSummary: productionSummary,
    answer,
    statement: resultStatement({ answer: answer || null }),
    resultFields: fields,
    solverMeshSummary: null,
    runTiming: { elapsedMs: 1234 },
    unitSystem: "SI",
    captures: {
      stress: { png: "data:image/png;base64,stress", fieldId: "stress", selection: "static" }
    },
    generatedAt: new Date("2026-07-10T12:34:56.000Z"),
    ...overrides
  });
}

/** A stress figure as the viewer drew it. */
function drawnAs(view: Partial<CapturedFigureView>): ResultViewCaptures {
  const colorScale = resolveResultColorScale({ type: "stress", automaticRange: { min: 0, max: 142 } });
  return { stress: { png: "data:image/png;base64,stress", fieldId: "stress", selection: "static", view: { showDeformed: true, deformation: null, colorScale, ...view } } };
}

/** What a solve of the bracket sample records about itself: linear elements, some of them poor. */
const bracketRecord: SolveRecord = {
  version: 1,
  solvedAt: "2026-07-10T12:30:00.000Z",
  solveMs: 5120,
  mesh: { elementType: "Tet4", nodes: 557, elements: 1605, totalDofs: 1671, freeDofs: 1503, elementSizeMm: 9.2, preset: "medium", flaggedElements: 64 },
  equations: { residual: 7e-11, residualKind: "relative_residual", equilibriumError: 2e-12 },
  stress: { elementPeak: 142, nodalAverageAtPeak: 120, peakPointMm: [12.5, 17, 8], peakSite: "support_edge", distanceToSupportMm: 0 }
};

/** The same result with what its answer needs: the highest stress is in the rest of the part. */
const placedSummary: StructuralResultSummary = {
  ...productionSummary,
  solveRecord: { ...bracketRecord, mesh: { ...bracketRecord.mesh, elementType: "Tet10", flaggedElements: 0 }, stress: { elementPeak: 142, regions: { rest: { stress: 142, safetyFactor: 1.8, pointMm: [0, 0, 0] } } } }
};

const capacityOf = ({ resultParts }: ReportData) => resultParts.find(({ title }) => title === "Load capacity");

describe("buildReportData", () => {
  test.each(["SI", "US"] as const)("reports thermal material and boundary physics in %s reports", (unitSystem) => {
    const baseStudy = bracketDemoProject.studies[0]!;
    const study = { ...baseStudy, type: "steady_state_thermal" as const,
      constraints: baseStudy.constraints.map((support) => ({ ...support, type: "prescribed_temperature" as const, parameters: { value: 20, units: "°C" } })),
      loads: baseStudy.loads.map((load) => ({ ...load, type: "heat_flux" as const }))
    };
    const data = report({ unitSystem, study, resultSummary: {
      analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 24,
      temperatureUnits: "°C", maxHeatFlux: 10, heatFluxUnits: "W/m^2",
      appliedHeat: 8, generatedHeat: 0, reactionHeat: -8, heatRateUnits: "W",
      energyBalanceRelativeError: 0, provenance: productionSummary.provenance
    } });
    expect(data.materials.headers).toEqual(["Material / target", `Thermal conductivity (${unitSystem === "US" ? "BTU/(h·ft·°F)" : "W/(m·K)"})`]);
    expect(Number(data.materials.rows[0]?.[1])).toBeCloseTo(unitSystem === "US" ? 167 / 1.730735 : 167, 1);
    // A fixed temperature and convection carry heat away too, so not "conduction only".
    expect(data.solver.find((row) => row.label === "Assumptions")?.value).toContain("no radiation");
    expect(data.boundaryFigure.title).toBe("Temperatures and heat loads on the part");
    expect(data.boundaryFigure.caption).toBe("The part as drawn. Labels match the Temperatures and Heat loads tables.");
    expect([data.supports.title, data.supports.headers[1], data.loads.title, data.loads.headers[1]]).toEqual(["Temperatures", "Temperature", "Heat loads", "Heat load"]);
    expect(data.supports.rows[0]?.slice(0, 2)).toEqual(["T 1", unitSystem === "US" ? "Fixed temperature (68\u00a0°F)" : "Fixed temperature (20\u00a0°C)"]);
    expect(data.loads.rows[0]?.slice(1, 2)).toEqual(["Heat flux"]);
    expect(data.loads.rows[0]?.[3]).toBe("Into the part");
    expect(data.figures[0]!.caption).toContain("Shape as drawn");
    expect(data.figures[1]!.caption).not.toContain("Bent shape");
    expect(data.resultParts[0]!.title).toBe("Heat balance");
    expect(data.resultParts[0]!.rows).toContainEqual({ label: "Heat out at fixed temperatures", value: "8 W" });
  });
  test("names the solver version of a heat result, and leaves it out of one saved without", () => {
    const study = { ...bracketDemoProject.studies[0]!, type: "steady_state_thermal" as const };
    const solverOf = (versions: Partial<ResultProvenance>) => report({ study, resultSummary: {
      analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 24, temperatureUnits: "°C", maxHeatFlux: 10, heatFluxUnits: "W/m^2",
      appliedHeat: 8, generatedHeat: 0, reactionHeat: -8, heatRateUnits: "W", energyBalanceRelativeError: 0,
      provenance: { kind: "opencae_core_fea", solver: "opencae-core-steady-thermal", meshSource: "actual_volume_mesh", resultSource: "computed", units: "m-N-s-Pa", ...versions }
    } }).solver.find(({ label }) => label === "Solver")?.value;
    expect(solverOf({ coreVersion: "0.1.5", solverCpuVersion: "0.1.5", runnerVersion: "browser-0.1.0" })).toBe("OpenFEA Core Local (in-browser), version 0.1.5");
    expect(solverOf({})).toBe("OpenFEA Core Local");
  });

  test("captions the figure with the exaggeration applied, not the emphasis slider", () => {
    // The reported defect: the caption printed the panel's slider value (1-4) and called it
    // the exaggeration, while the shape was auto-fitted to 8% of model extent and THEN
    // multiplied by that slider — routinely a factor in the hundreds or thousands.
    const caption = report({ captures: drawnAs({ deformation: { kind: "displacement", factor: 2150.4 } }) }).figures[0]!.caption;
    expect(caption).toContain("Bent shape, ×2,150 exaggeration (display only).");
  });

  test("never presents a mode shape's emphasis as a displacement exaggeration", () => {
    // Modal amplitudes are normalized and carry no physical magnitude.
    const data = report({ captures: drawnAs({ deformation: { kind: "mode_shape", factor: 1.8 } }) });

    expect(data.figures[0]!.caption).toContain("visual emphasis (display only)");
    expect(data.figures[0]!.caption).not.toContain("exaggeration");
  });

  test("claims no factor when the viewport could not resolve one", () => {
    const data = report({ captures: drawnAs({ deformation: null }) });
    expect(data.figures[0]!.caption).toContain("Bent shape (display only)");
    expect(data.figures[0]!.caption).not.toMatch(/×[\d,.]+ exaggeration/);
  });

  test("reports the same factor the viewport legend derives", () => {
    // Both sides call resolvedDeformation, so this pins that the report is fed the resolved
    // number rather than recomputing it — the drift that produced the original bug.
    const surfaceMesh = {
      id: "surface-1",
      nodes: [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]],
      triangles: [[0, 1, 2]],
      coordinateSpace: "solver" as const
    };
    const displacement: ResultField = {
      id: "disp",
      type: "displacement",
      location: "node",
      units: "mm",
      surfaceMeshRef: "surface-1",
      label: "Displacement",
      min: 0,
      max: 0.2,
      values: [0, 0.1, 0.15, 0.2],
      vectors: [[0, 0, 0], [0, 0, 0.1], [0, 0, 0.15], [0, 0, 0.2]]
    } as unknown as ResultField;

    const resolved = resolvedDeformation({
      surfaceMesh: surfaceMesh as never,
      resultFields: [displacement],
      resultMode: "displacement",
      deformationScale: 1.8,
      showDeformed: true
    });
    expect(resolved?.kind).toBe("displacement");
    // Auto-fit puts peak displacement at 8% of the model diagonal, then the slider scales it,
    // and the mm-on-solver-metres correction multiplies by 1000 — nowhere near 1.8.
    expect(resolved!.factor).toBeGreaterThan(100);

    const data = report({ captures: drawnAs({ deformation: resolved }) });
    expect(data.figures[0]!.caption).toContain(`×${Math.round(resolved!.factor).toLocaleString()} exaggeration`);
  });

  test("keeps sub-10 factors to one decimal and never rounds one away", () => {
    // formatDeformationFactor switches to whole numbers at 10; below it a factor must keep
    // its decimal rather than collapsing to a bare integer.
    expect(formatDeformationFactor(2.5)).toBe("2.5");
    expect(formatDeformationFactor(9.94)).toBe("9.9");
    expect(formatDeformationFactor(10)).toBe("10");
    expect(formatDeformationFactor(2150.4)).toBe("2,150");
    const data = report({ captures: drawnAs({ deformation: { kind: "displacement", factor: 2.5 } }) });
    expect(data.figures[0]!.caption).toContain("×2.5 exaggeration");
  });

  test("resolves no factor when nothing on the surface is deforming", () => {
    const surfaceMesh = {
      id: "surface-1",
      nodes: [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]],
      triangles: [[0, 1, 2]],
      coordinateSpace: "solver" as const
    } as never;
    const base = {
      id: "disp",
      type: "displacement",
      location: "node",
      units: "mm",
      surfaceMeshRef: "surface-1",
      label: "Displacement",
      min: 0,
      max: 0.2,
      values: [0, 0.1, 0.15, 0.2]
    };

    const common = { surfaceMesh, resultMode: "displacement" as const, deformationScale: 1.8, showDeformed: true };

    // No vectors at all — nothing to displace.
    expect(resolvedDeformation({ ...common, resultFields: [base as unknown as ResultField] })).toBeNull();
    // Vectors present but all zero: the auto-fit divides by a zero peak, so the factor
    // degenerates to 0 and must be reported as "no factor" rather than "×0".
    const zeroed = { ...base, max: 0, values: [0, 0, 0, 0], vectors: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] };
    expect(resolvedDeformation({ ...common, resultFields: [zeroed as unknown as ResultField] })).toBeNull();
    // Not deformed, and no surface, are both null regardless of the fields.
    const real = { ...base, vectors: [[0, 0, 0], [0, 0, 0.1], [0, 0, 0.15], [0, 0, 0.2]] } as unknown as ResultField;
    expect(resolvedDeformation({ ...common, resultFields: [real], showDeformed: false })).toBeNull();
    expect(resolvedDeformation({ ...common, resultFields: [real], surfaceMesh: undefined })).toBeNull();
    // A mode shape with no mode-shape field on this surface reports nothing either: the
    // field guard gates both modes, matching the viewport legend.
    expect(resolvedDeformation({ ...common, resultFields: [real], resultMode: "mode_shape" })).toBeNull();
  });

  test("a report of results from a project file says so and keeps their checks", () => {
    const own = report();
    const data = report({ resultSummary: { ...productionSummary, provenance: { ...productionSummary.provenance!, importedFromFile: true } } });
    const label = "OpenFEA Core Local (according to a project file, not confirmed by a new run)";
    expect(data).toMatchObject({ provenanceTier: "imported_file", provenanceLabel: label });
    expect(data.solver).toContainEqual({ label: "Solver", value: `${label}, version 0.2.0` });
    // The label stands under the sentence, so the line below the figure does not say it again.
    expect(data.computed).toBe("42,381 (est.) nodes · 26,944 (est.) elements · solver version 0.2.0");
    expect(data.resultQuality.rows[0]).toEqual(["Result source", "From project file", expect.anything(), expect.stringContaining("Run the study again")]);
    // A result computed here says so last, among what passed.
    expect(own.resultQuality.rows.at(-1)!.slice(0, 2)).toEqual(["Result source", "Computed FEA"]);
    expect(data.resultQuality.rows.slice(1)).toEqual(own.resultQuality.rows.slice(0, -1));
  });

  test("preserves honest panel formatting and estimated mesh labels", () => {
    const data = report();

    expect(data.provenanceLabel).toBe("OpenFEA Core Local (in-browser)");
    expect(data.solver).toContainEqual({ label: "Solver", value: "OpenFEA Core Local (in-browser), version 0.2.0" });
    expect(data.keyResults).toContainEqual({ label: "Highest stress", value: "142 MPa" });
    expect(data.keyResults.map((row) => row.label)).not.toContain("Failure check");
    expect(data.mesh).toContainEqual({ label: "Nodes", value: "42,381 (est.)" });
    // Nothing in this saved result says which elements it used.
    expect(data.mesh).toContainEqual({ label: "Element type", value: "--" });
    expect(data.diagnostics).toContain("Fixture diagnostic, reproduced verbatim.");
    expect(data.figures[1]!.png).toBeUndefined();
    expect(data.figures[1]!.unavailableLabel).toBe("The 3D view did not provide this image.");
    expect(data.filename).toBe("OpenFEA-Report_bracket-demo_2026-07-10.pdf");
  });

  test("describes the mesh and solve from the result's own record", () => {
    const data = report({ resultSummary: { ...productionSummary, solveRecord: bracketRecord }, runTiming: null });
    const mesh = Object.fromEntries(data.mesh.map((row) => [row.label, row.value]));
    expect(mesh).toMatchObject({ "Element type": "Linear tetrahedra (Tet4)", Nodes: "557", Elements: "1,605", "Degrees of freedom": "1,671 (1,503 free)", "Element size": "9.2 mm" });
    const solver = Object.fromEntries(data.solver.map((row) => [row.label, row.value]));
    expect(solver["Solve time"]).toBe("5.1 s");
    expect(solver["Solved on"]).toMatch(/^2026-07-\d\d \d\d:\d\d$/);
    expect(solver["Solver method"]).toBe("Linear static");
    expect(data.resultQuality.rows.find(([label]) => label === "Error left in the equations")?.[1]).toBe("7.0e-11");
    expect(data.computed).toMatch(/^557 nodes · 1,605 elements · linear tetrahedra \(Tet4\) · OpenFEA Core Local, version 0\.2\.0 · computed on 2026-07-\d\d\s\d\d:\d\d$/);
    expect(data.results).toContainEqual({ label: "Averaged stress at the same node", value: "120 MPa" });
    expect(data.results).toContainEqual({ label: "Place of the highest stress", value: "X 12.5, Y 17, Z 8 mm" });
    // A record replaces the mesh saved with the study, which may have been regenerated since.
    expect(report({ resultSummary: { ...productionSummary, solveRecord: bracketRecord }, solverMeshSummary: { nodes: 9, elements: 9, warnings: [], source: "core_solver" } }).mesh).toContainEqual({ label: "Nodes", value: "557" });
    expect(report({ runTiming: null }).solver).toContainEqual({ label: "Solve time", value: "Not recorded" });
  });

  test("names the mesher of the solved mesh, and why it was Gmsh, where the run recorded it", () => {
    const mesherOf = (mesher?: SolveRecord["mesh"]["mesher"]) => report({ resultSummary: { ...productionSummary, solveRecord: { ...bracketRecord, mesh: { ...bracketRecord.mesh, mesher } } } }).mesh.find(({ label }) => label === "Mesher")?.value;
    expect(mesherOf({ name: "openfea" })).toBe("OpenFEA");
    expect(mesherOf({ name: "gmsh", reason: { code: "several-bodies", message: "the file has several bodies" } })).toBe("Gmsh, because the file has several bodies");
    expect(mesherOf()).toBeUndefined();
  });

  test("carries the quality checks, and the verdict is the sentence of the answer", () => {
    const data = report({ resultSummary: { ...productionSummary, solveRecord: bracketRecord } });
    const status = Object.fromEntries(data.resultQuality.rows.map(([label, , grade]) => [label, grade]));
    expect(status).toMatchObject({ Elements: "Check", "Poorly shaped elements": "Check", "Mesh check": "Check" });
    expect(data.statement).toMatchObject({ sign: "undecided", word: "Undecided", sentence: "The highest stress is at the edge of the held face, where it has no settled value." });
    // No factor stands for a stress without a settled value, but what was asked is said.
    expect(data.goals!.rows).toEqual([["Safety factor, at least 2", "--", "--", "Open"]]);
    const placed = report({ resultSummary: placedSummary });
    expect(placed.statement).toMatchObject({ sign: "missed", word: "No", gauge: { found: "1.8", caption: "Safety factor", asked: "asked 2", isSettled: true } });
    expect(placed.statement.gauge!.position).toBeLessThan(0.5);
    // Nor has it a gauge.
    expect(data.statement).not.toHaveProperty("gauge");
    expect(placed.goals).toEqual({
      headers: ["Asked", "Found", "Where", "Result"],
      rows: [["Safety factor, at least 2", "1.8", "--", "Missed"]],
      footnote: "This is the starting goal. The study has none of its own."
    });
    // A result of an earlier version does not say whether its highest stress has a settled value at all.
    expect(report().statement.word).toBe("Undecided");
    expect(report().goals!.rows[0]!.slice(0, 2).concat(report().goals!.rows[0]!.at(-1)!)).toEqual(["Safety factor, at least 2", "1.8", "Open"]);
  });

  test("states the goal, the open point and the reason it was accepted for", () => {
    const at = (stress: number) => ({ stress, safetyFactor: 276 / stress, pointMm: [0, 0, 0] as [number, number, number] });
    const solveRecord: SolveRecord = { ...bracketRecord, mesh: { ...bracketRecord.mesh, elementType: "Tet10" }, stress: { elementPeak: 150, regions: { corner: { ...at(150), bandMm: 5 }, rest: at(60) } } };
    const resultSummary = { ...productionSummary, maxStress: 150, safetyFactor: 1.84, solveRecord };
    const goal = { safetyFactor: 3, maxDisplacementMm: 0.2 };
    const study = { ...bracketDemoProject.studies[0]!, goal } as Study;
    const open = report({ study, resultSummary });
    expect(open.statement).toMatchObject({ word: "Undecided", sentence: "Safety factor 4.6 away from the sharp corner, asked 3. Moves 0.184 mm, allowed 0.2 mm.", gauge: { found: "4.6", asked: "asked 3", isSettled: false } });
    expect(open.keyResults[0]).toEqual({ label: "Highest stress, whole part", value: "150 MPa" });
    expect(open.goals!.rows.map((row) => [row[0], row[1], row.at(-1)])).toEqual([["Safety factor, at least 3", "4.6", "Open"], ["Movement, at most 0.2\u00a0mm", "0.184 mm", "Met"]]);
    expect(open.goals!.rows[0]![2]).toBe("Away from the sharp inside corner");
    expect(open.goals!.footnote).toBeUndefined();
    // The corner, which that factor leaves out, decides before the loads are that much larger.
    expect(capacityOf(open)).toBeUndefined();
    expect(open.points).toEqual([{ title: "Sharp inside corner", state: "Open", notes: [expect.stringContaining("grows without limit"), expect.stringContaining("left out")] }]);

    const accepted = { ...study, acceptedPoint: { point: "corner", reason: "The real part has a 4 mm fillet.", setupFingerprint: setupFingerprint(bracketDemoProject, study, bracketDisplayModel) } } as Study;
    const data = report({ study: accepted, resultSummary });
    expect(data.statement).toMatchObject({ sign: "probable", word: "Probably", sentence: expect.stringMatching(/^With 1 point you accepted\. /) });
    expect(data.points).toEqual([{ title: "Sharp inside corner", state: "Accepted", notes: ["Reason: The real part has a 4 mm fillet.", expect.stringContaining("left out")] }]);
    expect(data.goals!.rows.map((row) => row.at(-1))).toEqual(["Met", "Met"]);
  });

  test("a passed check with finer meshes settles what one mesh can only guess, and nothing calls the answer unreliable", () => {
    const at = (stress: number) => ({ stress, safetyFactor: 276 / stress, pointMm: [0, 0, 0] as [number, number, number] });
    const solveRecord: SolveRecord = { ...bracketRecord, mesh: { ...bracketRecord.mesh, elementType: "Tet10", flaggedElements: 0, preset: "fine" }, stress: { elementPeak: 60, nodalAverageAtPeak: 40, energyNormError: 0.15, regions: { rest: at(60) } } };
    const resultSummary = { ...productionSummary, maxStress: 60, safetyFactor: 4.6, solveRecord };
    const study = bracketDemoProject.studies[0]!;
    if (study.type !== "static_stress") throw new Error("Expected a static study.");
    const rungs = (["coarse", "medium", "fine"] as const).map((requestedPreset, index): MeshConvergenceRecord["rungs"][number] => ({
      requestedPreset, status: "complete", elementType: "Tet10", actualNodeCount: [300, 1500, 9000][index], actualElementCount: [200, 1000, 6000][index], totalDofs: [900, 4500, 27_000][index], freeDofs: [800, 4400, 26_000][index],
      maxDisplacement: [0.18, 0.183, 0.184][index], displacementUnits: "mm", rawElementPeakVonMises: [57, 59, 60][index], stressUnits: "MPa", regions: { rest: at([57, 59, 60][index]!) }
    }));
    const setupFingerprint = convergenceSetupFingerprint({ project: bracketDemoProject, study, caseId: "case-default", displayModel: bracketDisplayModel });
    const record: MeshConvergenceRecord = { id: "c", studyId: study.id, caseId: "case-default", createdAt: "2026-09-01T00:00:00.000Z", completedAt: "2026-09-01T00:01:00.000Z", rungs, classification: "apparent_convergence", setupFingerprint };
    const alone = report({ resultSummary });
    const data = report({ project: { ...bracketDemoProject, convergenceRecords: [record] }, resultSummary });
    expect(alone.statement.word).toBe("Probably");
    expect(data.statement.word).toBe("Yes");
    const grades = ({ resultQuality }: typeof data) => Object.fromEntries(resultQuality.rows.map(([label, , grade]) => [label, grade]));
    expect(grades(alone)).toMatchObject({ "Stress jump at the highest stress": "Concern", "Estimated mesh error": "Concern" });
    expect(grades(data)).toMatchObject({ "Stress jump at the highest stress": "Pass", "Estimated mesh error": "Pass", "Mesh check": "Pass" });
    for (const made of [alone, data]) expect(capacityOf(made)!.note).not.toContain("not reliable");
  });

  test("gives load directions and dimensions in the global axes of the figures", () => {
    const data = report();
    // Stored as display -Y and 120 x 88 x 34 with Y up; the part is solved and drawn with Z up.
    expect(data.loads.headers).toEqual(["Label", "Load", "Magnitude", "Direction", "Target"]);
    expect(data.loads.rows[0]).toEqual(["L1", "Force (total over the face)", "500 N", "Global -Z, into the face", "Top load face"]);
    expect(data.geometry).toContainEqual({ label: "Dimensions (X × Y × Z)", value: "120 × 34 × 88 mm" });
  });

  test("keeps an oblique direction as components, and a payload as mass with its weight", () => {
    const study = bracketDemoProject.studies[0]!;
    const load = study.loads[0]!;
    const direction = (parameters: Record<string, unknown>, type: typeof load.type = "force") =>
      report({ study: { ...study, loads: [{ ...load, type, parameters: { ...load.parameters, ...parameters } }] } as Study }).loads.rows[0]!;
    expect(direction({ direction: [0.6, -0.8, 0] })[3]).toBe("(0.600, 0.000, -0.800)");
    expect(direction({ value: 5, units: "kg" }, "gravity").slice(1, 4)).toEqual(["Payload mass", "5 kg (49.03 N weight)", "Global -Z, into the face"]);
  });

  test("says which side of the face a pressure acts on, also where no single axis can", async () => {
    const { project, displayModel } = await createLocalSampleProject("bracket", "static_stress", "2026-07-06T00:00:00.000Z");
    const study = project.studies[0]!;
    const direction = (faceId: string, parameters: Record<string, unknown>) => {
      const selection = study.namedSelections.find(({ geometryRefs }) => geometryRefs[0]?.entityId === faceId)!;
      const load = { ...study.loads[0]!, type: "pressure" as const, selectionRef: selection.id, parameters: { value: 1, units: "kPa", ...parameters } };
      return report({ project, displayModel, study: { ...study, loads: [load] } as Study }).loads.rows[0]![3];
    };
    expect(direction("face-load-top", { direction: [0, -1, 0], directionMode: "Opposite normal" })).toBe("Global -Z, into the face");
    expect(direction("face-upright-hole", { direction: [0, 0, 0], directionMode: "Normal" })).toBe("Out of the face, at right angles to it");
    expect(direction("face-upright-hole", { direction: [0, 0, -1], directionMode: "Opposite normal" })).toBe("Into the face, at right angles to it");
    // A direction fixed by an older study stays an axis.
    expect(direction("face-upright-left", { direction: [0, -1, 0], directionMode: "-Z" })).toBe("Global -Z");
  });

  test("takes the legend from the color scale the figure was drawn with", () => {
    const colorScale = resolveResultColorScale({ type: "stress", automaticRange: { min: 0, max: 142 }, setting: { rangeMode: "manual", manualMin: 0, manualMax: 60, bands: "bands8" } });
    const [figure] = report({ captures: drawnAs({ showDeformed: false, colorScale }) }).figures;
    expect(figure!.legend).toMatchObject({ min: "0 MPa", max: "60 MPa" });
    expect(new Set(figure!.legend.colors).size).toBe(8);
    expect(figure!.caption).toContain("Magenta is above 60 MPa.");
    expect(figure!.caption).not.toMatch(/end colors|grey/i);
    expect(figure!.caption).toContain("Shape as drawn.");
    expect(figure!.caption).toContain("The colors show averages at the nodes. The highest stress is the largest value in one element, not averaged, 142 MPa.");
  });

  test("calls the end of a scale what it is: the largest value, the limit of the material, or neither", () => {
    const figure = (highest: number, view: Partial<CapturedFigureView>) => {
      const stress = { ...fields[0]!, values: [0, highest], min: 0, max: highest };
      return report({ resultFields: [stress, fields[1]!], captures: drawnAs(view) }).figures[0]!;
    };
    const range = { type: "stress" as const, automaticRange: { min: 0, max: 142 } };
    expect(figure(142, { colorScale: resolveResultColorScale(range) }).legend).toMatchObject({ minName: "Lowest", maxName: "Highest", max: "142 MPa" });

    const atLimit = { colorScale: resolveResultColorScale({ ...range, limit: 276 }), limitName: "Yield strength" };
    const below = figure(142, atLimit);
    expect(below.legend).toMatchObject({ min: "0 MPa", max: "276 MPa", maxName: "Yield strength" });
    expect(below.legend.minName).toBeUndefined();
    expect(below.caption).toContain("The colors end at the yield strength, 276 MPa. No averaged value is over it.");
    expect(below.caption).not.toMatch(/magenta/i);
    expect(figure(300, atLimit).caption).toContain("Magenta is over the yield strength, 276 MPa.");

    const typed = figure(142, { colorScale: resolveResultColorScale({ ...range, setting: { rangeMode: "manual", manualMin: 10, manualMax: 20, bands: "continuous" } }) }).legend;
    expect(typed).toMatchObject({ min: "10 MPa", max: "20 MPa" });
    expect([typed.minName, typed.maxName]).toEqual([undefined, undefined]);
  });

  test("explains the colors of values outside a typed range as the figure paints them", () => {
    const caption = (min: number, max: number) => {
      const stress = { ...fields[0]!, values: [min, max], min, max };
      const colorScale = resolveResultColorScale({ type: "stress", automaticRange: stress, setting: { rangeMode: "manual", manualMin: 10, manualMax: 20, bands: "continuous" } });
      return report({ resultFields: [stress, fields[1]!], captures: drawnAs({ colorScale }) }).figures[0]!.caption;
    };
    expect(caption(0, 142)).toContain("Grey is below 10 MPa, magenta is above 20 MPa.");
    expect(caption(12, 142)).toContain("Magenta is above 20 MPa.");
    expect(caption(0, 18)).toContain("Grey is below 10 MPa.");
    expect(caption(12, 18)).not.toMatch(/grey|magenta|end colors/i);
  });

  test("names the case a result belongs to and scales an envelope by a factor, not a force", () => {
    const study = bracketDemoProject.studies[0]!;
    const cases = { ...study, loadCases: [{ id: "a", name: "Lift", enabled: true, loadIds: [study.loads[0]!.id] }, { id: "b", name: "Brake", enabled: true, loadIds: [] }] } as Study;
    const lift = report({ study: cases, variant: { id: "case:a", name: "Lift", kind: "case", caseId: "a" } });
    expect(lift.results[0]).toEqual({ label: "Load case", value: "Lift" });
    // The answer above them may be about another case.
    expect(lift.keyResultsOf).toBe("Figures of Lift");
    expect(lift.figures.map(({ caption }) => caption)).toEqual([expect.stringMatching(/^Von Mises stress \(MPa\) for Lift\. /), expect.stringMatching(/^Movement \(mm\) for Lift\./)]);
    expect(report().keyResultsOf).toBeUndefined();
    expect(lift.loads.headers.at(-1)).toBe("Load case");
    expect(lift.loads.rows[0]?.at(-1)).toBe("Lift");
    const envelope = report({ study: cases, variant: { id: "envelope", name: "Envelope", kind: "envelope" }, resultSummary: { ...placedSummary, loadSummary: undefined } });
    expect(envelope.keyResults[0]).toEqual({ label: "Highest stress, any case", value: "142 MPa" });
    expect(capacityOf(envelope)!.rows).toEqual([{ label: "Load multiplier to the goal", value: "0.9×" }]);
  });

  test("states no safety factor for loads that cancel", () => {
    expect(report({ resultSummary: { ...productionSummary, maxStress: 0, safetyFactor: 0 } }).keyResults).toContainEqual({ label: "Lowest safety factor (yield, von Mises)", value: "–" });
  });

  test("uses the same US conversion pipeline as the results panel", () => {
    const data = report({ unitSystem: "US" });

    expect(data.pageFormat).toBe("letter");
    expect(data.keyResults).toContainEqual({ label: "Highest stress", value: "20.6 ksi" });
    expect(data.keyResults).toContainEqual({ label: "Largest movement", value: "0.007244 in" });
    expect(data.keyResults).toContainEqual({ label: "Force at the supports", value: "112.4 lbf" });
    expect(data.materials.rows[0]?.[1]).toContain("ksi");
    expect(data.materials.rows[0]?.[3]).toContain("lb/in^3");
    expect(data.figures[0]!.legend.max).toContain("ksi");
    expect(data.figures[0]!.legend.min).toContain("ksi");
    expect(data.figures[1]!.legend.max).toContain("in");
  });

  test("writes a small value the same way in every place", () => {
    const small = 0.0000254;
    const study = { ...bracketDemoProject.studies[0]!, goal: { maxDisplacementMm: 0.1 } } as Study;
    const data = report({ project: { ...bracketDemoProject, unitSystem: "US" }, unitSystem: "US", study, resultSummary: { ...productionSummary, maxDisplacement: small }, resultFields: [fields[0]!, { ...fields[1]!, values: [0, small], max: small }] });
    const { value } = data.keyResults.find(({ label }) => label === "Largest movement")!;
    expect(data.figures[0]!.legend.max).toBe(value);
    expect(data.goals!.rows[0]![1]).toBe(value);
  });

  test("prefers solver-actual mesh counts and marks unresolved material values missing", () => {
    const study = {
      ...bracketDemoProject.studies[0]!,
      materialAssignments: [{ ...bracketDemoProject.studies[0]!.materialAssignments[0]!, materialId: "missing-material" }]
    } satisfies Study;
    const data = report({ study, solverMeshSummary: { nodes: 1200, elements: 640, warnings: [], source: "core_solver" } });

    expect(data.mesh).toContainEqual({ label: "Nodes", value: "1,200" });
    expect(data.mesh).toContainEqual({ label: "Elements", value: "640" });
    expect(data.materials.rows[0]).toEqual(expect.arrayContaining(["--"]));
  });

  test("resolves and labels project custom materials as user-supplied and unverified", () => {
    const custom = {
      id: "0ac4dbda-1d37-43c0-b3ac-9d1d2cc28e84",
      name: "Shop aluminum",
      category: "metal" as const,
      youngsModulus: 70e9,
      poissonRatio: 0.33,
      density: 2710,
      yieldStrength: 290e6,
      verification: "user_supplied_unverified" as const
    };
    const project = { ...bracketDemoProject, customMaterials: [custom] } satisfies Project;
    const study = {
      ...bracketDemoProject.studies[0]!,
      materialAssignments: [{ ...bracketDemoProject.studies[0]!.materialAssignments[0]!, materialId: custom.id }]
    } satisfies Study;
    const data = report({ project, study });

    expect(data.materials.rows[0]?.[0]).toContain("Shop aluminum (user-supplied, unverified)");
    expect(data.materials.rows[0]?.[1]).toContain("70,000 MPa");
  });

  test("keeps the demo report honest about procedural sample geometry and mesh warnings", () => {
    const project: Project = {
      ...bracketDemoProject,
      name: "Cantilever Demo",
      geometryFiles: bracketDemoProject.geometryFiles.map((geometry) => ({
        ...geometry,
        filename: "cantilever-beam.step",
        metadata: { ...geometry.metadata, source: "sample", sampleModel: "cantilever" }
      })),
      studies: bracketDemoProject.studies.map((study) => ({ ...study }))
    };
    const data = report({
      project,
      study: project.studies[0]!,
      displayModel: {
        ...bracketDisplayModel,
        coreCloudGeometry: {
          kind: "structured_block",
          sampleId: "cantilever",
          units: "mm",
          descriptor: { length: 180, width: 24, height: 24 }
        }
      }
    });

    expect(data.geometry).toContainEqual({ label: "Source", value: "Sample: Cantilever" });
    expect(data.geometryFiles).toMatchObject({ rows: [], emptyMessage: "Built-in sample, no CAD file." });
    expect(data.mesh).toContainEqual({ label: "Mesher warnings", value: "None recorded" });
  });

  test("drops the seeded sample placeholder warning, which no solve ever made true", () => {
    const study: Study = {
      ...bracketDemoProject.studies[0]!,
      meshSettings: {
        ...bracketDemoProject.studies[0]!.meshSettings,
        summary: { nodes: 42381, elements: 26944, warnings: ["Small feature simplified for the mock mesh.", "Aspect ratio above 5 on 3 elements."] }
      }
    };
    const data = report({ study });

    expect(data.mesh).toContainEqual({ label: "Mesher warnings", value: "Aspect ratio above 5 on 3 elements." });
  });

  test("reports one material row per body for a per-body study", () => {
    const baseStudy = bracketDemoProject.studies[0]!;
    const assignment = baseStudy.materialAssignments[0]!;
    const study: Study = {
      ...baseStudy,
      materialAssignments: [
        { ...assignment, id: "default", materialId: "mat-steel" },
        { ...assignment, id: "body-2", bodyId: "step-object-2", materialId: "mat-petg", parameters: { manufacturingProcessId: "fdm", printed: true, infillDensity: 40 } }
      ]
    };
    const data = report({ study, bodyIds: ["step-object-1", "step-object-2", "step-object-3"] });

    const targets = data.materials.rows.map((row) => row[0]).filter((label) => !label?.startsWith("As analyzed"));
    expect(targets).toEqual(["Steel / Body 1", "PETG / Body 2", "Steel / Body 3"]);
    expect(data.manufacturing.rows.map((row) => row[0])).toEqual(["Steel / Body 1", "PETG / Body 2", "Steel / Body 3"]);
    expect(data.manufacturing.rows[1]?.[1]).toBe("FDM printing");
    expect(data.geometry.find((row) => row.label === "Bodies")?.value).toBe("3");
  });

  test("reports the manufacturing process, print settings, and as-analyzed properties", () => {
    const baseStudy = bracketDemoProject.studies[0]!;
    const study: Study = {
      ...baseStudy,
      materialAssignments: [{
        ...baseStudy.materialAssignments[0]!,
        materialId: "mat-petg",
        parameters: { manufacturingProcessId: "fdm", printed: true, infillDensity: 40, wallCount: 3, layerOrientation: "x" }
      }]
    };
    const data = report({ study });

    expect(data.manufacturing.headers).toEqual(["Material / target", "Process", "Process settings"]);
    expect(data.manufacturing.rows[0]?.[0]).toContain("PETG");
    expect(data.manufacturing.rows[0]?.[1]).toBe("FDM printing");
    expect(data.manufacturing.rows[0]?.[2]).toBe("3 walls · 40% infill · X build direction");

    const datasheetRow = data.materials.rows[0]!;
    const analyzedRow = data.materials.rows[1]!;
    expect(datasheetRow[0]).toContain("PETG");
    expect(analyzedRow[0]).toBe("As analyzed (FDM, homogenized)");
    expect(analyzedRow[1]).not.toBe(datasheetRow[1]);
    expect(analyzedRow[1]).toContain("MPa");
    expect(analyzedRow[4]).not.toBe(datasheetRow[4]);
  });

  test("marks a defaulted process as assumed and keeps solid materials to one properties row", () => {
    const data = report();

    expect(data.manufacturing.rows[0]).toEqual([
      "Aluminum 6061 / Bracket body",
      "CNC machining (assumed)",
      "Solid stock · Isotropic"
    ]);
    expect(data.materials.rows).toHaveLength(1);
  });

  test("reports how far the applied load can go until it just meets the goal", () => {
    expect(capacityOf(report({ resultSummary: placedSummary }))).toEqual({
      title: "Load capacity",
      rows: [{ label: "Load multiplier to the goal", value: "0.9×, 450 N" }],
      note: "Every load times this just meets the goal. It is scaled from this result, so confirm it with a run."
    });
    const askingLess = { ...bracketDemoProject.studies[0]!, goal: { safetyFactor: 1.5, maxDisplacementMm: 0.184 } } as Study;
    expect(capacityOf(report({ study: askingLess, resultSummary: placedSummary }))!.rows[0]!.value).toBe("1×, 500 N");
    expect(capacityOf(report({ study: { ...askingLess, goal: {} } as Study, resultSummary: placedSummary }))).toBeUndefined();
    // Undecided, so nothing says that the goal is just met there.
    expect(capacityOf(report())).toBeUndefined();
  });

  test("states a multiplier where the reaction is not the applied load", () => {
    // 1000 N against 950 N: the supports carry 50 N of the 1950 N on the part.
    const balanced = { ...placedSummary, reactionForce: 50, loadSummary: { appliedLoadMagnitude: 1950 } };
    expect(capacityOf(report({ resultSummary: balanced }))!.rows[0]!.value).toBe("0.9×");
    // A result of an earlier version does not say what was applied.
    const { loadSummary: _applied, ...earlier } = balanced;
    expect(capacityOf(report({ resultSummary: earlier }))!.rows[0]!.value).toBe("0.9×");
    // The comparison holds in either unit system.
    const inPounds = resultSummaryForUnits(placedSummary, "US");
    expect(capacityOf(report({ unitSystem: "US", resultSummary: inPounds }))!.rows[0]!.value).toBe("0.9×, 101.2 lbf");
  });

  test("an imposed displacement has to grow with the loads", () => {
    const study = bracketDemoProject.studies[0]!;
    const moved = { ...study, constraints: [...study.constraints, { ...study.constraints[0]!, id: "pd", type: "prescribed_displacement", parameters: { value: 0.5, units: "mm", component: "x" } }] } as Study;
    expect(capacityOf(report({ study: moved, resultSummary: placedSummary }))!.note).toMatch(/^Every load and imposed displacement times this just meets the goal\./);
  });

  test("a temperature grows by its difference from the stress-free one, also in the factors of buckling", () => {
    const study = bracketDemoProject.studies[0]!;
    const heated = { ...study, loads: [...study.loads, { ...study.loads[0]!, id: "heat", type: "temperature", parameters: { value: 80, referenceTemperature: 20, units: "°C" } }] } as Study;
    const scaled = "every load (for a temperature, its difference from the stress-free temperature)";
    expect(capacityOf(report({ study: heated, resultSummary: placedSummary }))!.note).toContain(`${scaled.replace("every", "Every")} times this`);
    const buckling = report({ study: { ...heated, type: "linear_buckling", solverSettings: { modeCount: 2 } } as Study, resultSummary: bucklingSummary, resultFields: [], captures: {} });
    expect(buckling.analysisTables[0]!.table.footnote).toContain(`2× means ${scaled}`);
  });

  test("omits the load multiplier when the reaction force is invalid", () => {
    expect(capacityOf(report({ resultSummary: { ...placedSummary, reactionForce: 0 } }))).toBeUndefined();
  });

  test("does not print the solver-inert fidelity setting", () => {
    // No solve path reads fidelity, so printing it implied an accuracy control that does not exist.
    const base = bracketDemoProject.studies[0]!;
    const data = report({ study: { ...base, solverSettings: { backend: "auto", fidelity: "ultra" } } as Study });
    expect(data.solver.map((row) => row.label)).not.toContain("Fidelity");
  });

  test("adds dynamic solver and transient rows", () => {
    const dynamicStudy: Study = {
      ...bracketDemoProject.studies[0]!,
      type: "dynamic_structural",
      name: "Dynamic Structural",
      solverSettings: {
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.005,
        outputInterval: 0.01,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    };
    const dynamicSummary: ResultSummary = {
      ...productionSummary,
      transient: {
        analysisType: "dynamic_structural",
        integrationMethod: "newmark_average_acceleration",
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.005,
        outputInterval: 0.01,
        dampingRatio: 0.02,
        frameCount: 11,
        peakDisplacementTimeSeconds: 0.08,
        peakDisplacement: 0.184
      }
    };
    const dynamicFields: ResultField[] = [
      { id: "stress-0", runId: "run", type: "stress", location: "node", values: [0], min: 0, max: 142, units: "MPa", frameIndex: 0, timeSeconds: 0 },
      { id: "stress-4", runId: "run", type: "stress", location: "node", values: [142], min: 0, max: 142, units: "MPa", frameIndex: 4, timeSeconds: 0.04 },
      { id: "displacement-0", runId: "run", type: "displacement", location: "node", values: [0], min: 0, max: 0.184, units: "mm", frameIndex: 0, timeSeconds: 0 },
      { id: "displacement-8", runId: "run", type: "displacement", location: "node", values: [0.184], min: 0, max: 0.184, units: "mm", frameIndex: 8, timeSeconds: 0.08 }
    ];
    const data = report({
      study: dynamicStudy,
      resultSummary: dynamicSummary,
      resultFields: dynamicFields,
      captures: {
        stress: {
          png: "data:image/png;base64,stress-peak",
          fieldId: "stress-4",
          selection: "peak",
          frameIndex: 4,
          timeSeconds: 0.04
        },
        displacement: {
          png: "data:image/png;base64,displacement-peak",
          fieldId: "displacement-8",
          selection: "peak",
          frameIndex: 8,
          timeSeconds: 0.08
        }
      }
    });

    expect(data.title).toBe("Load over time report");
    expect(data.solver).toContainEqual({ label: "Time step", value: "0.005 s" });
    expect(data.keyResults[0]).toEqual({ label: "Highest stress over time", value: "142 MPa" });
    expect(data.keyResults.map(({ value }) => value)).toContain("0.08 s");
    expect(data.keyResults.at(-1)?.label).toBe("Force at the supports at the end");
    const largest = report({ study: dynamicStudy, resultSummary: { ...dynamicSummary, transient: { ...dynamicSummary.transient!, peakReactionForce: 720 } }, resultFields: dynamicFields });
    expect(largest.keyResults.at(-1)).toEqual({ label: "Largest force at the supports over time", value: "720 N" });
    expect(data.results).toContainEqual({ label: "Saved moments", value: "11" });
    expect(data.results).toContainEqual({ label: "Time of the largest movement", value: "0.08 s" });
    const us = report({ study: dynamicStudy, resultSummary: dynamicSummary, resultFields: dynamicFields, unitSystem: "US" });
    expect(data.keyResults).toContainEqual({ label: "Largest movement over time", value: "0.184 mm" });
    expect(us.keyResults).toContainEqual({ label: "Largest movement over time", value: "0.007244 in" });
    expect(data.figures[0]!.legend.max).toBe("142 MPa");
    expect(data.figures[0]!.caption).toContain("The moment of the highest von Mises stress (moment 2 of 3, 0.04 s)");
    expect(data.figures[1]!.caption).toContain("The moment of the highest movement (moment 3 of 3, 0.08 s)");
  });

  test("tabulates the shapes with the share of the free mass that each moves, and all together", () => {
    const baseStudy = bracketDemoProject.studies[0]!;
    const study: Study = { ...baseStudy, type: "modal_analysis", loads: [], solverSettings: { ...baseStudy.solverSettings, modeCount: 2 } };
    const modalSummary: ResultSummary = {
      analysisType: "modal_analysis",
      requestedModeCount: 2,
      convergedModeCount: 2,
      modes: [
        { modeIndex: 1, frequencyHz: 59.66, eigenvalue: 140_520, scaledResidual: 3e-7, fieldId: "mode-1" },
        { modeIndex: 2, frequencyHz: 96.76, eigenvalue: 369_610, scaledResidual: 4e-7, fieldId: "mode-2" }
      ],
      provenance: productionSummary.provenance
    };
    const massParticipation = {
      massUnits: "t" as const,
      massMatrix: "lumped" as const,
      totalMass: 0.0108,
      unconstrainedMass: [0.01058, 0.01058, 0.01058] as [number, number, number],
      computedOnProjectedModel: false,
      modes: [
        { modeIndex: 1, participationFactor: [0, 0, 0.0812], effectiveMass: [0, 0, 0.006588], effectiveMassRatio: [0, 0, 0.61], cumulativeEffectiveMassRatio: [0, 0, 0.61] },
        { modeIndex: 2, participationFactor: [0, 0.0811, 0], effectiveMass: [0, 0.006577, 0], effectiveMassRatio: [0, 0.609, 0], cumulativeEffectiveMassRatio: [0, 0.609, 0.61] }
      ] as Array<{ modeIndex: number; participationFactor: [number, number, number]; effectiveMass: [number, number, number]; effectiveMassRatio: [number, number, number]; cumulativeEffectiveMassRatio: [number, number, number] }>
    };
    const modeFields: ResultField[] = [];

    const [plain] = report({ study, resultSummary: modalSummary, resultFields: modeFields }).analysisTables;
    expect(plain!.table).toMatchObject({ headers: ["Shape", "Frequency (Hz)"], rows: [["Shape 1", "59.66"], ["Shape 2", "96.76"]] });

    const modal = report({ study, resultSummary: { ...modalSummary, massParticipation }, resultFields: modeFields });
    expect(modal.figures).toHaveLength(1);
    expect(modal.results).toContainEqual({ label: "Mass of the part", value: "10.8 kg" });
    const { table } = modal.analysisTables[0]!;
    expect(table.headers).toEqual(["Shape", "Frequency (Hz)", "How it moves", "Mass along X", "Mass along Y", "Mass along Z"]);
    expect(table.rows[0]).toEqual(["Shape 1", "59.66", "Sways along Z", "0%", "0%", "62%"]);
    expect(table.rows.at(-1)).toEqual(["Together", "", "", "0%", "62%", "62%"]);
    expect(table.footnote).toContain("10.58 kg of the 10.8 kg of the part");
    expect(table.footnote).not.toContain("projected");
    const inPounds = report({ unitSystem: "US", study, resultSummary: { ...modalSummary, massParticipation }, resultFields: modeFields }).analysisTables[0]!.table;
    expect(inPounds.footnote).toContain("of the 23.81 lb of the part");
    const banded = report({ study: { ...study, goal: { clearBandHz: [80, 90] } } as Study, resultSummary: modalSummary, resultFields: modeFields }).analysisTables[0]!.table;
    expect(banded.headers).toContain("Distance to the range to keep free (Hz)");

    const projected = report({ study, resultSummary: { ...modalSummary, massParticipation: { ...massParticipation, computedOnProjectedModel: true } }, resultFields: modeFields });
    expect(projected.analysisTables[0]!.table.footnote).toContain("simplified mesh with linear elements (Tet4)");
  });

  test("omits the convergence section when no ladder has run", () => {
    expect(report().meshConvergence).toBeNull();
  });

  test("states what the latest ladder showed, with its extrapolated value", () => {
    const study = bracketDemoProject.studies[0]!;
    const rungs = (["coarse", "medium", "fine"] as const).map((requestedPreset, index): MeshConvergenceRecord["rungs"][number] => ({
      requestedPreset,
      status: "complete",
      elementType: "Tet10",
      actualNodeCount: [1000, 7000, 50_000][index],
      actualElementCount: [1000, 8000, 64_000][index],
      totalDofs: [3000, 21_000, 150_000][index],
      freeDofs: 2900,
      actualMeshSizeMm: 5,
      maxDisplacement: [0.4, 0.475, 0.49375][index],
      displacementUnits: "mm",
      rawElementPeakVonMises: [100, 140, 190][index],
      peakStressSite: "support_edge",
      stressUnits: "MPa"
    }));
    const record: MeshConvergenceRecord = {
      id: "convergence-1", studyId: study.id, caseId: "case-default",
      createdAt: "2026-09-01T00:00:00.000Z", completedAt: "2026-09-01T00:01:00.000Z",
      rungs, classification: "unconverged", lastStepChanges: { displacement: 0.04, stress: 0.26 }
    };
    const withRecord = (stored: MeshConvergenceRecord) => ({ ...bracketDemoProject, convergenceRecords: [stored] });
    const table = report({ project: withRecord(record) }).meshConvergence!;
    expect(table.headers).toEqual(["Mesh", "Elements", "Nodes", "Largest movement", "Highest von Mises stress", "Status"]);
    expect(table.rows[2]).toEqual(["Fine", "64,000", "50,000", "0.4938 mm", "190 MPa", "Solved"]);
    // Second-order: 0.4, 0.475, 0.49375 halve the element size each time and head to 0.5.
    expect(table.footnote).toContain("0.5 mm");
    expect(table.footnote).toContain("Richardson extrapolation");
    // The fixture carries no setup fingerprint, so it cannot be claimed for this setup.
    expect(table.footnote).toContain("does not cover this result");

    if (study.type !== "static_stress") throw new Error("Expected a static study.");
    const setupFingerprint = convergenceSetupFingerprint({ project: bracketDemoProject, study, caseId: "case-default", displayModel: bracketDisplayModel });
    const note = "This mesh check came with a project file. Run it again to confirm it.";
    const covering = report({ project: withRecord({ ...record, setupFingerprint }) }).meshConvergence!;
    expect(covering.footnote).not.toMatch(/does not cover this result|project file/);
    // What the table shows is said by the answer, so the report can not say something else.
    const answered = report({ project: withRecord({ ...record, setupFingerprint }) }).resultQuality.rows.find(([label]) => label === "Mesh check")!;
    expect(covering.footnote).toContain(answered[3]);
    const fromFile = report({ project: withRecord({ ...record, setupFingerprint, importedFromFile: true }) });
    expect(fromFile.meshConvergence!.footnote).toContain(note);
    expect(fromFile.resultQuality.rows.find(([label]) => label === "Mesh check")![3]).toContain(note);

    // With a place left out, the table also has the stress that is judged, and a finer run after the check.
    const inRegions = rungs.map((rung, index) => ({ ...rung, regions: { corner: { stress: [100, 140, 190][index]!, safetyFactor: 1.4, pointMm: [0, 0, 0] as [number, number, number], bandMm: 5 }, rest: { stress: [60, 64, 66][index]!, safetyFactor: 4, pointMm: [0, 0, 0] as [number, number, number] } } }));
    const finer = { ...productionSummary, maxStress: 250, safetyFactor: 1.1, solveRecord: { ...bracketRecord, mesh: { ...bracketRecord.mesh, elementType: "Tet10", nodes: 900_000, elements: 500_000, totalDofs: 2_700_000, freeDofs: 2_600_000 }, stress: { elementPeak: 250, regions: { corner: { stress: 250, safetyFactor: 1.1, pointMm: [0, 0, 0], bandMm: 5 }, rest: { stress: 66.5, safetyFactor: 4, pointMm: [0, 0, 0] } } } } } as StructuralResultSummary;
    const withRun = report({ project: withRecord({ ...record, setupFingerprint, rungs: inRegions }), resultSummary: finer }).meshConvergence!;
    expect(withRun.headers).toEqual(["Mesh", "Elements", "Nodes", "Largest movement", "Highest von Mises stress", "Stress away from the sharp corner", "Status"]);
    expect(withRun.rows.map((row) => [row[0], row[4], row[5]])).toEqual([["Coarse", "100 MPa", "60 MPa"], ["Medium", "140 MPa", "64 MPa"], ["Fine", "190 MPa", "66 MPa"], ["This run", "250 MPa", "66.5 MPa"]]);

    // Judged from another distance, the meshes are read from that one as well.
    const beyond8 = <Regions extends { corner: { stress: number; pointMm: [number, number, number] } }>(regions: Regions, at0: number, at8: number) => ({ ...regions, corner: { ...regions.corner, curve: { usualMm: 5, meshMm: 5, steps: [{ fromMm: 0, stress: at0, pointMm: regions.corner.pointMm }, { fromMm: 8, stress: at8, pointMm: regions.corner.pointMm }] } } });
    const moved = report({
      study: { ...study, judgedFromMm: { corner: 8 } },
      project: withRecord({ ...record, setupFingerprint, rungs: inRegions.map((rung, index) => ({ ...rung, regions: beyond8(rung.regions, rung.regions.corner.stress, [50, 51, 52][index]!) })) }),
      resultSummary: { ...finer, solveRecord: { ...finer.solveRecord!, stress: { elementPeak: 250, regions: beyond8(finer.solveRecord!.stress!.regions as (typeof inRegions)[number]["regions"], 250, 52.5) } } }
    });
    expect(moved.meshConvergence!.headers[5]).toBe("Stress from 8 mm beyond the sharp corner");
    expect(moved.meshConvergence!.rows.map((row) => row[5])).toEqual(["50 MPa", "51 MPa", "52 MPa", "52.5 MPa"]);
    expect(JSON.stringify(moved)).not.toContain("way from the sharp");

    const capped = report({ project: withRecord({ ...record, setupFingerprint, rungs: [rungs[0]!, { requestedPreset: "medium", status: "skipped", skipReason: "150k DOF ceiling" }, rungs[2]!] }) }).meshConvergence!;
    expect(capped.rows[1]).toEqual(["Medium", "--", "--", "--", "--", "Skipped: 150k DOF ceiling"]);
    expect(capped.footnote).toContain("The medium mesh is too large to solve in the browser. Simplify the part and check again.");
    expect(report({ project: withRecord({ ...record, studyId: "another-study" }) }).meshConvergence).toBeNull();

    // A combination or an envelope never borrows the numbers of one of its cases.
    for (const kind of ["combination", "envelope"] as const) {
      const shown = report({ project: withRecord(record), variant: { id: "all", name: "All loads", kind } });
      expect(shown.meshConvergence).toBeNull();
    }
  });

  test("renders multi-face supports/loads as joined targets (Decision 2)", () => {
    const project = { ...bracketDemoProject, studies: bracketDemoProject.studies.map((study) => ({ ...study })) };
    const study = project.studies[0]!;
    study.namedSelections = [
      ...study.namedSelections,
      { id: "extra-face", name: "Extra face", entityType: "face", geometryRefs: [], fingerprint: "extra" }
    ];
    study.constraints = study.constraints.map((constraint) => ({ ...constraint, selectionRefs: ["extra-face"] }));
    const data = report({ project, study });

    expect(data.supports.rows[0]?.[2]).toContain("+");
  });

  test("lists the components each fixed and symmetry support holds (plan 036 R1.4)", () => {
    const project = { ...bracketDemoProject, studies: bracketDemoProject.studies.map((study) => ({ ...study })) };
    const study = project.studies[0]!;
    const [first] = study.constraints;
    study.constraints = [
      { ...first!, parameters: { ...first!.parameters, components: ["y"] } },
      { ...first!, id: "sym", type: "symmetry", parameters: {} }
    ];
    const data = report({ project, study });

    // The sample is stored with Y up and solved with Z up, as the triad in the figures shows.
    expect(data.supports.rows[0]?.[1]).toBe("Fixed support (Z; X, Y free)");
    expect(data.supports.rows[1]?.[1]).toBe("Symmetry (holds Z, at right angles to the face)");
    const classic = report().supports.rows[0]?.[1];
    expect(classic).toBe("Fixed support (X, Y, Z)");
  });

  test("lists elastic support stiffnesses in the report's units (plan 036 R1.5)", () => {
    const project = { ...bracketDemoProject, studies: bracketDemoProject.studies.map((study) => ({ ...study })) };
    const study = project.studies[0]!;
    study.constraints = [{ ...study.constraints[0]!, type: "elastic_support", parameters: { normalStiffness: 5e7, tangentialStiffness: 1e7, units: "N/m^3" } }];
    expect(report({ project, study }).supports.rows[0]?.[1]).toBe("Elastic support (normal 0.05 N/mm³, tangential 0.01 N/mm³)");
  });
});

describe("a run with several load cases", () => {
  const base = bracketDemoProject.studies[0]! as Extract<Study, { type: "static_stress" }>;
  const load = base.loads[0]!;
  const study = {
    ...base,
    loads: [load, { ...load, id: "side" }],
    loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: [load.id] }, { id: "wind", name: "Wind", enabled: true, loadIds: ["side"] }],
    loadCombinations: [{ id: "both", name: "Down and wind", factors: [{ caseId: "down", factor: 1.35 }, { caseId: "wind", factor: 1.5 }] }]
  } as Study;
  const down = { id: "case:down", name: "Down", kind: "case" as const, caseId: "down" };
  const wind = { id: "case:wind", name: "Wind", kind: "case" as const, caseId: "wind" };
  const both = { id: "combination:both", name: "Down and wind", kind: "combination" as const, combinationId: "both" };
  const summaryAt = (stress: number): StructuralResultSummary => ({
    ...placedSummary, maxStress: stress, maxDisplacement: stress / 1000, safetyFactor: 276 / stress,
    solveRecord: { ...placedSummary.solveRecord!, stress: { elementPeak: stress, regions: { rest: { stress, safetyFactor: 276 / stress, pointMm: [0, 0, 0] } } } }
  });
  const solved = [{ ...down, summary: summaryAt(60) }, { ...wind, summary: summaryAt(92) }, { ...both, summary: summaryAt(219) }];
  const answer = answerFor({ project: bracketDemoProject, study, displayModel: bracketDisplayModel, result: { summary: solved[0]!.summary, variants: solved.map((variant) => ({ ...variant, fields: [] })), outdatedBy: null } });
  const ofBoth = { study, answer, variant: both, resultSummary: solved[2]!.summary };

  test("is compared in one table, with what is in each case and the deciding one marked", () => {
    const { cases, goals, results } = report({ ...ofBoth, cases: solved });
    expect(cases!.headers).toEqual(["Load case", "What acts", "Safety factor", "Highest stress", "Largest movement", "Goal"]);
    expect(cases!.rows).toEqual([
      ["Down", "L1", "4.6", "60 MPa", "0.06 mm", "Met"],
      ["Wind", "L2", "3", "92 MPa", "0.092 mm", "Met"],
      ["Down and wind\nDecides the answer", "1.35 × L1, 1.5 × L2", "1.26", "219 MPa", "0.219 mm", "Missed"]
    ]);
    expect(cases!.mainRow).toBe(2);
    expect(goals!.rows[0]!.slice(0, 3)).toEqual(["Safety factor, at least 2", "1.26", "Down and wind"]);
    // The table has these, so the results do not say them again.
    expect(results.map(({ value }) => value)).not.toContain("219 MPa");
  });

  test("with factors names the loads in each, and beside each load where it acts", () => {
    const table = { ...study, ...storedColumns(study.loads, [{ id: "down", name: "Down", enabled: true, factors: new Map([[load.id, 1]]) }, { id: "both", name: "Down and wind", enabled: true, factors: new Map([[load.id, 1.35], ["side", 1.5]]) }]) } as Study;
    const { cases, loads } = report({ ...ofBoth, study: table, cases: [solved[0]!, solved[2]!] });
    expect(cases!.rows.map((row) => row[1])).toEqual(["L1", "1.35 × L1, 1.5 × L2"]);
    expect(loads.rows.map((row) => row.at(-1))).toEqual(["Down, Down and wind (× 1.35)", "Down and wind (× 1.5)"]);
    const alone = { ...study, ...storedColumns(study.loads, [{ id: "down", name: "Down", enabled: true, factors: new Map([[load.id, 1.35]]) }]) } as Study;
    expect(report({ study: alone }).loads.rows.map((row) => row.at(-1))).toEqual(["Down (× 1.35)", "None"]);
  });

  test("claims nothing for a case the project no longer has the results of", () => {
    const { cases } = report({ ...ofBoth, cases: [down, wind, both].map((reference) => (reference === wind ? reference : solved.find(({ id }) => id === reference.id)!)) });
    expect(cases!.rows[1]).toEqual(["Wind", "L2", "--", "--", "--", "--"]);
    expect(cases!.footnote).toBe("The project no longer has the results of Wind, so nothing is said of it.");
  });

  test("shows the deciding case in its figures and says which one was open", () => {
    const [stress] = report({ ...ofBoth, cases: solved, openCase: down }).figures;
    expect(stress!.caption).toMatch(/^Von Mises stress \(MPa\) for Down and wind, the load case that decides\. The app showed Down when this report was made\./);
    expect(report({ ...ofBoth, cases: solved, openCase: both }).figures[0]!.caption).not.toContain("The app showed");
  });

  test("has the stress that is judged beside the factor made from it, and says which case keeps the answer open", () => {
    const withCorner = solved.map((variant, index) => {
      const [corner, rest] = [variant.summary.maxStress, [40, 69, 50][index]!];
      const regions = { corner: { stress: corner, safetyFactor: 276 / corner, pointMm: [0, 0, 0], bandMm: 5 }, rest: { stress: rest, safetyFactor: 276 / rest, pointMm: [9, 0, 0] } };
      return { ...variant, summary: { ...variant.summary, solveRecord: { ...variant.summary.solveRecord!, stress: { elementPeak: corner, regions } } } as StructuralResultSummary };
    });
    const open = answerFor({ project: bracketDemoProject, study, displayModel: bracketDisplayModel, result: { summary: withCorner[0]!.summary, variants: withCorner.map((variant) => ({ ...variant, fields: [] })), outdatedBy: null } })!;
    expect(open).toMatchObject({ kind: "undecided", decides: { place: { caseName: "Down and wind", region: "corner" } } });
    const { cases, figures, results, trustOf } = report({ ...ofBoth, answer: open, resultSummary: withCorner[2]!.summary, cases: withCorner });
    expect(cases!.headers.slice(2, 4)).toEqual(["Safety factor away from the sharp corner", "Stress away from the sharp corner"]);
    expect(cases!.rows.map((row) => [row[0], ...row.slice(2, 4)])).toEqual([["Down", "6.9", "40 MPa"], ["Wind", "4", "69 MPa"], ["Down and wind\nKeeps the answer open", "5.52", "50 MPa"]]);
    expect(figures[0]!.caption).toContain("the load case that keeps the answer open");
    // The highest stress of all stands in no column of the table.
    expect(results).toContainEqual({ label: "Highest stress, whole part", value: "219 MPa" });
    expect(trustOf).toBe("The values are those of Down and wind.");
  });

  test("names the case with the lowest safety factor where nothing is held against a goal", () => {
    const { cases } = report({ ...ofBoth, study: { ...study, type: "dynamic_structural", solverSettings: { startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.01, dampingRatio: 0.02, integrationMethod: "newmark_average_acceleration" } } as Study, answer: null, variant: down, resultSummary: solved[0]!.summary, cases: solved });
    expect(cases!.rows.map(([name]) => name)).toEqual(["Down\nShown in the figures", "Wind", "Down and wind\nLowest safety factor"]);
  });

  test("a combination has the checks with finer meshes of all its cases in one table", () => {
    const rungs = (["coarse", "medium", "fine"] as const).map((requestedPreset, index): MeshConvergenceRecord["rungs"][number] => ({
      requestedPreset, status: "complete", elementType: "Tet10", actualNodeCount: 1000, actualElementCount: [1000, 8000, 64_000][index], totalDofs: [3000, 21_000, 150_000][index], freeDofs: 2900,
      maxDisplacement: 0.4, displacementUnits: "mm", rawElementPeakVonMises: 100, stressUnits: "MPa"
    }));
    const record = (caseId: string): MeshConvergenceRecord => ({ id: caseId, studyId: study.id, caseId, createdAt: "2026-09-01T00:00:00.000Z", completedAt: "2026-09-01T00:01:00.000Z", rungs, classification: "apparent_convergence" });
    const checksOf = (...caseIds: string[]) => report({ ...ofBoth, project: { ...bracketDemoProject, convergenceRecords: caseIds.map(record) }, cases: solved }).meshConvergence!;
    const both = checksOf("down", "wind");
    expect(both.headers.slice(0, 2)).toEqual(["Load case", "Mesh"]);
    expect(both.rows.map((row) => row.slice(0, 2))).toEqual([["Down", "Coarse"], ["", "Medium"], ["", "Fine"], ["Wind", "Coarse"], ["", "Medium"], ["", "Fine"]]);
    expect(both.groups).toEqual([3, 3]);
    // A load case with factors has a check of its own.
    expect(checksOf("both").rows[0]!.slice(0, 2)).toEqual(["Down and wind", "Coarse"]);
    // The rows of one check still say whose they are.
    expect(checksOf("wind").rows[0]!.slice(0, 2)).toEqual(["Wind", "Coarse"]);
  });
});

test("the figure of a shape says when another one was open", () => {
  const study: Study = { ...bracketDemoProject.studies[0]!, type: "linear_buckling", solverSettings: { modeCount: 2 } };
  const shape = { id: "mode-1", runId: "run", type: "mode_shape", location: "node", values: [1], min: 0, max: 1, units: "normalized", modeIndex: 1 } as ResultField;
  const captures: ResultViewCaptures = { displacement: { png: "data:image/png;base64,mode", fieldId: "mode-1", selection: "static" } };
  const caption = (openMode: number) => report({ study, resultSummary: bucklingSummary, resultFields: [shape], captures, openMode }).figures[0]!.caption;
  expect(caption(1)).not.toContain("The app showed");
  expect(caption(2)).toMatch(/^Buckling shape 1, buckles at 4\.2×\. .*The app showed shape 2 when this report was made\./);
});

describe("suggestedReportFilename", () => {
  test("sanitizes the project name like the project-save filename", () => {
    expect(suggestedReportFilename("  Wing / Rev B!  ", new Date("2026-07-10T23:59:00Z")))
      .toBe("OpenFEA-Report_wing-rev-b_2026-07-10.pdf");
  });
});

describe("Tet4 bending-locking note in Diagnostics & limitations (plan 036 Release A)", () => {
  const slenderModel = { ...bracketDisplayModel, dimensions: { x: 1000, y: 20, z: 20, units: "mm" } };
  const compactModel = { ...bracketDisplayModel, dimensions: { x: 200, y: 100, z: 100, units: "mm" } };
  const withOrder = (study: Study, elementOrder: 1 | 2): Study => ({
    ...study,
    meshSettings: { preset: "medium", status: "complete", summary: { nodes: 1000, elements: 500, warnings: [], source: "wasm_gmsh", density: { elementOrder } } }
  });
  const staticStudy = bracketDemoProject.studies[0]!;

  test("lists the note for a slender static Tet4 solve", () => {
    expect(report({ study: withOrder(staticStudy, 1), displayModel: slenderModel }).diagnostics).toContain(TET4_BENDING_LOCKING_NOTE);
  });

  test("omits it for Tet10, for a compact part and for unknown extents", () => {
    expect(report({ study: withOrder(staticStudy, 2), displayModel: slenderModel }).diagnostics).not.toContain(TET4_BENDING_LOCKING_NOTE);
    expect(report({ study: withOrder(staticStudy, 1), displayModel: compactModel }).diagnostics).not.toContain(TET4_BENDING_LOCKING_NOTE);
    // The bracket sample (120 x 88 x 34 mm) is compact; without extents there is no slenderness signal.
    expect(report({ study: withOrder(staticStudy, 1), displayModel: bracketDisplayModel }).diagnostics).not.toContain(TET4_BENDING_LOCKING_NOTE);
    expect(report({ study: withOrder(staticStudy, 1), displayModel: { ...bracketDisplayModel, dimensions: undefined } }).diagnostics).not.toContain(TET4_BENDING_LOCKING_NOTE);
  });

  test("lists it for a modal solve run on the Tet4 projection of a quadratic mesh", () => {
    const study: Study = { ...withOrder(staticStudy, 2), type: "modal_analysis", loads: [], solverSettings: { ...staticStudy.solverSettings, modeCount: 1 } };
    const modalSummary: ResultSummary = {
      analysisType: "modal_analysis",
      requestedModeCount: 1,
      convergedModeCount: 1,
      modes: [{ modeIndex: 1, frequencyHz: 16.3, eigenvalue: 10_489, scaledResidual: 3e-7, fieldId: "mode-1" }],
      provenance: productionSummary.provenance
    };
    expect(report({ study, displayModel: slenderModel, resultSummary: modalSummary, resultFields: [] }).diagnostics).not.toContain(TET4_BENDING_LOCKING_NOTE);
    const projected: ResultSummary = {
      ...modalSummary,
      diagnostics: [{
        id: "modal-projection", severity: "warning", source: "solver", message: "Projected.", suggestedActions: [],
        meshProjection: { sourceElementOrder: "Tet10", solveElementOrder: "Tet4", sourceDofs: 240_000, solveDofs: 30_000, reason: "local-modal-performance" }
      } as NonNullable<ResultSummary["diagnostics"]>[number]]
    };
    expect(report({ study, displayModel: slenderModel, resultSummary: projected, resultFields: [] }).diagnostics).toContain(TET4_BENDING_LOCKING_NOTE);
    // Stored modal results carry the projection as massParticipation.computedOnProjectedModel.
    const storedProjected: ResultSummary = {
      ...modalSummary,
      massParticipation: {
        massUnits: "t", massMatrix: "lumped", totalMass: 0.003, unconstrainedMass: [0.003, 0.003, 0.003], computedOnProjectedModel: true,
        modes: [{ modeIndex: 1, participationFactor: [0, 0, 0.04], effectiveMass: [0, 0, 0.0018], effectiveMassRatio: [0, 0, 0.6], cumulativeEffectiveMassRatio: [0, 0, 0.6] }]
      }
    };
    expect(report({ study, displayModel: slenderModel, resultSummary: storedProjected, resultFields: [] }).diagnostics).toContain(TET4_BENDING_LOCKING_NOTE);
  });
});

describe("solver diagnostic payloads in Diagnostics & limitations", () => {
  const meshProjection = { sourceElementOrder: "Tet10", solveElementOrder: "Tet4", sourceDofs: 240_000, solveDofs: 30_000, reason: "local-modal-performance" };
  const projectionLine = "Mesh projection for solve: Tet10 → Tet4 (local-modal-performance). Results are computed on the projected mesh.";
  const projectionDiagnostic = {
    id: "modal-solve-diagnostics", severity: "warning", source: "solver", message: "Modal solve ran on the Tet4 projection.", suggestedActions: [],
    meshProjection,
    partialConvergenceWarning: "2 of 3 requested modes converged."
  } as NonNullable<ResultSummary["diagnostics"]>[number];

  // Regression: the modal report built its own diagnostics list from the free-text
  // messages only, so the projection line (a modal-only path) never printed.
  test("prints the mesh projection line in the modal report", () => {
    const study: Study = { ...bracketDemoProject.studies[0]!, type: "modal_analysis", loads: [], solverSettings: { ...bracketDemoProject.studies[0]!.solverSettings, modeCount: 1 } };
    const modalSummary: ResultSummary = {
      analysisType: "modal_analysis",
      requestedModeCount: 1,
      convergedModeCount: 1,
      modes: [{ modeIndex: 1, frequencyHz: 16.3, eigenvalue: 10_489, scaledResidual: 3e-7, fieldId: "mode-1" }],
      provenance: productionSummary.provenance,
      diagnostics: [projectionDiagnostic, {
        id: "modal-precision-limit", severity: "warning", source: "solver",
        message: "Mode 1 was accepted at the double-precision residual floor.", suggestedActions: []
      }]
    };
    for (const unitSystem of ["SI", "US"] as const) {
      const { diagnostics } = report({ study, resultSummary: modalSummary, resultFields: [], unitSystem });
      expect(diagnostics).toContain("Mode 1 was accepted at the double-precision residual floor.");
      expect(diagnostics).toContain("Modal solve ran on the Tet4 projection.");
      expect(diagnostics).toContain(projectionLine);
      expect(diagnostics).toContain("2 of 3 requested modes converged.");
    }
  });

  test("prints the mesh projection line in a structural report after unit conversion", () => {
    const summary: ResultSummary = { ...productionSummary, diagnostics: [projectionDiagnostic] };
    for (const unitSystem of ["SI", "US"] as const) {
      expect(report({ resultSummary: summary, unitSystem }).diagnostics).toContain(projectionLine);
    }
  });
});

describe("safety factor basis in the report (plan 036 R3.4)", () => {
  test("the default report states the yield basis without changing the number or verdict", () => {
    const data = report();
    expect(data.keyResults).toContainEqual({ label: "Lowest safety factor (yield, von Mises)", value: "1.8" });
    expect(data.results).toContainEqual({ label: "Lowest safety factor (yield, von Mises)", value: "1.8" });
    expect(data.results).toContainEqual({ label: "Safety factor basis", value: "Yield strength over von Mises stress" });
    expect(data.statement).toMatchObject({ word: "Undecided", sentence: "Safety factor 1.8, asked 2." });
      });

  test("an allowable basis re-bases the summary and says so in every safety-factor line", () => {
    const study = { ...bracketDemoProject.studies[0]!, safetyFactorBasis: { strength: "allowable" as const, allowableStress: 138e6 } } as Study;
    const basis = resolveSafetyFactorBasis({ study, displayModel: bracketDisplayModel, unitSystem: "SI" });
    // Aluminum 6061 yields at 276 MPa, so 138 MPa halves every safety factor.
    expect(basis.factor).toBe(0.5);
    const data = report({ study, resultSummary: rebaseSafetyFactorSummary(productionSummary, basis.factor), safetyFactorBasis: basis });
    expect(data.keyResults).toContainEqual({ label: "Lowest safety factor (allowable 138 MPa, von Mises)", value: "0.9" });
    expect(data.results).toContainEqual({ label: "Safety factor basis", value: "Allowable stress (138 MPa) over von Mises stress" });
    // The answer reads the stored summary, which is on the solver's yield basis.
    const answer = answerFor({ project: bracketDemoProject, study, displayModel: bracketDisplayModel, result: { summary: productionSummary, variants: [], outdatedBy: null } });
    expect(report({ study, answer }).statement).toMatchObject({ word: "Undecided", sentence: "Safety factor 0.9, asked 2." });
    const response = report({ study: { ...study, type: "harmonic_response", solverSettings: { minimumFrequency: 0, maximumFrequency: 600, dampingRatio: 0.02, frequencyCount: 120 } } as Study, resultSummary: rebaseSafetyFactorSummary(productionSummary, basis.factor), safetyFactorBasis: basis });
    expect(capacityOf(response)!.note).toContain("just reaches the allowable stress");
  });

  test("a US report quotes the allowable in ksi", () => {
    const study = { ...bracketDemoProject.studies[0]!, safetyFactorBasis: { strength: "allowable" as const, allowableStress: fromDisplayUnit(20, "strength", "US") } } as Study;
    const basis = resolveSafetyFactorBasis({ study, displayModel: bracketDisplayModel, unitSystem: "US" });
    const data = report({ study, unitSystem: "US", resultSummary: rebaseSafetyFactorSummary(productionSummary, basis.factor), safetyFactorBasis: basis });
    expect(data.results).toContainEqual({ label: "Safety factor basis", value: "Allowable stress (20 ksi) over von Mises stress" });
  });
});

describe("report sections of the newer analyses", () => {
  const base = bracketDemoProject.studies[0]!;
  const rows = (data: ReturnType<typeof report>) => [...data.keyResults, ...data.results].map(({ label, value }) => `${label}: ${value}`);

  test("buckling reports load factors, the solution they multiply and what the method leaves out", () => {
    const study: Study = { ...base, type: "linear_buckling", solverSettings: { modeCount: 2 } };
    const data = report({ study, resultSummary: bucklingSummary, resultFields: [], captures: {} });
    expect(data.title).toBe("Buckling report");
    expect(data.statement.reasons[0]).toContain("yields at 3.5 times the load");
    expect(data.statement).toMatchObject({ word: "Undecided", sentence: "Buckles at 4.2 times the load, asked 3." });
    // Every figure is a key result of the file for the browser; a page has those of the table only there.
    expect(data.keyResults.map(({ label, value }) => `${label}: ${value}`)).toEqual(["Buckles at: 4.2×", "Material yields at: 3.5×", "Highest stress under the applied load: 60 MPa", "Largest movement under the applied load: 0.2 mm"]);
    expect(data.results.map(({ label }) => label)).toEqual(["Highest stress under the applied load", "Largest movement under the applied load"]);
    const { table, stateColumn } = data.analysisTables[0]!;
    expect(table.rows.map(([name, factor]) => [name, factor])).toEqual([["Material yields", "3.5×"], ["Shape 1", "4.2×"], ["Shape 2", "9.6×"]]);
    expect(table.headers[stateColumn!]).toBe("Asked 3");
    // The goal asks when the part buckles, also where the material yields first.
    expect(table.rows.map((row) => row[stateColumn!])).toEqual(["–", "Open", "–"]);
    expect(table.rows[0]!.at(-1)).toBe("Comes first. Factors past this do not hold");
    expect(data.resultQuality.rows).toContainEqual(["Perfect shape", "Assumed", "Assumed", expect.stringContaining("it buckles earlier")]);
  });

  test("a frequency response is drawn, tabulated at its resonances and gives no load capacity", () => {
    const study: Study = { ...base, type: "harmonic_response", solverSettings: { minimumFrequency: 0, maximumFrequency: 600, dampingRatio: 0.02, frequencyCount: 120 } };
    const data = report({ study, resultSummary: harmonicSummary });
    expect(data.title).toBe("Frequency response report");
    expect(data.charts).toHaveLength(1);
    expect(data.charts[0]!.point.label).toContain("at 120 Hz");
    expect(data.charts[0]!.asked).toBeUndefined();
    const asking = report({ study: { ...study, goal: { maxDisplacementMm: 1 } } as Study, resultSummary: harmonicSummary });
    expect(asking.charts[0]!.asked).toBe("at most 1 mm");
    expect(asking.charts[0]!.curve.asked).toBeDefined();
    expect(data.analysisTables[0]!.table.rows.at(-1)).toEqual(["900", "Outside the range"]);
    for (const { caption } of data.figures) expect(caption).toContain(", amplitudes at 120 Hz.");
    expect(data.analysisTables[0]!.table.footnote).toBe("Stress from steady loads, and fatigue, are not included.");
    expect(rows(data).join("\n")).not.toMatch(/Load capacity|Allowable load:.* N/);
  });

  test("a nonlinear static result states contact and yielding, and does not scale its load", () => {
    const pin = { ...base.namedSelections[0]!, id: "selection-pin", name: "Pin surface" };
    const data = report({ study: { ...base, namedSelections: [...base.namedSelections, pin] }, resultSummary: nonlinearSummary });
    expect(data.statement.word).toMatch(/^(Probably|Undecided|No)$/);
    expect(data.statement.sentence).toBe("The material yields under this load, asked a safety factor of 2.");
    const [contact] = data.analysisTables;
    expect(data.results).toContainEqual({ label: "Load steps", value: "8" });
    expect(data.resultParts).toEqual([{ title: "Yielding", rows: [{ label: "Largest permanent strain", value: "1.2%" }, { label: "Yielded elements", value: "14 of 9,000" }], note: undefined }]);
    const strain = (share: number) => ({ strain: share, pointMm: [0, 0, 0] as [number, number, number] });
    const cornered = report({ study: base, resultSummary: { ...nonlinearSummary, solveRecord: { version: 1, mesh: { elementType: "Tet10", nodes: 9, elements: 9, totalDofs: 27, freeDofs: 20 }, equations: { residual: 0, residualKind: "relative_residual", equilibriumError: 0 }, plasticStrain: { corner: strain(0.012), rest: strain(0.004) } } as StructuralResultSummary["solveRecord"] } });
    expect(cornered.resultParts[0]!.rows[0]).toEqual({ label: "Largest permanent strain, whole part", value: "1.2%" });
    expect(data.results).toContainEqual({ label: "Load carried", value: "100%" });
    // A factor against yield says nothing of a part that yields.
    expect(rows(data).some((row) => /^Safety factor/.test(row))).toBe(false);
    expect(contact!.table.rows[0]).toEqual(["Pin surface on selection-bore", "480", "25%", "42", "0.05", "20%"]);
    expect(rows(data).some((row) => /allowable|capacity/i.test(row) && /\d N/.test(row))).toBe(false);
  });

  test("a part that gave way has the figures of the last state that held, and says so", () => {
    const resultSummary = { ...nonlinearSummary, nonlinear: { ...nonlinearSummary.nonlinear!, plasticity: undefined, loadFraction: 0.39 } };
    const data = report({ study: { ...base, namedSelections: [...base.namedSelections] }, resultSummary });
    expect(data.statement).toMatchObject({ word: "No", sentence: "Gives way before the full load." });
    expect(data.results).toContainEqual({ label: "Load carried", value: "39%, the last state that held" });
    for (const { caption } of data.figures) expect(caption).toContain(" at 39% of the load.");
  });

  test("a part that gives way has no figures: past that load they are those of no real state", () => {
    const asked = { run: "yield20000", goal: { maxDisplacementMm: 2 } } as const;
    const { study, displayModel } = setupOf(asked);
    const data = report({ study, displayModel, answer: askRun(asked), resultSummary: summaryOf("yield20000") as StructuralResultSummary });
    expect(data.statement).toMatchObject({ word: "No", sentence: expect.stringMatching(/^Gives way before the full load/) });
    expect(data.figures).toEqual([]);
    expect(rows(data)).toEqual(["Load carried: Less than 90.9%", "Load carried: Less than 90.9%"]);
    expect(data.goals!.rows).toEqual([["Largest movement, at most 2 mm", "Gives way", "--", "Missed"]]);
    // The answer has said so.
    expect(data.diagnostics.join()).not.toContain("gives way");
    expect(data.resultParts).toEqual([]);
  });

  test("a load over time has one number for its limit, and says what counts the edge of the support", () => {
    const asked = { run: "dynamic5", goal: { safetyFactor: 12 } } as const;
    const { study, displayModel } = setupOf(asked);
    const answer = askRun(asked);
    const data = report({ study, displayModel, answer, resultSummary: summaryOf("dynamic5") as StructuralResultSummary });
    expect(answer.goals[0]).toMatchObject({ found: "10.33", place: { region: "rest" } });
    expect(data.goals!.rows[0]!.slice(0, 3)).toEqual(["Safety factor, at least 12", "10.33", "Away from sharp corners and the edges of supports"]);
    expect(rows(data)).toEqual(expect.arrayContaining(["Highest stress over time, whole part: 8.106 MPa", expect.stringMatching(/^Lowest safety factor over time .*, whole part: 8\.018$/)]));
    expect(capacityOf(data)!.rows[0]!.value).toMatch(/^10\.33×/);
    expect(capacityOf(data)!.note).toContain("just reaches the material yield limit away from sharp corners and the edges of supports.");

    // The table of the load cases holds the factor that was judged, too.
    const cases = ["Lift", "Push"].map((name) => ({ id: `case:${name}`, name, kind: "case" as const, caseId: name, fields: [], summary: summaryOf("dynamic5") as StructuralResultSummary }));
    const judged = askRun({ ...asked, result: { variants: cases, variantRefs: cases.map(({ id, name, kind }) => ({ id, name, kind })), activeVariantId: "case:Lift" } });
    const table = report({ study, displayModel, answer: judged, resultSummary: cases[0]!.summary, variant: cases[0], cases }).cases!;
    expect(table.headers.slice(2, 4)).toEqual(["Safety factor", "Highest stress over time, whole part"]);
    expect(table.rows.map((row) => row.slice(2, 4))).toEqual([["10.33", "8.106 MPa"], ["10.33", "8.106 MPa"]]);
  });

  test("the table of load cases names the one that yields for that, as it has no safety factor", () => {
    const asked = { run: "yieldFine", goal: {} } as const;
    const { study, displayModel } = setupOf(asked);
    const cases = (["yieldFine", "yield8000"] as const).map((run) => ({ id: run, name: run, kind: "case" as const, summary: summaryOf(run) as StructuralResultSummary }));
    const elastic = { ...cases[0]!, id: "elastic", name: "elastic", summary: { ...cases[0]!.summary, safetyFactor: 3, nonlinear: undefined } };
    const names = (list: typeof cases) => report({ study, displayModel, answer: askRun(asked), resultSummary: list[0]!.summary, variant: list[0], cases: list }).cases!.rows.map(([name]) => name);
    expect(names(cases)).toEqual(["yieldFine\nLargest permanent strain, shown in the figures", "yield8000"]);
    expect(names([elastic, cases[0]!] as typeof cases)).toEqual(["elastic\nShown in the figures", "yieldFine\nYields"]);
  });

  test("the table of load cases has no figures of the one that gives way", () => {
    const asked = { run: "yield20000", goal: { maxDisplacementMm: 2 } } as const;
    const { study, displayModel } = setupOf(asked);
    const cases = (["yieldFine", "yield20000"] as const).map((run) => ({ id: run, name: run, kind: "case" as const, summary: summaryOf(run) as StructuralResultSummary }));
    const data = report({ study, displayModel, answer: askRun(asked), resultSummary: cases[1]!.summary, variant: cases[1], cases });
    const [light, heavy] = data.cases!.rows;
    // The one that carries its load yields too, so a factor against yield says nothing.
    expect([light![2], light![4]]).toEqual(["--", expect.stringMatching(/ mm$/)]);
    expect(heavy!.slice(2, 5)).toEqual(["--", "--", "--"]);
    const asks = report({ study: { ...study, goal: {} } as Study, displayModel, answer: askRun({ ...asked, goal: {} }), resultSummary: cases[1]!.summary, variant: cases[1], cases });
    expect(asks.cases!.rows.map(([name]) => name)).toEqual(["yieldFine", "yield20000\nGives way, shown in the figures"]);
  });
});
