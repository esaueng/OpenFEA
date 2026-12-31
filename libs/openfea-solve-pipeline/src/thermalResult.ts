import {
  createCoreResultField,
  solverSurfaceMeshFromModel,
  solverVolumeWithOwners,
  type CoreResultValidationIssue,
  type CoreThermalSolveProvenance,
  type CoreThermalSolveResult,
  type CoreVolumeResult,
  type OpenFEAModelJson
} from "@openfea/core";
import type { SteadyStateThermalSolveResult } from "@openfea/solver-cpu";

type SolvedHeat = Extract<SteadyStateThermalSolveResult, { ok: true }>;

/**
 * The answer of the conduction solver as a Core result. A value the solver did
 * not give stays missing instead of becoming 0, so that `validateCoreResult`
 * finds it.
 */
export function thermalCoreResult(model: OpenFEAModelJson, { result, diagnostics }: SolvedHeat): CoreThermalSolveResult {
  const { temperature, heatFlux, heatFluxMagnitude, units } = result;
  const surfaceMesh = solverSurfaceMeshFromModel(model);
  const onSurface = { location: "node" as const, surfaceMeshRef: surfaceMesh.id };
  const temperatures = createCoreResultField({
    ...onSurface,
    id: "temperature",
    type: "temperature",
    units: units.temperature,
    values: surfaceMesh.nodeMap.map((node) => temperature[node]!)
  });
  const heatFluxes = createCoreResultField({
    ...onSurface,
    id: "heat-flux",
    type: "heat_flux",
    units: units.heatFlux,
    values: surfaceMesh.nodeMap.map((node) => heatFluxMagnitude[node]!),
    vectors: surfaceMesh.nodeMap.map((node) => [heatFlux[node * 3]!, heatFlux[node * 3 + 1]!, heatFlux[node * 3 + 2]!])
  });
  const { convectionExchange } = diagnostics;
  const provenance: CoreThermalSolveProvenance = {
    kind: "opencae_core_fea",
    solver: "opencae-core-steady-thermal",
    resultSource: "computed",
    meshSource: model.meshProvenance?.meshSource === "structured_block_core" ? "structured_block_core" : "actual_volume_mesh",
    units: model.coordinateSystem?.solverUnits ?? "m-N-s-Pa"
  };
  const volume = thermalVolume(model, result);
  return {
    analysisType: "steady_state_thermal",
    summary: {
      analysisType: "steady_state_thermal",
      minTemperature: temperatures.min,
      maxTemperature: temperatures.max,
      temperatureUnits: units.temperature,
      maxHeatFlux: heatFluxes.max,
      heatFluxUnits: units.heatFlux,
      appliedHeat: diagnostics.appliedSurfaceHeatW,
      generatedHeat: diagnostics.generatedHeatW,
      reactionHeat: diagnostics.reactionHeatW,
      ...(convectionExchange ? { convectedHeat: { gained: convectionExchange.gainedW, lost: convectionExchange.lostW, share: convectionExchange.share } } : {}),
      heatRateUnits: units.heatRate,
      energyBalanceRelativeError: diagnostics.energyBalanceRelativeError,
      provenance
    },
    fields: [temperatures, heatFluxes],
    surfaceMesh,
    ...(volume ? { volume } : {}),
    nodalTemperatures: temperature,
    diagnostics: [diagnostics],
    provenance
  };
}

/**
 * What is wrong with the heat flux as the solver gave it. The result only takes
 * over what it shows, so a value that is off elsewhere is gone from it.
 */
export function heatFluxIssues({ temperature, heatFlux, heatFluxMagnitude }: SolvedHeat["result"]): CoreResultValidationIssue[] {
  const issues: CoreResultValidationIssue[] = [];
  if (heatFlux.length !== temperature.length * 3 || heatFluxMagnitude.length !== temperature.length) {
    issues.push({ code: "nodal-heat-flux-length-mismatch", message: "Thermal results must have one heat flux per node of the model.", path: "heatFlux" });
  }
  if (!heatFlux.every(Number.isFinite) || !heatFluxMagnitude.every(Number.isFinite)) {
    issues.push({ code: "non-finite-nodal-heat-flux", message: "The heat flux must be finite at every node of the model.", path: "heatFlux" });
  }
  return issues;
}

function thermalVolume(model: OpenFEAModelJson, { temperature, heatFluxMagnitude, units }: SolvedHeat["result"]): CoreVolumeResult | undefined {
  const volume = solverVolumeWithOwners(model);
  if (!volume) return undefined;
  const inside = (values: Float64Array) => Float32Array.from(volume.nodeMap, (node) => values[node]!);
  return {
    mesh: volume.volumeMesh,
    states: [{
      fields: [
        { type: "temperature", units: units.temperature, values: inside(temperature) },
        { type: "heat_flux", units: units.heatFlux, values: inside(heatFluxMagnitude) }
      ]
    }]
  };
}
