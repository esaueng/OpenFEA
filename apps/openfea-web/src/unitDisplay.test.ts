import { describe, expect, test } from "vitest";
import type { ThermalResultSummary } from "@openfea/schema";
import { KG_PER_M3_PER_LB_PER_IN3, defaultSolverMethodForStudy, displayUnitText, densityForUnits, displayModelForUnits, formatDensity, formatDisplayNumber, formatForce, formatLength, formatMass, formatMaterialStress, formatResultMetric, formatResultNumber, formatResultProvenanceLabel, solverRunnerLabelForResult, formatStress, formatUnitSystemLabel, formatVolume, loadValueForUnits, massForUnits, resultFieldForUnits, resultSummaryForUnits, resultValueForUnits, resultValueFromDisplayUnits, storedLoadValue, volumeForUnits } from "./unitDisplay";

describe("unit display formatting", () => {
  test("uses one canonical solver method for each study type", () => {
    expect(defaultSolverMethodForStudy({ type: "static_stress" })).toBe("sparse_static");
    expect(defaultSolverMethodForStudy({ type: "dynamic_structural" })).toBe("mdof_dynamic");
    expect(defaultSolverMethodForStudy({ type: "modal_analysis" })).toBe("block_shift_invert_modal");
    expect(defaultSolverMethodForStudy({ type: "steady_state_thermal" })).toBe("sparse_steady_thermal");
  });

  test("formats solver metrics with adaptive precision", () => {
    // Every readout — panel, report, unitless scalar — goes through one
    // formatter whose precision follows magnitude, so nothing rounds twice.
    expect(formatResultMetric(24.830578943767595, "°C")).toBe("24.83 °C");
    expect(formatResultMetric(19207.968569501394, "W/m²")).toBe("19,208 W/m²");
    expect(formatResultMetric(5.955570096632689e-9, "%")).toBe("5.956e-9 %");
    expect(formatResultNumber(151.10482851265246)).toBe("151.1");
    expect(formatResultNumber(1.8)).toBe("1.8");
    expect(formatResultMetric(1, undefined)).toBe("Unit missing");
  });

  test("labels project unit systems for the workspace footer", () => {
    expect(formatUnitSystemLabel("SI")).toBe("Metric · mm");
    expect(formatUnitSystemLabel("US")).toBe("Imperial · in");
  });

  test("formats SI base values as imperial display values", () => {
    expect(formatLength(25.4, "mm", "US")).toBe("1 in");
    expect(formatStress(142, "MPa", "US")).toBe("20.6 ksi");
    expect(formatForce(500, "N", "US")).toBe("112.4 lbf");
    expect(formatVolume(41_280, "mm^3", "US")).toBe("2.519 in^3");
    expect(formatMass(111, "g", "US")).toBe("0.245 lb");
    expect(formatDensity(2700, "kg/m^3", "US")).toBe("0.09754 lb/in^3");
    expect(formatMaterialStress(68_900_000_000, "US")).toBe("9,993.1 ksi");
    expect(loadValueForUnits(6.894757293168361, "kPa", "US")).toEqual({ value: 1, units: "psi" });
    expect(loadValueForUnits(0.45359237, "kg", "US")).toEqual({ value: 1, units: "lb" });
  });

  test("reads density back in the same unit the material editor asks for", () => {
    // The reported defect: the custom-material editor took density in lb/in^3 while
    // the preview row beside it rendered lb/ft^3. Both conversions were individually
    // correct and 1728x apart, so typing steel as 0.284 echoed back 490.
    const steelKgPerM3 = 7850;
    const shown = formatDensity(steelKgPerM3, "kg/m^3", "US");
    expect(shown).toContain("lb/in^3");
    expect(shown).not.toContain("lb/ft^3");
    // The editor converts with this same exported constant (SimulationWorkflow's
    // densityForEditor/densityFromEditor). Pinning the display path to it is what
    // stops the two sides drifting apart again.
    expect(densityForUnits(steelKgPerM3, "kg/m^3", "US").value).toBeCloseTo(steelKgPerM3 / KG_PER_M3_PER_LB_PER_IN3, 12);
    expect(densityForUnits(steelKgPerM3, "kg/m^3", "US").value).toBeCloseTo(0.2836, 4);
  });

  test("keeps the gravity card's mass = density x volume identity readable", () => {
    // Payload volume, density and calculated mass render as adjacent rows. Under
    // lb/ft^3 the arithmetic a user checks by eye was off by exactly 1728.
    const volumeM3 = 0.0000682;
    const densityKgPerM3 = 2700;
    const volume = volumeForUnits(volumeM3, "m^3", "US");
    const density = densityForUnits(densityKgPerM3, "kg/m^3", "US");
    const mass = massForUnits(volumeM3 * densityKgPerM3, "kg", "US");
    expect(volume.units).toBe("in^3");
    expect(density.units).toBe("lb/in^3");
    expect(mass.units).toBe("lb");
    expect(density.value * volume.value).toBeCloseTo(mass.value, 6);
  });

  test("keeps distinct materials distinguishable in US density", () => {
    // In lb/in^3 the whole catalogue sits in formatDisplayNumber's fixed-decimal
    // band, where 1180 and 1200 kg/m^3 would both render "0.043".
    const carbonNylon = formatDensity(1180, "kg/m^3", "US");
    const polycarbonate = formatDensity(1200, "kg/m^3", "US");
    expect(carbonNylon).not.toBe(polycarbonate);
    // A light foam must not collapse to a one-significant-figure floor value.
    expect(formatDensity(30, "kg/m^3", "US")).toBe("0.001084 lb/in^3");
    // SI readings are unchanged: at and above magnitude 10 the shared formatter still owns it.
    expect(formatDensity(7850, "kg/m^3", "SI")).toBe("7,850 kg/m^3");
    expect(formatDensity(1180, "kg/m^3", "SI")).toBe("1,180 kg/m^3");
  });

  test("formats small payload volumes without rounding to zero", () => {
    expect(formatVolume(0.0000682, "m^3", "SI")).toBe("68.2 cm^3");
    expect(formatVolume(0.0000682, "m^3", "US")).toBe("4.162 in^3");
  });

  test("adapts display precision so a nonzero quantity never prints as zero", () => {
    // The reported defect: a 0.001 mm deflection is 0.00003937 in, and a fixed
    // three-decimal rendering printed the imperial summary as "0 in".
    expect(formatLength(0.001, "mm", "US")).toBe("0.00003937 in");
    expect(formatLength(0.001, "mm", "SI")).toBe("0.001 mm");
    // Below the significant-figure floor, exponent notation beats a run of
    // leading zeros — but the value is still not zero.
    expect(formatDisplayNumber(5.955570096632689e-9)).toBe("5.956e-9");
    expect(formatDisplayNumber(0)).toBe("0");
    expect(formatDisplayNumber(Number.NaN)).toBe("NaN");
  });

  test("keeps fixed-decimal rendering unchanged above the small-magnitude floor", () => {
    // Everything at ordinary engineering magnitudes must format exactly as it
    // did before precision became adaptive.
    expect(formatDisplayNumber(9993.100129611415)).toBe("9,993.1");
    expect(formatDisplayNumber(151.10482851265246)).toBe("151.1");
    expect(formatDisplayNumber(20.59535875768971)).toBe("20.6");
    expect(formatDisplayNumber(2.519060156230549)).toBe("2.519");
    expect(formatDisplayNumber(0.123456)).toBe("0.123");
  });

  test("never drops below three significant digits", () => {
    // The 2026-09 review defect: a 0.00143 mm peak displacement rendered as
    // "0.001 mm" beside a legend and a peak row that both read 0.00143.
    expect(formatDisplayNumber(0.00143293)).toBe("0.001433");
    expect(formatDisplayNumber(0.0012345)).toBe("0.001235");
    expect(formatDisplayNumber(0.0143)).toBe("0.0143");
    expect(formatDisplayNumber(0.000958168)).toBe("0.0009582");
  });

  test("converts result summaries without rounding the converted magnitudes", () => {
    // Rounding belongs at the string boundary. A summary that rounds here
    // destroys small imperial displacements before anything can format them.
    const summary = resultSummaryForUnits({
      maxStress: 142,
      maxStressUnits: "MPa",
      maxDisplacement: 0.001,
      maxDisplacementUnits: "mm",
      safetyFactor: 1.8,
      reactionForce: 500,
      reactionForceUnits: "N"
    }, "US");

    expect(summary.maxDisplacement).toBeCloseTo(0.001 / 25.4, 12);
    expect(summary.maxDisplacement).not.toBe(0);
    expect(formatResultMetric(summary.maxDisplacement, summary.maxDisplacementUnits)).toBe("0.00003937 in");
  });

  test("keeps a converged thermal energy balance error visible in the report", () => {
    // reportData prints `energyBalanceRelativeError * 100`; pre-rounding turned
    // a converged 1e-6 balance into "0 %".
    expect(formatResultMetric(1e-6 * 100, "%")).toBe("0.0001 %");
    expect(formatResultMetric(5.955570096632689e-9 * 100, "%")).toBe("5.956e-7 %");
  });

  test("converts result summaries and fields without changing safety factors", () => {
    const summary = resultSummaryForUnits({
      maxStress: 142,
      maxStressUnits: "MPa",
      maxDisplacement: 0.184,
      maxDisplacementUnits: "mm",
      safetyFactor: 1.8,
      reactionForce: 500,
      reactionForceUnits: "N",
      transient: {
        analysisType: "dynamic_structural",
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.005,
        outputInterval: 0.01,
        frameCount: 11,
        peakDisplacementTimeSeconds: 0.08,
        peakDisplacement: 0.184,
        peakReactionForce: 1000
      }
    }, "US");

    expect(summary.maxStressUnits).toBe("ksi");
    expect(summary.maxDisplacementUnits).toBe("in");
    expect(summary.safetyFactor).toBe(1.8);
    expect(summary.reactionForceUnits).toBe("lbf");
    // transient.peakDisplacement shares maxDisplacementUnits, so it must
    // convert alongside it — a mm value labeled "in" is a silent 25x error.
    expect(summary.transient?.peakDisplacement).toBe(summary.maxDisplacement);
    // The same holds for the largest force at the supports, twice the last one here.
    expect(summary.transient?.peakReactionForce).toBeCloseTo(2 * summary.reactionForce, 9);

    const field = resultFieldForUnits({
      id: "field-displacement",
      runId: "run",
      type: "displacement",
      location: "node",
      values: [0, 0.254],
      min: 0,
      max: 0.254,
      units: "mm"
    }, "US");

    expect(field.units).toBe("in");
    expect(field.max).toBeCloseTo(0.01);
  });

  test("converts result field data without display rounding (micro-displacement fields keep full precision)", () => {
    // Field values and vectors feed the result render; a stiff part deflecting
    // ~1 µm must not quantize onto a 0.001 mm grid (that crumples the deformed
    // shape once the deformation auto-scale amplifies the steps).
    const field = resultFieldForUnits({
      id: "field-displacement",
      runId: "run",
      type: "displacement",
      location: "node",
      values: [0.0004, 0.0014],
      min: 0.0004,
      max: 0.0014,
      units: "mm",
      vectors: [[0.0004, 0, 0], [0.001, 0, 0.001]]
    }, "SI");

    expect(field.values).toEqual([0.0004, 0.0014]);
    expect(field.min).toBe(0.0004);
    expect(field.max).toBe(0.0014);
    expect(field.vectors).toEqual([[0.0004, 0, 0], [0.001, 0, 0.001]]);
  });

  test("round-trips manual result clamps through display units without changing the physical range", () => {
    const stressField = { type: "stress" as const, units: "MPa" };
    const imperial = resultValueForUnits(stressField, 142, "US");
    expect(imperial.units).toBe("ksi");
    expect(resultValueFromDisplayUnits(stressField, imperial.value, "US")).toBeCloseTo(142, 12);

    const motionField = { type: "velocity" as const, units: "mm/s" };
    const inchesPerSecond = resultValueForUnits(motionField, 25.4, "US");
    expect(inchesPerSecond).toEqual({ value: 1, units: "in/s" });
    expect(resultValueFromDisplayUnits(motionField, 1, "US")).toBeCloseTo(25.4, 12);

    const celsiusField = { type: "temperature" as const, units: "°C" };
    expect(resultValueForUnits(celsiusField, 20, "US")).toEqual({ value: 68, units: "°F" });
    expect(resultValueFromDisplayUnits(celsiusField, 68, "US")).toBeCloseTo(20, 12);

    const fahrenheitField = { type: "temperature" as const, units: "°F" };
    expect(resultValueForUnits(fahrenheitField, 68, "SI")).toEqual({ value: 20, units: "°C" });
    expect(resultValueFromDisplayUnits(fahrenheitField, 20, "SI")).toBeCloseTo(68, 12);
  });

  test("converts raw stress tensors with the scalar field without rounding", () => {
    const field = resultFieldForUnits({
      id: "stress",
      runId: "run",
      type: "stress",
      component: "von_mises",
      location: "node",
      values: [100],
      tensorValues: [100, -25, 0, 12.5, 0, 0],
      min: 100,
      max: 100,
      units: "MPa"
    }, "US");
    expect(field.units).toBe("ksi");
    expect(field.tensorValues?.[0]).toBeCloseTo(14.5037738, 6);
    expect(field.tensorValues?.[1]).toBeCloseTo(-3.62594345, 6);
  });

  test("formats result provenance labels with Core FEA and preview separated", () => {
    expect(formatResultProvenanceLabel({ kind: "opencae_core_fea", solver: "opencae-core-cloud", solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" })).toBe("OpenCAE Core Cloud");
    expect(formatResultProvenanceLabel({ kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" })).toBe("OpenFEA Core Local");
    expect(formatResultProvenanceLabel({ kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", solverVersion: "0.1.0", meshSource: "structured_block_core", resultSource: "computed", units: "mm-N-s-MPa" })).toBe("OpenFEA Core Local");
    expect(formatResultProvenanceLabel({ kind: "opencae_core_fea", solver: ["cloudflare-fea", "calculix"].join("-"), solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" })).toBe("Legacy backend result");
    expect(formatResultProvenanceLabel({ kind: "local_estimate", solver: "opencae-core-preview-sdof", solverVersion: "0.1.0", meshSource: "structured_block_proxy", resultSource: "computed_preview", units: "mm-N-s-MPa" })).toBe("OpenFEA Core Preview (coarse block proxy)");
    expect(formatResultProvenanceLabel({ kind: "local_estimate", solver: "openfea-local-dynamic-newmark", solverVersion: "0.1.0", meshSource: "mock", resultSource: "generated", units: "mm-N-s-MPa" })).toBe("Estimate (not FEA)");
    expect(formatResultProvenanceLabel({ kind: "analytical_benchmark", solver: "openfea-euler-bernoulli", solverVersion: "0.1.0", meshSource: "structured_block", resultSource: "generated", units: "mm-N-s-MPa" })).toBe("Analytical benchmark");
    expect(formatResultProvenanceLabel({ kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", runnerVersion: "browser-0.2.0", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa", importedFromFile: true })).toBe("OpenFEA Core Local (according to a project file, not confirmed by a new run)");
    expect(formatResultProvenanceLabel({ kind: "local_estimate", solver: "imported-project", meshSource: "unknown", resultSource: "generated", units: "mm-N-s-MPa" })).toBe("Project file, solver not recorded");
    expect(formatResultProvenanceLabel(undefined)).toBe("Unknown result source");
  });

  test("names no runner for a result whose file does not say what computed it", () => {
    expect(solverRunnerLabelForResult({ kind: "local_estimate", solver: "imported-project", meshSource: "unknown", resultSource: "generated", units: "mm-N-s-MPa" })).toBe("--");
  });

  test("converts display model dimensions", () => {
    const displayModel = displayModelForUnits({
      id: "model",
      name: "model",
      bodyCount: 1,
      dimensions: { x: 25.4, y: 50.8, z: 76.2, units: "mm" },
      faces: []
    }, "US");

    const inches = (value: number) => expect.closeTo(value, 12) as number;
    expect(displayModel.dimensions).toEqual({ x: inches(1), y: inches(2), z: inches(3), units: "in" });
  });
});

describe("displayUnitText", () => {
  test("turns ASCII caret exponents into superscripts for the screen", () => {
    expect(displayUnitText("41,280 mm^3")).toBe("41,280 mm³");
    expect(displayUnitText("2,700 kg/m^3")).toBe("2,700 kg/m³");
    expect(displayUnitText("1.2 W/m^2")).toBe("1.2 W/m²");
    expect(displayUnitText("9.81 m s^-2")).toBe("9.81 m s⁻²");
  });

  test("leaves text without carets, including exponent notation, untouched", () => {
    expect(displayUnitText("6.585e+8")).toBe("6.585e+8");
    expect(displayUnitText("Static Stress")).toBe("Static Stress");
  });
});

describe("heat quantities", () => {
  const BTU_PER_HOUR_FT2 = 3.1545907;

  test("a US project reads heat flux in the unit its legend names", () => {
    // Regression: the legend said BTU/(h·ft²) while the values stayed in W/m²,
    // so the number was 3.15 times too large for the unit beside it.
    const field = { id: "f", runId: "r", type: "heat_flux" as const, location: "node" as const, values: [0, 1000], min: 0, max: 1000, units: "W/m^2", vectors: [[0, 0, 0], [1000, 0, 0]] as [number, number, number][] };
    const shown = resultFieldForUnits(field, "US");
    expect(shown.units).toBe("BTU/(h·ft²)");
    expect(shown.max).toBeCloseTo(1000 / BTU_PER_HOUR_FT2, 3);
    expect(shown.vectors?.[1]?.[0]).toBeCloseTo(shown.max, 9);
    expect(resultFieldForUnits(field, "SI")).toMatchObject({ units: "W/m²", max: 1000 });
    expect(resultValueFromDisplayUnits(field, shown.max, "US")).toBeCloseTo(1000, 6);
  });

  test("a result from a mesh in millimetres reads in W/m²", () => {
    expect(resultValueForUnits({ type: "heat_flux", units: "W/mm^2" }, 0.01, "SI")).toEqual({ value: 10_000, units: "W/m²" });
    expect(resultValueForUnits({ type: "heat_flux", units: "W/mm^2" }, 0.01, "US").value).toBeCloseTo(10_000 / BTU_PER_HOUR_FT2, 2);
  });

  test("heat loads convert both ways", () => {
    const flux = loadValueForUnits(10_000, "W/m²", "US");
    expect(flux).toMatchObject({ units: "BTU/(h·ft²)" });
    expect(flux.value).toBeCloseTo(3169.98, 1);
    expect(loadValueForUnits(flux.value, flux.units, "SI").value).toBeCloseTo(10_000, 6);
    const generation = loadValueForUnits(1e6, "W/m³", "US");
    expect(generation).toMatchObject({ units: "BTU/(h·ft³)" });
    expect(generation.value).toBeCloseTo(96_621.1, 0);
    expect(loadValueForUnits(generation.value, generation.units, "SI").value).toBeCloseTo(1e6, 3);
  });

  test("loads stored in a unit older files used read in the project's unit", () => {
    // Regression: 1 MPa was listed as "1 MPa" and opened in the edit form as 1 kPa.
    expect(loadValueForUnits(1, "MPa", "SI")).toEqual({ value: 1000, units: "kPa" });
    expect(loadValueForUnits(1, "MPa", "US").value).toBeCloseTo(145.038, 2);
    expect(storedLoadValue(1, "MPa")).toBe(1000);
    expect(storedLoadValue(2, "N/mm^3")).toBe(2e9);
    expect(storedLoadValue(5, undefined)).toBe(5);
  });

  test("the thermal summary converts its peak flux with its temperatures", () => {
    const summary = {
      analysisType: "steady_state_thermal" as const, minTemperature: 0, maxTemperature: 100, temperatureUnits: "°C" as const, maxHeatFlux: 1000, heatFluxUnits: "W/m^2",
      appliedHeat: 1, generatedHeat: 0, reactionHeat: -1, heatRateUnits: "W" as const, energyBalanceRelativeError: 0
    };
    const shown = resultSummaryForUnits(summary as unknown as ThermalResultSummary, "US");
    expect(shown).toMatchObject({ minTemperature: 32, maxTemperature: 212, temperatureUnits: "°F", heatFluxUnits: "BTU/(h·ft²)" });
    expect(shown.maxHeatFlux).toBeCloseTo(316.998, 2);
  });
});
