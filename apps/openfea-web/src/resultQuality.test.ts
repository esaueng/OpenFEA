import { describe, expect, test } from "vitest";
import { LOAD_DIAGNOSTIC_IDS } from "@openfea/core-adapter";
import { assessResultFailure } from "@openfea/schema";
import type { ModalResultSummary, ResultProvenance, SolveRecord, StructuralResultSummary, Study, ThermalResultSummary } from "@openfea/schema";
import { assessResultQuality, conditionalAssessment, lowEffectiveMassDirections, type QualityLine, type ResultQuality, type ResultQualityInput, openCheckNames } from "./resultQuality";

const provenance: ResultProvenance = { kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" };

const study = {
  id: "study",
  projectId: "project",
  name: "Study",
  type: "static_stress",
  geometryScope: [],
  materialAssignments: [{ id: "m", materialId: "mat-aluminum-6061", selectionRef: "body", parameters: {}, status: "complete" }],
  namedSelections: [],
  contacts: [],
  constraints: [{ id: "c", type: "fixed", selectionRef: "f", parameters: {}, status: "complete" }],
  loads: [{ id: "l", type: "force", selectionRef: "g", parameters: { value: 10, units: "N", direction: [0, 0, -1] }, status: "complete" }],
  loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: ["l"] }],
  loadCombinations: [],
  meshSettings: { preset: "fine", status: "complete" },
  solverSettings: {},
  validation: [],
  runs: []
} as unknown as Extract<Study, { type: "static_stress" }>;

const solveRecord: SolveRecord = {
  version: 1,
  solveMs: 1000,
  mesh: { elementType: "Tet10", nodes: 5000, elements: 2880, totalDofs: 15000, freeDofs: 14900, flaggedElements: 0 },
  equations: { residual: 6e-11, residualKind: "relative_residual", equilibriumError: 9e-12 },
  stress: { elementPeak: 40, nodalAverageAtPeak: 38, peakSite: "elsewhere", distanceToSupportMm: 25 }
};

function structural(patch: Partial<StructuralResultSummary> = {}, record: SolveRecord | undefined = solveRecord): StructuralResultSummary {
  return { maxStress: 40, maxStressUnits: "MPa", maxDisplacement: 0.5133, maxDisplacementUnits: "mm", safetyFactor: 6.9, reactionForce: 500, reactionForceUnits: "N", provenance, ...(record ? { solveRecord: record } : {}), ...patch };
}

/** The other structural analyses, which have no answer that knows their meshes and their highest stress. */
const dynamic = { ...study, type: "dynamic_structural" } as unknown as Study;

/** What the answer of a static study says of its meshes. */
const settled: QualityLine = { id: "convergence", label: "Finer meshes", value: "Agree", status: "pass", detail: "The last two meshes agree." };
const uncompared: QualityLine = { ...settled, value: "Not compared", status: "check", detail: "Only one mesh has been solved." };

function line(quality: ResultQuality, id: QualityLine["id"]): QualityLine {
  const found = quality.lines.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`No ${id} line.`);
  return found;
}

const assess = (summary: StructuralResultSummary, meshes: QualityLine = uncompared, rest: Partial<ResultQualityInput> = {}) =>
  assessResultQuality({ summary, study, displayModel: null, unitSystem: "SI", meshes, ...rest });

describe("result quality", () => {
  test("a clean static solve passes only once its answer says that finer meshes agree", () => {
    const unchecked = assess(structural());
    expect(unchecked.lines.filter((entry) => entry.status !== "pass")).toEqual([uncompared]);
    expect(unchecked).toMatchObject({ status: "check", headline: "1 item to check" });
    expect(assess(structural(), settled)).toMatchObject({ status: "pass", headline: "All checks passed" });
    // The answer names the place of the highest stress, so it is not a check of its own.
    expect(assess(structural({}, { ...solveRecord, stress: { elementPeak: 40, peakSite: "inside_corner" } }), settled).lines.some(({ id }) => id === "peak_location")).toBe(false);
  });

  test("the other analyses can not be compared here, and say what a finer mesh changes", () => {
    expect(line(assess(structural(), undefined, { study: dynamic, meshes: undefined }), "convergence")).toMatchObject({ value: "Not checked", status: "check", detail: expect.stringContaining("Solve again with a finer mesh and compare") });
  });

  test("says what each measurement means at every level", () => {
    const withEquations = (equations: SolveRecord["equations"]) => assess(structural({}, { ...solveRecord, equations }), settled);
    // The reported false alarm: 1.17e-10 against a 1e-10 target.
    expect(line(withEquations({ residual: 1.17e-10, residualKind: "relative_residual" }), "residual")).toMatchObject({ status: "pass", value: "1.2e-10" });
    expect(line(withEquations({ residual: 3e-5, residualKind: "relative_residual" }), "residual").status).toBe("check");
    expect(line(withEquations({ residual: 3e-3, residualKind: "relative_residual" }), "residual").status).toBe("concern");
    expect(line(withEquations({ residual: 1e-14, residualKind: "backward_error" }), "residual").label).toBe("Solver backward error");
    expect(line(withEquations({ equilibriumError: 5e-3 }), "equilibrium")).toMatchObject({ status: "check", value: "0.5%" });
    expect(line(withEquations({ equilibriumError: 0.05 }), "equilibrium").status).toBe("concern");
    // Unmeasured is not a pass: the line is absent.
    expect(withEquations({}).lines.some((entry) => entry.id === "residual" || entry.id === "equilibrium")).toBe(false);
  });

  test("flags linear elements, bad shapes and stress that jumps between elements", () => {
    const mesh = { ...solveRecord.mesh, elementType: "Tet4" as const, elements: 1000, flaggedElements: 12 };
    const summary = structural({}, { ...solveRecord, mesh, stress: { elementPeak: 40, nodalAverageAtPeak: 28, energyNormError: 0.08, peakSite: "elsewhere" } });
    const quality = assess(summary);
    expect(line(quality, "mesh")).toMatchObject({ status: "check", value: "1,000 linear tetrahedra (Tet4)" });
    expect(line(quality, "shape")).toMatchObject({ status: "check", value: "12 (1.2%)" });
    expect(line(quality, "stress_jump")).toMatchObject({ status: "concern", value: "30%" });
    expect(line(quality, "energy_error")).toMatchObject({ status: "check", value: "8.0%" });
    for (const id of ["mesh", "stress_jump", "energy_error"] as const) expect(line(quality, id).detail).toMatch(/refine|finer mesh/i);
    // Meshes that agree have shown what these only guess at. Bad shapes stay to be looked at.
    const compared = assess(summary, settled);
    for (const id of ["mesh", "stress_jump", "energy_error"] as const) expect(line(compared, id)).toMatchObject({ status: "pass", value: line(quality, id).value, detail: expect.stringContaining("See Finer meshes") });
    expect(line(compared, "shape").status).toBe("check");
  });

  test("says when the part moves too far for a small-displacement solve", () => {
    const moving = (maxDisplacement: number, units = "mm", of = study) => line(
      assess(structural({ maxDisplacement, maxDisplacementUnits: units }), settled, { study: of, displayModel: { dimensions: { x: 20, y: 200, z: 10, units: "mm" } } as ResultQualityInput["displayModel"] }),
      "displacement_size"
    );
    expect(moving(0.02)).toMatchObject({ status: "pass", value: "Under 0.1% of the longest side" });
    expect(moving(9)).toMatchObject({ status: "pass", value: "4.5% of the longest side" });
    expect(moving(15)).toMatchObject({ status: "check", detail: expect.stringContaining("approximate") });
    expect(moving(60)).toMatchObject({ status: "concern", value: "30% of the longest side", detail: expect.stringContaining("unit of the loads") });
    // The same movement in inches is the same share.
    expect(moving(60 / 25.4, "in")).toMatchObject({ value: "30% of the longest side" });
    expect(moving(0.06, "m")).toMatchObject({ value: "30% of the longest side" });
    // Travel of the whole part counts too, and the line says that it is harmless.
    expect(moving(60).detail).not.toContain("part as a whole");
    const pushed = { ...study, constraints: [...study.constraints, { id: "push", type: "prescribed_displacement", selectionRef: "s", parameters: { component: "x", value: 60 }, status: "complete" }] } as typeof study;
    expect(moving(60, "mm", pushed).detail).toContain("part as a whole");
    // A part of unknown size is not judged.
    expect(assess(structural(), settled).lines.some((entry) => entry.id === "displacement_size")).toBe(false);
  });

  test("does not ask for a finer mesh where refining cannot settle the peak", () => {
    for (const peakSite of ["support_edge", "inside_corner"] as const) {
      const quality = assess(structural({}, { ...solveRecord, stress: { elementPeak: 40, nodalAverageAtPeak: 28, peakSite } }), undefined, { study: dynamic });
      expect(line(quality, "stress_jump")).toMatchObject({ status: "check", detail: expect.stringContaining("A finer mesh does not settle that here") });
      // The place is the concern, so that is what the headline names.
      expect(line(quality, "peak_location").status).toBe("concern");
      expect(openCheckNames(quality)).toBe("peak stress location");
    }
  });

  test("names a peak that has no finite value, in the project's units", () => {
    const at = (peakSite: "support_edge" | "inside_corner" | "elsewhere") => line(assess(structural({}, { ...solveRecord, stress: { ...solveRecord.stress!, peakSite } }), undefined, { study: dynamic, unitSystem: "US" }), "peak_location");
    expect(at("support_edge")).toMatchObject({ status: "check", value: "Edge of a support" });
    expect(at("inside_corner").detail).toContain("fillet");
    expect(at("elsewhere")).toMatchObject({ status: "pass", value: "0.984 in from the nearest support" });
  });

  test("shows a warning about contact under the full load, which no verdict mentions", () => {
    const contact = { source: "a", target: "b", force: [1, 0, 0] as [number, number, number], areaInContact: 1, totalArea: 1, maximumPressure: 1, maximumGap: 0 };
    const nonlinear = { loadSteps: 1, loadFraction: 1, contacts: [contact] };
    const lineOf = (patch: Partial<typeof nonlinear & { warning: string }>) => assess(structural({ nonlinear: { ...nonlinear, ...patch } })).lines.find(({ id }) => id === "contact_settled");
    expect(lineOf({})).toBeUndefined();
    expect(lineOf({ warning: "The friction forces did not settle." })).toMatchObject({ status: "check", detail: "The friction forces did not settle." });
    expect(lineOf({ loadFraction: 0.5, warning: "The part gives way at 50% of the load." })).toBeUndefined();
  });

  test("repeats what the solver noted about a load, for one case and for the envelope", () => {
    const note = (id: string, message: string) => ({ id, message, severity: "warning" as const, source: "solver" as const, suggestedActions: [] });
    const [first, second] = [...LOAD_DIAGNOSTIC_IDS].map((id, index) => note(id, `L${index + 1}: note.`));
    const lineOf = (diagnostics: StructuralResultSummary["diagnostics"]) => assess(structural({ diagnostics }), settled).lines.find(({ id }) => id === "load_applied");
    expect(lineOf(undefined)).toBeUndefined();
    expect(lineOf([note("partial-convergence", "Shown on its own.")])).toBeUndefined();
    expect(lineOf([first!])).toMatchObject({ label: "How the loads were applied", value: "1 note", status: "check", detail: "L1: note." });
    // Two cases with the same load say the same.
    expect(lineOf([first!, second!, first!])).toMatchObject({ value: "2 notes", detail: "L1: note. L2: note." });
    expect(openCheckNames(assess(structural({ diagnostics: [first!] }), settled))).toBe("how the loads were applied");
  });

  test("a time step longer than a twentieth of the first period is called out", () => {
    const transient = { analysisType: "dynamic_structural" as const, startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, frameCount: 21, peakDisplacementTimeSeconds: 0.1, peakDisplacement: 1 };
    const at = (timeStep: number, outputInterval: number, fundamentalFrequencyHz?: number, loadProfile = "step") => assessResultQuality({
      summary: structural({ provenance: { ...provenance, loadProfile }, transient: { ...transient, timeStep, outputInterval } }, { ...solveRecord, ...(fundamentalFrequencyHz ? { fundamentalFrequencyHz } : {}) }),
      study: dynamic,
      displayModel: null,
      unitSystem: "SI"
    });
    // The bracket sample: a 4 kHz first mode solved with the default 5 ms step.
    const coarse = line(at(0.005, 0.005, 4000), "time_step");
    expect(coarse).toMatchObject({ status: "concern", value: "0.05" });
    expect(coarse.detail).toContain("4,000 Hz");
    expect(coarse.detail).toContain("0.0125 ms");
    // A ramp over 400 periods is followed statically; one over 4 is not.
    expect(line(at(0.005, 0.005, 4000, "ramp"), "time_step")).toMatchObject({ status: "check", detail: expect.stringContaining("400 of its periods") });
    expect(line(at(0.01, 0.01, 40, "ramp"), "time_step").status).toBe("concern");
    // What the solver kept of its run counts before what the source says.
    expect(line(assess(structural({ provenance: { ...provenance, loadProfile: "step" }, transient: { ...transient, loadProfile: "ramp" } }, { ...solveRecord, fundamentalFrequencyHz: 4000 }), undefined, { study: dynamic }), "time_step").status).toBe("check");
    expect(line(at(1 / 40000, 1 / 40000, 4000), "time_step").status).toBe("check");
    expect(line(at(1 / 80000, 1 / 40000, 4000), "time_step").status).toBe("pass");
    // The solver keeps the peaks between two output times, so few frames do not lose them.
    expect(line(at(1 / 80000, 0.005, 4000), "time_step").status).toBe("pass");
    expect(at(0.005, 0.005).lines.some((entry) => entry.id === "time_step")).toBe(false);
    expect(line(at(0.005, 0.005, 4000), "convergence").detail).toContain("Peak stress changes with the mesh.");
  });

  test("modal results are judged on modes found and effective mass, never on stress", () => {
    const modes = [{ modeIndex: 1, frequencyHz: 60, eigenvalue: 1, scaledResidual: 3e-7, fieldId: "m1" }];
    const summary: ModalResultSummary = {
      analysisType: "modal_analysis", requestedModeCount: 2, convergedModeCount: 1, modes, provenance,
      solveRecord: { version: 1, mesh: solveRecord.mesh, equations: { residual: 3e-7, residualKind: "relative_residual" } },
      massParticipation: {
        massUnits: "kg", massMatrix: "lumped", totalMass: 1, unconstrainedMass: [1, 1, 1], computedOnProjectedModel: false,
        modes: [{ modeIndex: 1, participationFactor: [0, 0, 1], effectiveMass: [0, 0, 1], effectiveMassRatio: [0.1, 0.95, 0.61], cumulativeEffectiveMassRatio: [0.1, 0.95, 0.61] }]
      }
    };
    const quality = assessResultQuality({ summary, displayModel: null, study: { ...study, type: "modal_analysis" } as unknown as Study, unitSystem: "SI" });
    expect(quality.lines.map((entry) => entry.id)).toEqual(["mesh", "shape", "residual", "modes", "effective_mass", "convergence"]);
    expect(line(quality, "modes")).toMatchObject({ status: "concern", value: "1 of 2" });
    expect(line(quality, "effective_mass")).toMatchObject({ status: "check", value: "X 10%, Y 95%, Z 61%", detail: expect.stringContaining("in X and Z.") });
    // Mass lumped on supported nodes cannot move, so it is not held against the modes.
    expect(lowEffectiveMassDirections({ ...summary.massParticipation!, unconstrainedMass: [0.1, 0.96, 0.65] })).toEqual([]);
    expect(lowEffectiveMassDirections(summary.massParticipation!)).toEqual(["X", "Z"]);
    expect(line(quality, "convergence").detail).toContain("Frequencies");
  });

  test("thermal results are judged on heat, not force", () => {
    const summary: ThermalResultSummary = {
      analysisType: "steady_state_thermal", minTemperature: 20, maxTemperature: 80, temperatureUnits: "°C", maxHeatFlux: 1, heatFluxUnits: "W/m²",
      appliedHeat: 1, generatedHeat: 0, reactionHeat: -1, heatRateUnits: "W", energyBalanceRelativeError: 0, provenance,
      solveRecord: { version: 1, mesh: solveRecord.mesh, equations: { residual: 1e-12, residualKind: "relative_residual", equilibriumError: 0 } }
    };
    const quality = assessResultQuality({ summary, displayModel: null, study: { ...study, type: "steady_state_thermal" } as unknown as Study, unitSystem: "SI" });
    expect(line(quality, "equilibrium")).toMatchObject({ label: "Heat balance error", status: "pass" });
    expect(quality.lines.some((entry) => entry.id === "stress_jump" || entry.id === "peak_location")).toBe(false);
    expect(quality.lines.map((entry) => entry.detail).join(" ")).not.toMatch(/stress|bending|displacement/i);
  });

  test("a preview or estimate gets no mesh or solver credit", () => {
    const preview = assess(structural({ provenance: { ...provenance, meshSource: "structured_block_proxy" } }), settled);
    expect(preview.lines).toEqual([expect.objectContaining({ id: "source", status: "concern", value: "Preview (coarse proxy)" })]);
    expect(assess(structural({ provenance: undefined }), settled).status).toBe("concern");
  });

  test("a result from a project file keeps every check and adds one: run it again", () => {
    const imported = assess(structural({ provenance: { ...provenance, importedFromFile: true } }), settled);
    const own = assess(structural(), settled);
    expect(imported.lines.slice(1)).toEqual(own.lines);
    expect(imported).toMatchObject({ status: "check", headline: "1 item to check" });
    expect(imported.lines[0]).toMatchObject({ id: "source", label: "Result source", value: "From project file", status: "check", detail: expect.stringContaining("Run the study again") });
  });

  test("a result saved without a solve record says so instead of passing", () => {
    const old = assess(structural({}, undefined), settled);
    // `structural` defaults the record, so drop it explicitly.
    const { solveRecord: _omitted, ...before } = structural();
    const quality = assess(before, settled);
    expect(quality.lines.map((entry) => entry.id)).toEqual(["record", "convergence"]);
    expect(quality.status).toBe("check");
    expect(old.status).toBe("pass");
  });
});

describe("conditional safety-factor statement", () => {
  const passing = assessResultFailure({ safetyFactor: 6.9, maxStress: 40, maxStressUnits: "MPa" });
  const failing = assessResultFailure({ safetyFactor: 0.8, maxStress: 340, maxStressUnits: "MPa" });
  const unbalanced = structural({}, { ...solveRecord, equations: { ...solveRecord.equations, equilibriumError: 0.05 } });

  test("is unqualified only when every check passed", () => {
    expect(conditionalAssessment(passing, assess(structural(), settled))).toEqual(passing);
  });

  test("names the open checks it depends on", () => {
    expect(conditionalAssessment(passing, assess(structural()))).toEqual({
      status: "conditional",
      title: "Unlikely to yield, if the open checks hold",
      message: `${passing.message} Still to check: finer meshes.`
    });
  });

  test("is withdrawn when the stress behind it is not settled", () => {
    expect(conditionalAssessment(passing, assess(unbalanced, settled))).toMatchObject({ status: "warning", title: "Safety factor not reliable yet", message: expect.stringContaining("force balance error") });
  });

  test("does not offer a margin from a result that is not a solve of this part", () => {
    const preview = assess(structural({ provenance: { ...provenance, meshSource: "structured_block_proxy" } }));
    expect(conditionalAssessment(passing, preview)).toMatchObject({ status: "warning", title: "Safety factor not reliable", message: expect.stringContaining("orientation only") });
  });

  test("keeps the margin of a result from a project file, on the condition that a new run confirms it", () => {
    const imported = assess(structural({ provenance: { ...provenance, importedFromFile: true } }), settled);
    expect(conditionalAssessment(passing, imported)).toEqual({ status: "conditional", title: "Unlikely to yield, if the open checks hold", message: `${passing.message} Still to check: result source.` });
  });

  test("never softens a shortfall", () => {
    const verdict = conditionalAssessment(failing, assess(unbalanced, settled));
    expect(verdict).toMatchObject({ status: "fail", title: "Likely to fail" });
    expect(verdict.message).toContain("not settled yet");
  });
});
