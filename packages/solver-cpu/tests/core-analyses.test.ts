import { MAX_MODE_COUNT, normalizeModelJson, validateCoreResult, type OpenFEAModelJson } from "@openfea/core";
import { describe, expect, test } from "vitest";
import { solveCoreBuckling, solveCoreHarmonic, solveCoreModal, solveCoreNonlinear, solveCoreStatic } from "../src";
import { prepareStructuralSystem } from "../src/structural-system";
import { assembly, barModel, type BarOptions } from "./bar-model";

/** A clamped bar with a force on its free end, as one static step. */
function loadedBar(totalForce: [number, number, number], change: Partial<BarOptions> = {}): OpenFEAModelJson {
  return {
    ...barModel({ size: [100, 10, 6], cells: [10, 1, 1], ...change }),
    loads: [{ name: "end", type: "surfaceForce", surfaceSet: "right", totalForce }],
    steps: [{ name: "case", type: "staticLinear", boundaryConditions: ["clamp"], loads: ["end"] }]
  };
}

/** The same model in metres and pascals. */
function inMetres(model: OpenFEAModelJson): OpenFEAModelJson {
  return {
    ...model,
    nodes: { coordinates: Array.from(model.nodes.coordinates, (value) => value / 1000) },
    materials: model.materials.map((material) => ({ ...material, youngModulus: material.youngModulus * 1e6, yieldStrength: material.yieldStrength! * 1e6, density: material.density! * 1e12, ...(material.hardening ? { hardening: material.hardening.map(([strain, stress]) => [strain, stress * 1e6] as [number, number]) } : {}) })),
    coordinateSystem: { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" }
  };
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  if (!outcome.ok) throw new Error(JSON.stringify((outcome as { error?: unknown }).error));
  return outcome as Extract<T, { ok: true }>;
}

describe("buckling results", () => {
  test("name the load factors, and the factor at which the part yields first", () => {
    const model = loadedBar([-1_000, 0, 0]);
    const { result } = ok(solveCoreBuckling(model, { modeCount: 3 }));
    const reference = ok(solveCoreStatic(model)).result.summary;
    expect(result.summary.modes).toHaveLength(3);
    expect(result.fields.map((field) => [field.type, field.modeIndex, field.loadFactor])).toEqual(result.summary.modes.map((mode) => ["mode_shape", mode.modeIndex, mode.loadFactor]));
    for (const field of result.fields) expect(field.max).toBeCloseTo(1, 12);
    expect(result.summary.reference.maxStress).toBeCloseTo(reference.maxStress, 10);
    expect(result.summary.reference.yieldLoadFactor).toBeCloseTo(250 / reference.maxStress, 10);
    expect(result.provenance.solver).toBe("opencae-core-buckling-tet");
  });

  test("do not depend on the unit system of the model", () => {
    const model = loadedBar([-1_000, 0, 0]);
    const inMillimetres = ok(solveCoreBuckling(model, { modeCount: 1 })).result.summary;
    const metres = ok(solveCoreBuckling(inMetres(model), { modeCount: 1 })).result.summary;
    expect(metres.modes[0].loadFactor / inMillimetres.modes[0].loadFactor).toBeCloseTo(1, 8);
    expect(metres.reference.maxStress / inMillimetres.reference.maxStress).toBeCloseTo(1, 8);
    expect(metres.reference.maxDisplacement / inMillimetres.reference.maxDisplacement).toBeCloseTo(1, 8);
  });

  test("a load that cannot buckle the part gives no modes and says so", () => {
    const { result } = ok(solveCoreBuckling(loadedBar([1_000, 0, 0], { poissonRatio: 0 }), { modeCount: 2 }));
    expect(result.summary).toMatchObject({ convergedModeCount: 0, modes: [], warning: expect.stringContaining("does not buckle") });
  });
});

describe("frequency response results", () => {
  const sweep = { minimumHz: 0, maximumHz: 800, pointCount: 21, dampingRatio: 0.02 };

  test("report amplitudes at the resonance on the solver surface", () => {
    const { result, diagnostics } = ok(solveCoreHarmonic(loadedBar([0, 0, 10]), sweep));
    const response = result.summary.frequencyResponse!;
    expect(result.analysisType).toBe("harmonic_response");
    expect(response.peakFrequencyHz / diagnostics.modeFrequenciesHz[0]).toBeCloseTo(1, 2);
    expect(Math.max(...response.displacementAmplitudes)).toBeCloseTo(result.summary.maxDisplacement, 10);
    expect(response.displacementAmplitudes[response.frequenciesHz.indexOf(response.peakFrequencyHz)]).toBeCloseTo(result.summary.maxDisplacement, 10);
    const displacement = result.fields.find((field) => field.id === "displacement-surface")!;
    expect(displacement.max).toBeCloseTo(result.summary.maxDisplacement, 10);
    expect(Math.max(...displacement.vectors!.map((vector) => Math.hypot(...vector)))).toBeCloseTo(displacement.max, 10);
    expect(result.summary.peakLocations).toMatchObject({ displacement: { surfaceMeshId: "solver-surface" }, stress: {} });
  });

  test("equal the static results when the load varies slowly", () => {
    for (const model of [loadedBar([0, 0, 10]), inMetres(loadedBar([0, 0, 10]))]) {
      const statically = ok(solveCoreStatic(model)).result.summary;
      // Far below the first resonance (about 500 Hz) the largest response is that of the highest frequency.
      const slow = ok(solveCoreHarmonic(model, { ...sweep, maximumHz: 0.5, pointCount: 2 })).result.summary;
      for (const measure of ["maxDisplacement", "maxStress", "safetyFactor", "reactionForce"] as const) {
        expect(slow[measure]! / statically[measure]!).toBeCloseTo(1, 5);
      }
    }
  });

  test("support forces and loads together accelerate the mass", () => {
    const model = loadedBar([0, 0, 10]);
    // So little damping that everything moves in phase.
    const { result, diagnostics } = ok(solveCoreHarmonic(model, { minimumHz: 0, maximumHz: 300, pointCount: 2, dampingRatio: 1e-9 }));
    expect(result.summary.frequencyResponse!.peakFrequencyHz).toBe(300);
    expect(diagnostics.modeFrequenciesHz[0]).toBeGreaterThan(300);
    const normalized = normalizeModelJson(model);
    if (!normalized.ok) throw new Error("fixture");
    const { system } = ok(prepareStructuralSystem(normalized.model, ["clamp"], ["end"], undefined, "Modal"));
    // The surface holds every node of this one-cell bar except the few on interior edges, so use the load and the rigid-body share.
    const vectors = result.fields.find((field) => field.id === "displacement-surface")!.vectors!;
    const displacement = new Map(result.surfaceMesh!.nodeMap.map((node, index) => [node, vectors[index]]));
    let inertia = 0;
    let interiorMass = 0;
    for (let node = 0; node < normalized.model.counts.nodes; node += 1) {
      const mass = system.fullMass[node * 3 + 2];
      const vector = displacement.get(node);
      if (vector) inertia += mass * vector[2] * (2 * Math.PI * 300) ** 2;
      else interiorMass += mass;
    }
    const share = system.totalMass / (system.totalMass - interiorMass);
    expect(result.summary.reactionForce / (10 + inertia * share)).toBeCloseTo(1, 2);
    expect(result.summary.reactionForce).toBeGreaterThan(11);
  });
});

describe("nonlinear results", () => {
  test("carry the contact pressure and what each pair transmits", () => {
    const parts = assembly([
      { prefix: "base.", offset: [0, 0, 0], model: barModel({ size: [20, 10, 10], cells: [2, 3, 3], poissonRatio: 0 }) },
      { prefix: "top.", offset: [20, 0, 0], model: barModel({ size: [20, 10, 10], cells: [2, 2, 2], poissonRatio: 0 }) }
    ]);
    const model: OpenFEAModelJson = {
      ...parts,
      boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
      meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true, frictionCoefficient: 0.2 }],
      loads: [{ name: "push", type: "surfaceForce", surfaceSet: "top.right", totalForce: [-5_000, 0, 0] }],
      steps: [{ name: "case", type: "staticLinear", boundaryConditions: ["clamp"], loads: ["push"] }]
    };
    for (const variant of [model, inMetres(model)]) {
      const { result } = ok(solveCoreNonlinear(variant));
      const [pair] = result.summary.nonlinear!.contacts!;
      expect(Math.abs(pair.force[0])).toBeCloseTo(5_000, 1);
      expect(pair.areaInContact).toBeCloseTo(100, 4);
      expect(pair.maximumPressure).toBeCloseTo(50, 0);
      expect(pair.slidingFraction).toBe(0);
      expect(Math.abs(pair.normalForce![0])).toBeCloseTo(5_000, 1);
      expect(Math.hypot(...pair.frictionForce!)).toBeLessThan(1);
      const pressure = result.fields.find((field) => field.type === "contact_pressure")!;
      expect(pressure).toMatchObject({ id: "contact-pressure-surface", units: "MPa", min: 0 });
      expect(pressure.max).toBeCloseTo(50, 0);
      expect(result.provenance.solver).toBe("opencae-core-nonlinear-tet");
      expect(result.summary.provenance.solver).toBe("opencae-core-nonlinear-tet");
      expect(result.fields.some((field) => field.type === "plastic_strain")).toBe(false);
    }
  });

  test("say how much of the load a part that gives way carries", () => {
    const model = loadedBar([20_000, 0, 0], { cells: [4, 1, 1] });
    model.materials = model.materials.map((material) => ({ ...material, hardening: [[0, 250]] }));
    const { result } = ok(solveCoreNonlinear(model, { loadSteps: 4 }));
    const { nonlinear } = result.summary;
    // The section carries 250 MPa over 60 mm², and slightly more where the clamp stops it from thinning.
    expect(nonlinear!.loadFraction).toBeGreaterThan(0.74);
    expect(nonlinear!.loadFraction).toBeLessThan(0.8);
    expect(nonlinear!.warning).toBeTruthy();
    expect(nonlinear!.plasticity).toMatchObject({ elementCount: 24 });
    expect(nonlinear!.plasticity!.yieldedElements).toBeGreaterThan(0);
    const plasticStrain = result.fields.find((field) => field.type === "plastic_strain")!;
    expect(plasticStrain.max).toBeGreaterThan(0);
    // One entry for each state in balance, in mm, and the last is the state shown.
    const { loadStepHistory } = nonlinear!;
    expect(loadStepHistory).toHaveLength(nonlinear!.loadSteps);
    expect(loadStepHistory!.at(-1)).toEqual({ loadFraction: nonlinear!.loadFraction, maxDisplacement: result.summary.maxDisplacement, maxPlasticStrain: nonlinear!.plasticity!.maxPlasticStrain });
    const inMetresToo = ok(solveCoreNonlinear(inMetres(model), { loadSteps: 4 })).result.summary.nonlinear!;
    inMetresToo.loadStepHistory!.forEach(({ maxDisplacement }, step) => expect(maxDisplacement / loadStepHistory![step]!.maxDisplacement).toBeCloseTo(1, 3));
    // Where the strain is largest is in mm too, inside the bar of 100 by 10 by 6.
    for (const { plasticity } of [nonlinear!, inMetresToo]) {
      const { pointMm } = plasticity!.maxPlasticStrainAt!;
      expect(pointMm.every((value, axis) => value > 0 && value < [100, 10, 6][axis]!)).toBe(true);
      expect(Math.max(...pointMm)).toBeGreaterThan(1);
    }
    // The bar has one element across its section, so its solid mesh holds the surface values and no larger one.
    const inside = result.volume!.states[0]!.fields.find((field) => field.type === "plastic_strain")!;
    expect(Math.max(...inside.values)).toBe(Math.fround(plasticStrain.max));
  });
});

describe("limits", () => {
  test("one solve reports at most the shared number of modes", () => {
    const model = loadedBar([0, 0, 1]);
    const modal = { ...model, steps: [{ name: "modes", type: "modal" as const, boundaryConditions: ["clamp"], modeCount: MAX_MODE_COUNT }] };
    const { result } = ok(solveCoreModal(modal));
    expect(result.summary.modes).toHaveLength(MAX_MODE_COUNT);
    expect(solveCoreModal({ ...modal, steps: [{ ...modal.steps[0], modeCount: MAX_MODE_COUNT + 1 }] })).toMatchObject({ ok: false });
    const summary = { ...result.summary, requestedModeCount: MAX_MODE_COUNT + 1, warning: "partial" };
    expect(validateCoreResult({ ...result, summary }).errors.map((error) => error.code)).toEqual(["invalid-modal-mode-count"]);
  });

  test("the new analyses need a static step", () => {
    const model = { ...loadedBar([0, 0, 1]), steps: [] };
    expect(solveCoreNonlinear(model)).toMatchObject({ ok: false, error: { code: "invalid-step" } });
    expect(solveCoreBuckling(model, { modeCount: 1 })).toMatchObject({ ok: false, error: { code: "invalid-step" } });
    expect(solveCoreHarmonic(model, { minimumHz: 0, maximumHz: 10, dampingRatio: 0.02 })).toMatchObject({ ok: false, error: { code: "invalid-step" } });
  });
});
