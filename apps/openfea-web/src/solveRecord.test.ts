import { describe, expect, test } from "vitest";
import { ResultSummarySchema, isStructuralResultSummary, type RunVariantResult, type StructuralResultSummary, type Study } from "@openfea/schema";
import { createLocalSampleProject } from "./localProjectFactory";
import { createSolveRecorder } from "./solveRecord";
import { mapStressRegions } from "./stressRegions";
import type { SolverSurfaceMesh } from "./projectFile";
import { buildOpenFeaCoreModelForStudy } from "@openfea/core-adapter";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import type { LocalSolveResult } from "./workers/performanceProtocol";

const timing = { solvedAt: "2026-07-14T12:00:00.000Z", solveMs: 1234 };

async function solvedSample(analysisType: Parameters<typeof createLocalSampleProject>[1], patch: (study: Study) => Study = (study) => study) {
  const { project, displayModel } = await createLocalSampleProject("cantilever", analysisType);
  const study = patch({ ...project.studies[0]!, meshSettings: { preset: "coarse", status: "complete", meshRef: "mesh" } } as Study);
  const recorder = createSolveRecorder({ study, displayModel });
  // Load cases over time come one by one.
  const cases: RunVariantResult[] = [];
  const outcome = trySolveOpenFeaCoreStudy({ study, runId: "run", displayModel, onVariantComplete: (variant, solved) => { cases.push(recorder.variant(variant, solved)); } });
  if (!outcome.ok) throw new Error(outcome.reason);
  const result = outcome.result as unknown as LocalSolveResult & Pick<typeof outcome.result, "elementPeaks">;
  return { result: recorder.result(result, timing), bare: result, cases, study, displayModel };
}

describe("solve record", () => {
  test("a static solve records its own mesh, equation and peak-stress facts", async () => {
    const { result, bare } = await solvedSample("static_stress");
    const { summary } = result;
    if (!isStructuralResultSummary(summary)) throw new Error("Expected a structural summary.");
    const record = summary.solveRecord!;
    expect(record).toMatchObject({ version: 1, ...timing });
    // The 15 x 2 x 2 structured grid the solver used, not a preset estimate.
    expect(record.mesh).toMatchObject({ elementType: "Tet10", nodes: 775, elements: 360, totalDofs: 2325, freeDofs: 2250, preset: "coarse", flaggedElements: 0 });
    expect(record.equations.residual).toBeLessThan(1e-6);
    expect(record.equations.equilibriumError).toBeLessThan(1e-6);
    // The clamped root is singular: the peak sits in the first 12 mm row of elements.
    expect(record.stress).toMatchObject({ elementPeak: summary.maxStress, peakSite: "support_edge" });
    expect(record.stress!.distanceToSupportMm!).toBeLessThanOrEqual(12 + 1e-9);
    expect(record.stress!.peakPointMm![0]).toBeCloseTo(record.stress!.distanceToSupportMm!, 9);
    expect(record.stress!.nodalAverageAtPeak!).toBeLessThan(record.stress!.elementPeak);
    expect(result.variants?.every((variant) => variant.summary.solveRecord)).toBe(true);
    expect(ResultSummarySchema.parse(summary).solveRecord).toEqual(record);
    expect(bare.summary.solveRecord).toBeUndefined();
    // Each surface node knows how far it is from the clamped root, for the hatching on the part.
    const surface = result.surfaceMesh as SolverSurfaceMesh;
    expect(surface.distancesMm!.corner).toBeUndefined();
    expect(surface.distancesMm!.held_edge).toHaveLength(surface.nodes.length);
    // The elements at the edge are left out from the usual distance on, the others only farther out.
    const { usualMm } = record.stress!.regions!.held_edge!.curve!;
    expect(surface.distancesMm!.held_edge!.some((past) => past < usualMm)).toBe(true);
    expect(surface.distancesMm!.held_edge!.some((past) => past > usualMm)).toBe(true);
    expect(JSON.stringify(bare.surfaceMesh)).not.toContain("distancesMm");
  });

  test("every static case records the highest stress of each region, and the envelope the worst case of each", async () => {
    const { result } = await solvedSample("static_stress", (study) => {
      const [load] = study.loads;
      const pull = { ...load!, id: "pull", parameters: { ...load!.parameters, value: 5000, direction: [1, 0, 0] } };
      return { ...study, loads: [load!, pull], loadCases: [{ id: "bend", name: "Bend", enabled: true, loadIds: [load!.id] }, { id: "pull", name: "Pull", enabled: true, loadIds: ["pull"] }] } as Study;
    });
    const regionsOf = (kind: string) => result.variants!.filter((variant) => variant.kind === kind).map(({ summary }) => summary.solveRecord!.stress!.regions!);
    const cases = regionsOf("case");
    expect(cases).toHaveLength(2);
    for (const regions of cases) {
      expect(regions.held_edge!.stress).toBeGreaterThan(regions.rest!.stress);
      expect(regions.held_edge!.bandMm).toBeCloseTo(9.6, 6);
      expect(regions.corner).toBeUndefined();
      const { usualMm, steps } = regions.held_edge!.curve!;
      expect(usualMm).toBe(9.6);
      expect(steps[0]!.stress).toBe(regions.held_edge!.stress);
      expect(steps.find(({ fromMm }) => fromMm === usualMm)!.stress).toBe(regions.rest!.stress);
      // The yield strength of the sample's aluminium over the stress.
      expect(regions.rest!.safetyFactor! * regions.rest!.stress).toBeCloseTo(276, 6);
    }
    const [envelope] = regionsOf("envelope");
    expect(envelope!.held_edge!.stress).toBe(Math.max(...cases.map((regions) => regions.held_edge!.stress)));
    expect(envelope!.rest!.stress).toBe(Math.max(...cases.map((regions) => regions.rest!.stress)));
    expect(envelope!.corner).toBeUndefined();
    expect(envelope!.held_edge).not.toHaveProperty("curve");
  });

  test("a modal solve records the order it was solved with and its worst mode residual", { timeout: 60000 }, async () => {
    const { result } = await solvedSample("modal_analysis");
    const projected = result.summary.diagnostics?.some((diagnostic) => diagnostic.meshProjection);
    const record = result.summary.solveRecord!;
    expect(record.mesh.elementType).toBe(projected ? "Tet4" : "Tet10");
    expect(record.mesh.totalDofs).toBe(record.mesh.nodes * 3);
    expect(record.equations.residual).toBeGreaterThan(0);
    expect(record.stress).toBeUndefined();
  });

  test("a thermal solve has one unknown per node and an energy balance, not a force balance", { timeout: 60000 }, async () => {
    const { result } = await solvedSample("steady_state_thermal");
    const record = result.summary.solveRecord!;
    expect(record.mesh.totalDofs).toBe(record.mesh.nodes);
    expect(record.mesh.freeDofs).toBeLessThan(record.mesh.totalDofs);
    expect(record.equations.equilibriumError).toBe((result.summary as { energyBalanceRelativeError: number }).energyBalanceRelativeError);
  });

  test("a dynamic solve keeps the first frequency its damping was set from", { timeout: 60000 }, async () => {
    const { result } = await solvedSample("dynamic_structural", (study) => ({
      ...study,
      solverSettings: { ...study.solverSettings, endTime: 0.02 }
    } as Study));
    const record = result.summary.solveRecord!;
    // Euler-Bernoulli first bending mode of the 180 x 24 x 24 mm aluminium bar.
    const analytic = (1.8751 ** 2 / (2 * Math.PI)) * Math.sqrt((68.9e9 * 0.024 ** 4 / 12) / (2700 * 0.024 ** 2 * 0.18 ** 4));
    expect(record.fundamentalFrequencyHz).toBeGreaterThan(analytic * 0.8);
    expect(record.fundamentalFrequencyHz).toBeLessThan(analytic * 1.25);
    expect(record.equations.residual).toBeLessThan(1e-6);
    expect(record.stress?.peakSite).toBe("support_edge");
  });

  test("a dynamic solve records the highest stress of each region over every step", { timeout: 60000 }, async () => {
    const solverSettings = { loadProfile: "step", endTime: 0.004, timeStep: 0.0001, dampingRatio: 0.02 };
    const solvedAt = (outputInterval: number) => solvedSample("dynamic_structural", (study) => ({ ...study, solverSettings: { ...study.solverSettings, ...solverSettings, outputInterval } }) as Study);
    const { result: few, study, displayModel } = await solvedAt(0.002);
    const { result: every } = await solvedAt(0.0001);
    const regions = few.summary.solveRecord!.stress!.regions!;
    expect(regions.held_edge!.stress).toBeGreaterThan(regions.rest!.stress);
    expect(regions.corner).toBeUndefined();
    expect(regions.rest!.safetyFactor! * regions.rest!.stress).toBeCloseTo(276, 6);
    // The second way: every element of every moment, saved, and split by the bands of the static analysis.
    const { edgeOfElement } = mapStressRegions(buildOpenFeaCoreModelForStudy(study, displayModel).model);
    const moments = every.fields.filter(({ id }) => id.endsWith("stress-von-mises-element"));
    expect(moments).toHaveLength(41);
    for (const [region, isIn] of [["held_edge", (edge: number) => edge >= 0], ["rest", (edge: number) => edge < 0]] as const) {
      const highest = moments
        .map(({ values, timeSeconds }) => ({ timeSeconds, stress: Math.max(...values.filter((_, element) => isIn(edgeOfElement[element]!))) }))
        .reduce((most, moment) => (moment.stress > most.stress ? moment : most));
      expect(regions[region]!.stress / highest.stress).toBeCloseTo(1, 9);
      expect(regions[region]!.timeSeconds).toBe(highest.timeSeconds);
    }
    // Nothing of what was only needed for this is kept.
    expect(few).not.toHaveProperty("elementPeaks");
    expect(ResultSummarySchema.parse(few.summary).solveRecord).toEqual(few.summary.solveRecord);
  });

  test("over time every load case has its own regions and moments", { timeout: 60000 }, async () => {
    const heavier = 1.5;
    const { result, cases } = await solvedSample("dynamic_structural", (study) => {
      const [load] = study.loads;
      const side = { ...load!, id: "side", parameters: { ...load!.parameters, value: heavier * Number(load!.parameters.value) } };
      return {
        ...study, loads: [load!, side],
        loadCases: [{ id: "light", name: "Light", enabled: true, loadIds: [load!.id] }, { id: "heavy", name: "Heavy", enabled: true, loadIds: ["side"] }],
        solverSettings: { ...study.solverSettings, loadProfile: "step", endTime: 0.004, timeStep: 0.0001, outputInterval: 0.002, dampingRatio: 0.02 }
      } as Study;
    });
    const [light, heavy] = cases.map(({ summary }) => summary.solveRecord!.stress!.regions!);
    for (const region of ["held_edge", "rest"] as const) {
      expect(heavy![region]!.stress / light![region]!.stress).toBeCloseTo(heavier, 6);
      expect(light![region]!.timeSeconds).toBeGreaterThan(0);
      expect(heavy![region]!.timeSeconds).toBe(light![region]!.timeSeconds);
    }
    expect(result.summary.solveRecord!.stress!.regions).toEqual(light);
  });

  test("a part that yields records the largest permanent strain of each region, and of the rest after each load step", { timeout: 60000 }, async () => {
    const { result, bare, study, displayModel } = await solvedSample("static_stress", (study) => {
      const [load] = study.loads;
      const scaled = (id: string, value: number) => ({ ...load!, id, parameters: { ...load!.parameters, value } });
      return {
        ...study, loads: [scaled("much", 5400), scaled("little", 5000)],
        loadCases: [{ id: "much", name: "Much", enabled: true, loadIds: ["much"] }, { id: "little", name: "Little", enabled: true, loadIds: ["little"] }],
        solverSettings: { ...study.solverSettings, yielding: true, loadSteps: 4 }
      } as Study;
    });
    const { edgeOfElement } = mapStressRegions(buildOpenFeaCoreModelForStudy(study, displayModel).model);
    const cases = result.variants!.filter(({ kind }) => kind === "case");
    for (const { id, summary } of cases) {
      const { plasticStrain } = summary.solveRecord!;
      const steps = bare.elementPeaks![id]!.plasticStrain!;
      const largest = (strains: ArrayLike<number>, isIn: (edge: number) => boolean) => Math.max(...Array.from(strains).filter((_, element) => isIn(edgeOfElement[element]!)));
      expect(plasticStrain!.held_edge!.strain).toBe(largest(steps.at(-1)!, (edge) => edge >= 0));
      expect(plasticStrain!.restSteps).toEqual(steps.map((strains) => largest(strains, (edge) => edge < 0)));
      expect(plasticStrain!.rest!.strain).toBe(plasticStrain!.restSteps!.at(-1));
      expect(plasticStrain!.corner).toBeUndefined();
      expect(plasticStrain!.held_edge!.strain).toBeGreaterThan(plasticStrain!.rest!.strain);
      expect(plasticStrain!.rest!.strain).toBeGreaterThan(0);
      const { nonlinear } = summary as StructuralResultSummary;
      expect(plasticStrain!.restSteps).toHaveLength(nonlinear!.loadStepHistory!.length);
      expect(nonlinear!.plasticity!.maxPlasticStrain).toBe(Math.max(plasticStrain!.held_edge!.strain, plasticStrain!.rest!.strain));
      // The root is at the end that is held.
      expect(plasticStrain!.held_edge!.pointMm[0]).toBeLessThanOrEqual(12 + 1e-9);
      // What the stress says of the regions is that of the state shown, as before.
      expect(summary.solveRecord!.stress!.regions!.rest).not.toHaveProperty("timeSeconds");
    }
    const envelope = result.variants!.find(({ kind }) => kind === "envelope")!.summary.solveRecord!.plasticStrain!;
    const { restSteps: _restSteps, ...much } = cases[0]!.summary.solveRecord!.plasticStrain!;
    expect(envelope).toEqual({ ...much, corner: undefined });
    expect(result).not.toHaveProperty("elementPeaks");
    expect(ResultSummarySchema.parse(cases[0]!.summary).solveRecord).toEqual(cases[0]!.summary.solveRecord);
  });

  test("a frequency response records the highest stress of each region at its largest swing", { timeout: 60000 }, async () => {
    const { result } = await solvedSample("harmonic_response");
    const { summary } = result;
    if (!isStructuralResultSummary(summary)) throw new Error("Expected a structural summary.");
    const regions = summary.solveRecord!.stress!.regions!;
    expect(regions.held_edge!.stress).toBeCloseTo(summary.maxStress, 6);
    expect(regions.rest!.stress).toBeLessThan(regions.held_edge!.stress);
    expect(regions.rest).not.toHaveProperty("timeSeconds");
  });

  test("an unreadable record is dropped instead of losing the saved result", async () => {
    const { result } = await solvedSample("static_stress");
    const parsed = ResultSummarySchema.parse({ ...result.summary, solveRecord: { version: 99 } });
    expect(parsed.solveRecord).toBeUndefined();
    expect(isStructuralResultSummary(parsed)).toBe(true);
    const { solveRecord: _omitted, ...before } = result.summary;
    expect(ResultSummarySchema.parse(before).solveRecord).toBeUndefined();
  });
});
