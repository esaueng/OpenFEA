import { describe, expect, test } from "vitest";
import { ResultSummarySchema, StudySchema, isBucklingResultSummary, isStructuralResultSummary, isThermalResultSummary, type Constraint, type DisplayModel, type Load, type NonlinearSummary, type ResultSummary, type RunVariantResult, type Study } from "@openfea/schema";
import { buildOpenFeaCoreModelForStudy } from "./index";
import { envelopeNonlinear, trySolveOpenFeaCoreStudy } from "./solve";

/* Every analysis beyond the linear static one, from the study to the stored
   summary, against a closed-form answer. The parts are blocks along X. */

const FACES = { left: [-1, 0, 0], right: [1, 0, 0], front: [0, 0, 1], back: [0, 0, -1], bottom: [0, -1, 0], top: [0, 1, 0] } as const;
type FaceName = keyof typeof FACES;

const block = (length: number, side: number): DisplayModel => ({
  id: "display-block",
  name: "block",
  bodyCount: 1,
  dimensions: { x: length, y: side, z: side, units: "mm" },
  faces: (Object.keys(FACES) as FaceName[]).map((name) => ({ id: name, label: name, color: "#fff", center: [0, 0, 0], normal: [...FACES[name]] as [number, number, number], stressValue: 0 }))
});

const entry = (type: string, face: FaceName, parameters: Record<string, unknown> = {}) => ({ id: `${type}-${face}`, type, selectionRef: face, parameters, status: "complete" as const });
const support = (type: Constraint["type"], face: FaceName, parameters?: Record<string, unknown>) => entry(type, face, parameters) as Constraint;
const load = (type: Load["type"], face: FaceName, parameters: Record<string, unknown>) => entry(type, face, parameters) as Load;

function study(type: Study["type"], overrides: Partial<{ id: string; name: string; material: string; constraints: Constraint[]; loads: Load[]; solverSettings: Record<string, unknown>; contacts: unknown[] }> = {}): Study {
  const { material = "mat-steel", ...rest } = overrides;
  return StudySchema.parse({
    id: "study",
    projectId: "project",
    name: "Study",
    type,
    geometryScope: [],
    materialAssignments: [{ id: "assignment", materialId: material, selectionRef: "body", parameters: {}, status: "complete" }],
    namedSelections: [],
    contacts: [],
    constraints: [support("fixed", "left")],
    loads: [],
    meshSettings: { preset: "medium", status: "complete" },
    solverSettings: {},
    ...rest
  });
}

function solve(input: Study, displayModel: DisplayModel, sourceStudies: Study[] = []) {
  const outcome = trySolveOpenFeaCoreStudy({ study: input, sourceStudies, displayModel, runId: "run" });
  if (!outcome.ok) throw new Error(outcome.reason);
  // The stored form must keep everything the panels read.
  return { ...outcome.result, solverBackend: outcome.solverBackend, summary: ResultSummarySchema.parse(outcome.result.summary) as ResultSummary };
}

const within = (value: number, expected: number, share: number) => expect(Math.abs(value / expected - 1), `${value} against ${expected}`).toBeLessThan(share);

describe("convection", () => {
  test("carries the heat that conduction and the surface film pass in series", () => {
    const { summary } = solve(study("steady_state_thermal", {
      material: "mat-aluminum-6061",
      constraints: [support("prescribed_temperature", "left", { value: 100 }), support("convection", "right", { coefficient: 500, ambientTemperature: 20 })]
    }), block(60, 20));
    if (!isThermalResultSummary(summary)) throw new Error("not thermal");
    const flux = (100 - 20) / (0.06 / 167 + 1 / 500);
    within(summary.minTemperature, 20 + flux / 500, 1e-6);
    within(Math.abs(summary.reactionHeat), flux * 0.02 ** 2, 1e-6);
  });
});

describe("temperature loads", () => {
  const part = block(60, 20);
  const expansion = 23.6e-6;
  const thermal = (left: number, right: number) => study("steady_state_thermal", {
    id: "thermal", name: "Heating", material: "mat-aluminum-6061",
    constraints: [support("prescribed_temperature", "left", { value: left }), support("prescribed_temperature", "right", { value: right })]
  });
  const heated = (parameters: Record<string, unknown>) => study("static_stress", { material: "mat-aluminum-6061", loads: [load("temperature", "left", { referenceTemperature: 20, ...parameters })] });
  const endDisplacement = (result: ReturnType<typeof solve>) => {
    const mesh = result.surfaceMesh as { nodes: number[][] };
    const right = Math.max(...mesh.nodes.map((node) => node[0]!));
    const middle = [0, 1, 2].map((axis) => (Math.max(...mesh.nodes.map((node) => node[axis]!)) + Math.min(...mesh.nodes.map((node) => node[axis]!))) / 2);
    let nearest = -1;
    let distance = Infinity;
    mesh.nodes.forEach((node, index) => {
      const away = Math.hypot(node[0]! - right, node[1]! - middle[1]!, node[2]! - middle[2]!);
      if (away < distance) [nearest, distance] = [index, away];
    });
    return result.fields.find((field) => field.type === "displacement")!.vectors![nearest]![0]!;
  };

  test("a thermal study's temperatures expand the part by their mean", () => {
    // The held end stays at the stress-free temperature, so nothing resists there.
    within(endDisplacement(solve(heated({ sourceStudyId: "thermal" }), part, [thermal(20, 120)])), expansion * 50 * 60, 0.03);
  });

  test("a uniform thermal study matches the same temperature typed in", () => {
    const typed = solve(heated({ value: 70 }), part).summary;
    const linked = solve(heated({ sourceStudyId: "thermal" }), part, [thermal(70, 70)]).summary;
    if (!isStructuralResultSummary(typed) || !isStructuralResultSummary(linked)) throw new Error("not structural");
    within(linked.maxStress, typed.maxStress, 1e-6);
    within(linked.maxDisplacement, typed.maxDisplacement, 1e-6);
  });

  test("names the load whose thermal study is gone, and the thermal study that cannot be solved", () => {
    const outcome = trySolveOpenFeaCoreStudy({ study: heated({ sourceStudyId: "thermal" }), displayModel: part, runId: "run" });
    expect(outcome).toMatchObject({ ok: false, reason: expect.stringMatching(/^Load L1: the heat study .* no longer exists/) });
    const unheld = { ...thermal(20, 120), constraints: [] };
    expect(trySolveOpenFeaCoreStudy({ study: heated({ sourceStudyId: "thermal" }), sourceStudies: [unheld], displayModel: part, runId: "run" }))
      .toMatchObject({ ok: false, reason: expect.stringMatching(/^Load L1: Heating cannot be solved/) });
  });

  test("needs a material with an expansion coefficient", () => {
    const pla = study("static_stress", { material: "mat-pla", loads: [load("temperature", "left", { value: 60, referenceTemperature: 20 })] });
    expect(trySolveOpenFeaCoreStudy({ study: pla, displayModel: part, runId: "run" })).toMatchObject({ ok: false, reason: expect.stringContaining("thermal expansion coefficient") });
  });
});

describe("slender steel column, 200 x 10 x 10 mm", () => {
  const column = block(200, 10);
  const stiffness = 2e11 * 0.01 ** 4 / 12;

  test("buckles at the Euler load", () => {
    const { summary, solverBackend, fields } = solve(study("linear_buckling", { loads: [load("force", "right", { value: 1000, units: "N", direction: [-1, 0, 0] })], solverSettings: { modeCount: 2 } }), column);
    if (!isBucklingResultSummary(summary)) throw new Error("not buckling");
    expect(solverBackend).toBe("opencae-core-buckling-tet");
    within(summary.modes[0]!.loadFactor, Math.PI ** 2 * stiffness / (4 * 0.2 ** 2) / 1000, 0.02);
    within(summary.reference.maxDisplacement, 1000 * 0.2 / (2e11 * 1e-4) * 1000, 0.03);
    expect(fields.filter((field) => field.type === "mode_shape").map((field) => field.modeIndex)).toEqual([1, 2]);
  });

  test("responds most at its first bending frequency", () => {
    const { summary, solverBackend } = solve(study("harmonic_response", {
      loads: [load("force", "right", { value: 1, units: "N", direction: [0, -1, 0] })],
      solverSettings: { minimumFrequency: 0, maximumFrequency: 500, dampingRatio: 0.02, frequencyCount: 26 }
    }), column);
    if (!isStructuralResultSummary(summary) || !summary.frequencyResponse) throw new Error("no frequency response");
    expect(solverBackend).toBe("opencae-core-harmonic-tet");
    const first = 1.8751 ** 2 / (2 * Math.PI) * Math.sqrt(stiffness / (7850 * 1e-4 * 0.2 ** 4));
    within(summary.frequencyResponse.peakFrequencyHz, first, 0.02);
    // At rest the tip moves F L³ / 3EI; at resonance about 1 / 2ζ times that.
    const atRest = summary.frequencyResponse.displacementAmplitudes[0]!;
    within(atRest, 0.2 ** 3 / (3 * stiffness) * 1000, 0.03);
    within(summary.maxDisplacement / atRest, 1 / (2 * 0.02), 0.06);
  });
});

describe("results inside the part", () => {
  /** Value of each surface node's twin in the solid mesh. The part has one material, so positions identify nodes. */
  function insideAtSurface(result: ReturnType<typeof solve>, values: Float32Array): number[] {
    const { nodePositions } = result.volumeMesh!;
    const byPosition = new Map(Array.from(values, (value, node) => [nodePositions.slice(node * 3, node * 3 + 3).join(), value]));
    return (result.surfaceMesh as { nodes: number[][] }).nodes.map((point) => byPosition.get(point.map(Math.fround).join())!);
  }

  test("conduction falls linearly through the part, not only along its skin", () => {
    const result = solve(study("steady_state_thermal", {
      constraints: [support("prescribed_temperature", "left", { value: 100 }), support("prescribed_temperature", "right", { value: 20 })]
    }), block(60, 20));
    const { nodePositions } = result.volumeMesh!;
    const [temperature, heatFlux] = result.volumeStates![0]!.fields;
    const xs = Array.from({ length: temperature!.values.length }, (_, node) => nodePositions[node * 3]!);
    const [left, right] = [Math.min(...xs), Math.max(...xs)];
    expect(xs.length).toBeGreaterThan((result.surfaceMesh as { nodes: unknown[] }).nodes.length);
    temperature!.values.forEach((value, node) => expect(value).toBeCloseTo(100 - 80 * (xs[node]! - left) / (right - left), 3));
    for (const field of [temperature!, heatFlux!]) {
      expect(insideAtSurface(result, field.values)).toEqual(result.fields.find((candidate) => candidate.type === field.type)!.values.map(Math.fround));
    }
  });

  test("every load case, combination and the envelope matches its own surface", () => {
    const result = solve({
      ...study("static_stress", { loads: [load("force", "right", { value: 500, units: "N", direction: [0, -1, 0] }), load("force", "top", { value: 400, units: "N", direction: [0, 0, -1] })] }),
      loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: ["force-right"] }, { id: "side", name: "Side", enabled: true, loadIds: ["force-top"] }],
      loadCombinations: [{ id: "both", name: "Both", enabled: true, factors: [{ caseId: "down", factor: 1 }, { caseId: "side", factor: -2 }] }]
    } as Study, block(60, 20));
    expect(result.variants!.map((variant) => variant.kind)).toEqual(["case", "case", "combination", "envelope"]);
    expect(result.volumeStates).toBe(result.variants![0]!.volumeStates);
    for (const variant of result.variants!) {
      const [state] = variant.volumeStates!;
      for (const inside of state!.fields) {
        const surface = variant.fields.find((field) => field.type === inside.type && field.component === inside.component && field.location === "node")!;
        expect(surface.values.map(Math.fround), `${variant.id} ${inside.type} ${inside.component}`).toEqual(insideAtSurface(result, inside.values));
      }
      // The safety factor inside comes from the strength of each node and the stress there.
      const safetyFactor = variant.fields.find((field) => field.type === "safety_factor" && field.location === "node")!;
      const strengths = insideAtSurface(result, result.volumeMesh!.yieldStrengths!);
      const stresses = insideAtSurface(result, state!.fields.find((field) => field.component === "von_mises")!.values);
      safetyFactor.values.forEach((value, node) => within(Math.min(10_000, strengths[node]! / stresses[node]!), value, 1e-6));
    }
  });
});

describe("yielding", () => {
  test("a bar carries its yield load and no more", () => {
    const rollers = (["left", "front", "bottom"] as const).map((face) => support("symmetry", face));
    const yieldForce = 276e6 * 0.02 ** 2;
    const pulled = (factor: number, yielding: boolean) => solve(study("static_stress", {
      material: "mat-aluminum-6061",
      constraints: rollers,
      loads: [load("force", "right", { value: factor * yieldForce, units: "N", direction: [1, 0, 0] })],
      solverSettings: { yielding }
    }), block(60, 20));
    const overloaded = pulled(1.25, true);
    if (!isStructuralResultSummary(overloaded.summary)) throw new Error("not structural");
    expect(overloaded.solverBackend).toBe("opencae-core-nonlinear-tet");
    within(overloaded.summary.nonlinear!.loadFraction, 1 / 1.25, 0.02);
    within(overloaded.summary.maxStress, 276, 0.02);
    // The summary a project keeps has the steps on the way there.
    const { loadStepHistory, loadFraction, plasticity } = (ResultSummarySchema.parse(overloaded.summary) as { nonlinear: NonlinearSummary }).nonlinear;
    expect(loadStepHistory!.at(-1)).toEqual({ loadFraction, maxDisplacement: overloaded.summary.maxDisplacement, maxPlasticStrain: plasticity!.maxPlasticStrain });
    // Before it yields the bar gets longer by sigma L / E, and each side of it thinner by the Poisson ratio.
    const [first] = loadStepHistory!;
    expect(first!.maxPlasticStrain).toBe(0);
    within(first!.maxDisplacement, (first!.loadFraction * 1.25 * 276 / 68900) * Math.hypot(60, 0.33 * 20, 0.33 * 20), 0.01);
    // What tells the places apart goes beside it, by variant.
    const [variantId] = Object.keys(overloaded.elementPeaks!);
    expect(variantId).toBe(overloaded.activeVariantId);
    expect(Math.max(...Array.from(overloaded.elementPeaks![variantId!]!.plasticStrain!.at(-1)!))).toBe(plasticity!.maxPlasticStrain);
    // Without yielding, stress simply keeps rising.
    const elastic = pulled(1.25, false).summary;
    if (!isStructuralResultSummary(elastic)) throw new Error("not structural");
    expect(elastic.nonlinear).toBeUndefined();
    within(elastic.maxStress, 1.25 * 276, 0.02);
  });

  test("the envelope says that a load case gave way", () => {
    const yieldForce = 276e6 * 0.02 ** 2;
    const pull = (id: string, factor: number) => ({ ...load("force", "right", { value: factor * yieldForce, units: "N", direction: [1, 0, 0] }), id });
    const result = solve({
      ...study("static_stress", {
        material: "mat-aluminum-6061",
        constraints: (["left", "front", "bottom"] as const).map((face) => support("symmetry", face)),
        loads: [pull("service", 0.5), pull("overload", 2)],
        solverSettings: { yielding: true }
      }),
      loadCases: [{ id: "service", name: "Service", enabled: true, loadIds: ["service"] }, { id: "overload", name: "Overload", enabled: true, loadIds: ["overload"] }]
    } as Study, block(60, 20));
    const [service, overload, envelope] = result.variants!;
    const nonlinearOf = ({ summary }: NonNullable<typeof envelope>) => (ResultSummarySchema.parse(summary) as { nonlinear?: NonlinearSummary }).nonlinear!;
    expect(nonlinearOf(service!).loadFraction).toBe(1);
    expect(nonlinearOf(overload!).loadFraction).toBeLessThan(1);
    expect(nonlinearOf(envelope!)).toEqual({
      ...nonlinearOf(overload!),
      loadSteps: expect.any(Number),
      // The steps belong to one case.
      loadStepHistory: undefined,
      warning: expect.stringMatching(/^Overload gives way at (49|50)(\.\d)?% of its load\. /)
    });
    // The plot that yielding offers has its field in the envelope too.
    const strainOf = ({ fields }: NonNullable<typeof envelope>) => fields.find(({ type }) => type === "plastic_strain")!;
    expect(strainOf(envelope!)).toMatchObject({ variantId: "envelope", values: strainOf(overload!).values });
    const inside = ({ volumeStates }: NonNullable<typeof envelope>) => volumeStates![0]!.fields.find(({ type }) => type === "plastic_strain")!;
    expect(inside(envelope!).values).toEqual(inside(overload!).values);
  });

  test("the envelope passes on what the solver says about a case that carried its load", () => {
    const variant = (name: string, nonlinear: Partial<NonlinearSummary>) => ({ name, summary: { nonlinear: { loadSteps: 1, loadFraction: 1, ...nonlinear } } }) as unknown as RunVariantResult;
    const unsettled = variant("Bump", { warning: "The friction forces did not settle." });
    expect(envelopeNonlinear([variant("Service", {}), unsettled])!.warning).toBe("Bump: The friction forces did not settle.");
    expect(envelopeNonlinear([variant("Overload", { loadFraction: 0.5, warning: "The part gives way at 50% of the load." }), unsettled])!.warning)
      .toBe("Overload gives way at 50% of its load. The envelope shows the last state that held. Bump: The friction forces did not settle.");
    expect(envelopeNonlinear([variant("Service", {})])).not.toHaveProperty("warning");
  });
});

test("only a static study lets a contact open", () => {
  const contacts = [{ id: "contact", type: "contact", source: "top", target: "bottom", separation: true, frictionCoefficient: 0.2 }];
  const connection = (type: Study["type"]) => buildOpenFeaCoreModelForStudy(study(type, {
    contacts,
    loads: [load("force", "right", { value: 1, units: "N", direction: [-1, 0, 0] })]
  }), block(60, 20)).model.meshConnections![0];
  expect(connection("static_stress")).toMatchObject({ type: "contact", separation: true, frictionCoefficient: 0.2 });
  expect(connection("linear_buckling")).not.toHaveProperty("separation");
  expect(connection("modal_analysis")).not.toHaveProperty("frictionCoefficient");
});
