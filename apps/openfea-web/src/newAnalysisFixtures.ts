import type { BucklingResultSummary, FrequencyResponseSummary, NonlinearSummary, ResultProvenance, StructuralResultSummary } from "@openfea/schema";

/* Result summaries of the buckling, frequency-response and nonlinear static analyses, for tests. */

const provenance = (solver: string): ResultProvenance => ({
  kind: "opencae_core_fea",
  solver,
  coreVersion: "0.2.0",
  solverCpuVersion: "0.2.0",
  runnerVersion: "browser-0.2.0",
  meshSource: "actual_volume_mesh",
  resultSource: "computed",
  units: "mm-N-s-MPa"
});

export const bucklingSummary: BucklingResultSummary = {
  analysisType: "linear_buckling",
  requestedModeCount: 2,
  convergedModeCount: 2,
  modes: [
    { modeIndex: 1, loadFactor: 4.2, scaledResidual: 2e-9, fieldId: "buckling-1" },
    { modeIndex: 2, loadFactor: 9.6, scaledResidual: 4e-9, fieldId: "buckling-2" }
  ],
  reference: { maxStress: 60, maxStressUnits: "MPa", maxDisplacement: 0.2, maxDisplacementUnits: "mm", yieldLoadFactor: 3.5 },
  provenance: provenance("opencae-core-buckling-tet"),
  diagnostics: []
};

const structuralSummary: StructuralResultSummary = {
  maxStress: 200,
  maxStressUnits: "MPa",
  maxDisplacement: 1.2,
  maxDisplacementUnits: "mm",
  safetyFactor: 1,
  reactionForce: 500,
  reactionForceUnits: "N",
  provenance: provenance("opencae-core-nonlinear-tet"),
  diagnostics: []
};

export const nonlinearDetails: NonlinearSummary = {
  loadSteps: 8,
  loadFraction: 1,
  contacts: [{ source: "selection-pin", target: "selection-bore", force: [0, -480, 0], areaInContact: 30, totalArea: 120, maximumPressure: 42, maximumGap: 0.05, slidingFraction: 0.2 }],
  plasticity: { maxPlasticStrain: 0.012, yieldedElements: 14, elementCount: 9_000 }
};

export const nonlinearSummary: StructuralResultSummary = { ...structuralSummary, nonlinear: nonlinearDetails };

/** Two lightly damped resonances, at 120 and 410 Hz, over a sweep that ends at 600 Hz. */
export const frequencyResponse: FrequencyResponseSummary = (() => {
  const modeFrequenciesHz = [120, 410, 900];
  const dampingRatio = 0.02;
  const frequenciesHz = [...new Set([...Array.from({ length: 121 }, (_, index) => index * 5), 119.5, 120.5, 409, 411])].sort((a, b) => a - b);
  const amplitudeAt = (frequency: number) => modeFrequenciesHz.reduce((sum, natural, index) => {
    const ratio = frequency / natural;
    return sum + 0.02 / (index * 6 + 1) / Math.hypot(1 - ratio ** 2, 2 * dampingRatio * ratio);
  }, 0);
  return {
    analysisType: "harmonic_response",
    method: "mode_superposition",
    minimumHz: 0,
    maximumHz: 600,
    dampingRatio,
    frequenciesHz,
    displacementAmplitudes: frequenciesHz.map(amplitudeAt),
    displacementUnits: "mm",
    peakFrequencyHz: 120,
    modeFrequenciesHz
  };
})();

export const harmonicSummary: StructuralResultSummary = { ...structuralSummary, safetyFactor: 1.4, provenance: provenance("opencae-core-harmonic-tet"), frequencyResponse };
