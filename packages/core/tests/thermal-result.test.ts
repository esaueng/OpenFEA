import { describe, expect, test } from "vitest";
import {
  createCoreResultField,
  solverSurfaceMeshFromModel,
  solverVolumeWithOwners,
  validateCoreResult,
  type CoreThermalSolveProvenance,
  type CoreThermalSolveResult
} from "../src";
import { createSingleTetModel } from "./fixtures";

const provenance: CoreThermalSolveProvenance = {
  kind: "opencae_core_fea",
  solver: "opencae-core-steady-thermal",
  resultSource: "computed",
  meshSource: "actual_volume_mesh",
  units: "m-N-s-Pa"
};

/** One tetrahedron with 20 to 50 °C at its nodes. */
function thermalResult(change: (result: CoreThermalSolveResult) => void = () => {}): CoreThermalSolveResult {
  const model = createSingleTetModel();
  const surfaceMesh = solverSurfaceMeshFromModel(model);
  const { volumeMesh, nodeMap } = solverVolumeWithOwners(model)!;
  const temperatures = [20, 30, 40, 50];
  const onSurface = { location: "node" as const, surfaceMeshRef: surfaceMesh.id };
  const result: CoreThermalSolveResult = {
    analysisType: "steady_state_thermal",
    summary: {
      analysisType: "steady_state_thermal",
      minTemperature: 20, maxTemperature: 50, temperatureUnits: "°C",
      maxHeatFlux: 400, heatFluxUnits: "W/m^2",
      appliedHeat: 3, generatedHeat: 0, reactionHeat: -2, heatRateUnits: "W",
      convectedHeat: { gained: 0, lost: 1, share: 1 },
      energyBalanceRelativeError: 0,
      provenance: { ...provenance }
    },
    fields: [
      createCoreResultField({ ...onSurface, id: "temperature", type: "temperature", units: "°C", values: surfaceMesh.nodeMap.map((node) => temperatures[node]) }),
      createCoreResultField({ ...onSurface, id: "heat-flux", type: "heat_flux", units: "W/m^2", values: [400, 400, 400, 400], vectors: surfaceMesh.nodeMap.map(() => [400, 0, 0]) })
    ],
    surfaceMesh,
    volume: { mesh: volumeMesh, states: [{ fields: [{ type: "temperature", units: "°C", values: Float32Array.from(nodeMap, (node) => temperatures[node]) }] }] },
    nodalTemperatures: Float64Array.from(temperatures),
    diagnostics: [],
    provenance: { ...provenance }
  };
  change(result);
  return result;
}

const codes = (change?: (result: CoreThermalSolveResult) => void) => [...new Set(validateCoreResult(thermalResult(change)).errors.map(({ code }) => code))];

describe("validation of a heat result", () => {
  test("accepts one in either unit system of the model", () => {
    expect(validateCoreResult(thermalResult())).toEqual({ ok: true, errors: [], warnings: [] });
    expect(codes((result) => {
      result.provenance.units = result.summary.provenance.units = "mm-N-s-MPa";
      result.summary.heatFluxUnits = "W/mm^2";
      delete result.summary.convectedHeat;
      delete result.volume;
    })).toEqual([]);
  });

  test("rejects a temperature or heat flux that is not a number", () => {
    // The extent of a field ignores such values: one without any number reads 0 to 0.
    expect(codes((result) => { result.fields[0] = createCoreResultField({ ...result.fields[0], values: [NaN, NaN, NaN, NaN] }); })).toEqual(["non-finite-field-value"]);
    expect(codes((result) => { result.fields[1].values[2] = Number.POSITIVE_INFINITY; })).toEqual(["non-finite-field-value"]);
    expect(codes((result) => { result.fields[1].vectors![0] = [0, NaN, 0]; })).toEqual(["non-finite-field-vector"]);
    expect(codes((result) => { result.volume!.states[0].fields[0].values[1] = NaN; })).toEqual(["non-finite-volume-field"]);
    expect(codes((result) => { (result.nodalTemperatures as Float64Array)[3] = NaN; })).toEqual(["non-finite-nodal-temperature"]);
  });

  test.each(["minTemperature", "maxTemperature", "maxHeatFlux", "appliedHeat", "generatedHeat", "reactionHeat", "energyBalanceRelativeError"] as const)("rejects a summary without a finite %s", (figure) => {
    const { errors } = validateCoreResult(thermalResult((result) => { result.summary[figure] = NaN; }));
    expect(errors).toEqual([expect.objectContaining({ code: "non-finite-summary", path: `summary.${figure}` })]);
  });

  test("rejects a summary that contradicts itself or lost its units", () => {
    const { errors } = validateCoreResult(thermalResult((result) => { result.summary.convectedHeat!.lost = NaN; }));
    expect(errors).toEqual([expect.objectContaining({ code: "non-finite-summary", path: "summary.convectedHeat.lost" })]);
    expect(codes((result) => { result.summary.minTemperature = 60; })).toEqual(["invalid-thermal-summary"]);
    expect(codes((result) => { result.summary.temperatureUnits = "K" as "°C"; })).toEqual(["missing-summary-units"]);
  });

  test("rejects fields that are missing or do not fit the mesh", () => {
    expect(codes((result) => { result.fields.pop(); })).toEqual(["missing-required-result-field"]);
    expect(codes((result) => { result.fields[0].values.pop(); })).toEqual(["surface-field-length-mismatch"]);
    expect(codes((result) => { result.nodalTemperatures = Float64Array.of(20, 30, 40, 50, 50); })).toEqual(["nodal-temperature-length-mismatch"]);
    expect(codes((result) => { delete result.surfaceMesh; })).toContain("missing-surface-mesh");
  });

  test("rejects the origin of any other solver, and heat provenance on any other result", () => {
    expect(codes((result) => { result.provenance = { ...provenance, solver: "opencae-core-sparse-tet" as "opencae-core-steady-thermal" }; })).toEqual(["invalid-provenance"]);
    expect(codes((result) => { result.summary.provenance = { ...provenance, resultSource: "computed_preview" as "computed" }; })).toEqual(["invalid-provenance"]);
    expect(codes((result) => { result.provenance = { ...provenance, units: "ft-lbf-s" as "m-N-s-Pa" }; })).toEqual(["invalid-provenance-units"]);
    const relabeled = { ...thermalResult(), analysisType: "static_stress" } as unknown as Parameters<typeof validateCoreResult>[0];
    expect(validateCoreResult(relabeled).errors.map(({ code, path }) => `${code} ${path}`)).toEqual(expect.arrayContaining(["invalid-provenance provenance.solver", "invalid-provenance-units provenance.units"]));
  });
});
