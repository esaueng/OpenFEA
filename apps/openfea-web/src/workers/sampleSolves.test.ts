// Every sample the start screen offers, opened, meshed and solved the way the
// app does it, at the coarsest mesh preset. Only the message plumbing of the
// mesh worker is replaced. Hand formulas are quoted where the part has one.
import { describe, expect, test, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import { materialCatalog } from "@openfea/materials";
import { isBucklingResultSummary, isModalResultSummary, isStructuralResultSummary, isThermalResultSummary, STUDY_ANALYSIS_TYPES, StudySchema, type MeshQuality, type ResultSummary, type Study } from "@openfea/schema";
import { validateStudy } from "@openfea/study-core";
import { sampleStudiesFor } from "../components/sampleOptions";
import { BLOCK_SAMPLE_DIMENSIONS, type BlockSampleId } from "../blockSampleGeometry";
import { generateMesh, loadSampleProject, type SampleAnalysisType, type SampleModelId } from "../lib/api";
import { meshPlanForStudy } from "../meshPlan";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { runMeshOperation } from "./meshOperations";
import type { MeshWorkerPayloads } from "./meshProtocol";
import { solveRecorded } from "./recordedSolve";

vi.stubGlobal("Worker", class {});
vi.mock("./meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: MeshWorkerPayloads["meshStepFile"]) => runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk),
  cancelMeshWork: () => {}
}));

type Solved = { summary: ResultSummary; study: Study };

const solved = new Map<string, Promise<Solved>>();

function solveSample(sample: SampleModelId, analysisType: SampleAnalysisType, preset: MeshQuality = "coarse"): Promise<Solved> {
  const key = `${sample} ${analysisType} ${preset}`;
  if (!solved.has(key)) solved.set(key, openMeshAndSolve(sample, analysisType, preset));
  return solved.get(key)!;
}

async function openMeshAndSolve(sample: SampleModelId, analysisType: SampleAnalysisType, preset: MeshQuality): Promise<Solved> {
  const { project, displayModel } = await loadSampleProject(sample, analysisType);
  const { study } = await generateMesh(project.studies[0]!.id, preset, project.studies[0]!, displayModel);
  const outcome = await solveRecorded({ study, displayModel, runId: `run-${sample}-${analysisType}` }, {});
  if (!outcome.ok) throw new Error(outcome.reason);
  return { study, summary: outcome.result.summary as ResultSummary };
}

const structural = async (...sample: Parameters<typeof solveSample>) => {
  const { summary } = await solveSample(...sample);
  if (!isStructuralResultSummary(summary)) throw new Error("Expected stresses and displacements.");
  return summary;
};

const modes = async (...sample: Parameters<typeof solveSample>) => {
  const { summary } = await solveSample(...sample);
  if (!isModalResultSummary(summary)) throw new Error("Expected natural frequencies.");
  return summary.modes.map((mode) => mode.frequencyHz);
};

const isWithin = (percent: number, actual: number, expected: number) => expect(Math.abs(actual / expected - 1) * 100, `${actual} against ${expected}`).toBeLessThan(percent);

/** A bar bent across its `depth`, in metres. */
function bar(sample: BlockSampleId, materialId: string) {
  const sides = Object.values(BLOCK_SAMPLE_DIMENSIONS[sample]).filter((value): value is number => typeof value === "number").map((value) => value / 1000).sort((a, b) => b - a);
  const [length, width, depth] = sides as [number, number, number];
  const material = materialCatalog([]).find((candidate) => candidate.id === materialId)!;
  const inertia = (width * depth ** 3) / 12;
  return {
    length,
    material,
    bendingStiffness: material.youngsModulus * inertia,
    /** Deflection in mm under a force at `at` metres from the held end, with the shear part of a rectangular section. */
    deflectionMm: (newtons: number, at: number) => 1000 * (
      (newtons * at ** 2 * (3 * length - at)) / (6 * material.youngsModulus * inertia)
      + (1.2 * newtons * at * 2 * (1 + material.poissonRatio)) / (material.youngsModulus * width * depth)
    ),
    /** Euler–Bernoulli bending frequency of a bar held at one end; `root` is 1.8751 for the first and 4.6941 for the second. */
    frequencyHz: (root: number) => (root ** 2 / (2 * Math.PI * length ** 2)) * Math.sqrt((material.youngsModulus * inertia) / (material.density * width * depth))
  };
}

const ALUMINUM = "mat-aluminum-6061";
const ACRYLIC = "mat-acrylic";
const offered = STUDY_ANALYSIS_TYPES.flatMap((analysisType) => sampleStudiesFor(analysisType).map((option) => [option.id, analysisType] as const));

describe("the samples on offer", { timeout: 120_000 }, () => {
  test("cover every analysis type", () => {
    for (const analysisType of STUDY_ANALYSIS_TYPES) expect(sampleStudiesFor(analysisType).length, analysisType).toBeGreaterThan(0);
  });

  test.each(offered)("%s opens ready for %s and solves", async (sample, analysisType) => {
    const { project } = await loadSampleProject(sample, analysisType);
    const study = project.studies[0]!;
    expect(study.type).toBe(analysisType);
    expect(StudySchema.safeParse(study).success).toBe(true);
    expect(validateStudy(study)).toEqual([]);
    // Nothing is shown as meshed or solved before it is.
    expect(study.meshSettings.summary).toBeUndefined();
    expect(study.runs).toEqual([]);

    const { summary } = await solveSample(sample, analysisType);
    expect(summary.provenance?.resultSource).toBe("computed");
    expect(summary.solveRecord?.mesh?.elementType ?? "Tet10").toBe("Tet10");
  });
});

describe("the bracket", { timeout: 120_000 }, () => {
  test("carries its load with a reserve worth reading", async () => {
    const result = await structural("bracket", "static_stress");
    isWithin(0.1, result.reactionForce, 1_000);
    expect(result.safetyFactor).toBeGreaterThan(3);
    expect(result.safetyFactor).toBeLessThan(10);
  });

  test("has about as many nodes as the Mesh panel says beforehand", async () => {
    const { project, displayModel } = await loadSampleProject("bracket", "static_stress");
    const plan = meshPlanForStudy({ ...project.studies[0]!, meshSettings: { preset: "medium", status: "not_started" } }, displayModel, null);
    const { study } = await solveSample("bracket", "static_stress", "medium");
    isWithin(15, plan!.nodes, study.meshSettings.summary!.nodes);
  });

  test("bends as far on the default mesh as on the ultra-fine one", async () => {
    // Linear elements gave a third less. Quadratic ones give 5% less on the coarse mesh and 1.5% less on this one.
    const medium = await structural("bracket", "static_stress", "medium");
    const ultra = await structural("bracket", "static_stress", "ultra");
    isWithin(2, medium.maxDisplacement, ultra.maxDisplacement);
  });

  test("rings within the swept frequencies, far above slow shaking", async () => {
    const [first, second, third] = await modes("bracket", "modal_analysis");
    const { frequencyResponse, maxDisplacement } = await structural("bracket", "harmonic_response");
    expect(second!).toBeLessThan(frequencyResponse!.maximumHz);
    expect(third!).toBeGreaterThan(frequencyResponse!.maximumHz);
    // The push bends the bracket in its second mode; the first moves across the push.
    isWithin(1, frequencyResponse!.peakFrequencyHz, second!);
    expect(first!).toBeLessThan(second!);

    const [steady] = frequencyResponse!.displacementAmplitudes;
    const slow = frequencyResponse!.displacementAmplitudes[frequencyResponse!.frequenciesHz.findIndex((frequency) => frequency >= 200)]!;
    isWithin(2, slow, steady!);
    expect(maxDisplacement).toBeGreaterThan(10 * steady!);
  });

  test("warms toward the heated top", async () => {
    const { summary } = await solveSample("bracket", "steady_state_thermal");
    if (!isThermalResultSummary(summary)) throw new Error("Expected temperatures.");
    expect(summary.minTemperature).toBeCloseTo(20, 6);
    expect(summary.maxTemperature).toBeGreaterThan(23);
  });
});

describe("the beam with a payload", { timeout: 120_000 }, () => {
  test("sags as a beam loaded where the payload rests, not along its whole length", async () => {
    const beam = bar("plate", ACRYLIC);
    const { study } = await solveSample("plate", "static_stress");
    const weight = Number(study.loads[0]!.parameters.value) * 9.80665;
    const result = await structural("plate", "static_stress");
    isWithin(0.5, result.reactionForce, weight);
    // The payload is 24.4 mm long and centred 142.3 mm from the held end.
    isWithin(4, result.maxDisplacement, beam.deflectionMm(weight, 0.1423));
    // Far from yielding, yet a sag that shows.
    expect(result.safetyFactor).toBeGreaterThan(8);
    expect(result.maxDisplacement).toBeGreaterThan(2);
  });
});

describe("the cantilever", { timeout: 120_000 }, () => {
  const beam = bar("cantilever", ALUMINUM);

  test("bends by FL³/3EI, slowly loaded or steadily", async () => {
    const steady = await structural("cantilever", "static_stress");
    isWithin(2, steady.maxDisplacement, beam.deflectionMm(500, beam.length));
    isWithin(3, (await structural("cantilever", "dynamic_structural")).maxDisplacement, steady.maxDisplacement);
  });

  test("rings in pairs at the bending frequencies of a bar", async () => {
    const [first, twin, second] = await modes("cantilever", "modal_analysis");
    isWithin(2, first!, beam.frequencyHz(1.8751));
    isWithin(0.5, twin!, first!);
    // Shear and rotation, which the formula leaves out, lower the second pair.
    isWithin(10, second!, beam.frequencyHz(4.6941));
  });

  test("swings about 25 times as far at resonance, still below yield", async () => {
    const result = await structural("cantilever", "harmonic_response");
    const sweep = result.frequencyResponse!;
    isWithin(2, sweep.peakFrequencyHz, beam.frequencyHz(1.8751));
    expect(sweep.modeFrequenciesHz.filter((frequency) => frequency < sweep.maximumHz).length).toBeGreaterThanOrEqual(4);
    // 1 / (2 × 2% damping) = 25 on the first mode.
    isWithin(6, Math.max(...sweep.displacementAmplitudes) / sweep.displacementAmplitudes[0]!, 25);
    expect(result.safetyFactor).toBeGreaterThan(2);
  });

  test("warms in a straight line, by heat flux times length over conductivity", async () => {
    const { summary } = await solveSample("cantilever", "steady_state_thermal");
    if (!isThermalResultSummary(summary)) throw new Error("Expected temperatures.");
    expect(summary.maxTemperature).toBeCloseTo(20 + (10_000 * beam.length) / beam.material.thermalConductivity!, 3);
  });
});

describe("the column", { timeout: 120_000 }, () => {
  test("buckles at Euler's load, far below the stress it could carry", async () => {
    const column = bar("column", ALUMINUM);
    const { summary } = await solveSample("column", "linear_buckling");
    if (!isBucklingResultSummary(summary)) throw new Error("Expected buckling loads.");
    const euler = (Math.PI ** 2 * column.bendingStiffness) / (4 * column.length ** 2) / 4_000;
    isWithin(2, summary.modes[0]!.loadFactor, euler);
    const axialStress = (4_000 * summary.modes[0]!.loadFactor) / (0.015 * 0.03);
    expect(axialStress).toBeLessThan(0.1 * column.material.yieldStrength);
  });

  test("swings almost twice as far when it is pushed at once", async () => {
    const column = bar("column", ACRYLIC);
    const result = await structural("column", "dynamic_structural");
    // The first mode carries 97% of the steady bend of a bar pushed at its tip, and overshoots with 2% damping.
    const overshoot = 1 + 0.971 * Math.exp(-Math.PI * 0.02);
    isWithin(3, result.maxDisplacement, overshoot * column.deflectionMm(10, column.length));
    expect(result.safetyFactor).toBeGreaterThan(3);
  });
});
