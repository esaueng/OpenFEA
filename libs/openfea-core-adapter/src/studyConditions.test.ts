import { describe, expect, test } from "vitest";
import type { CoreSolveDiagnostics, OpenFEAModelJson, SurfaceFacetJson } from "@openfea/core";
import { StudySchema, type Constraint, type DisplayModel, type Load, type Study } from "@openfea/schema";
import { boundaryDefinition, LOAD_DEFINITIONS, STUDY_TYPES } from "@openfea/study-core";
import { buildOpenFeaCoreModelForStudy, mapStudySelections, openFeaCoreEligibility, payloadContactKey } from "./index";
import { solveCoreStatic } from "@openfea/solver-cpu";
import { trySolveOpenFeaCoreStudy } from "./solve";

// An uploaded 60 x 20 x 20 mm block in its own frame (Z up), meshed with a
// structured grid and stamped with B-rep face ids the way the STEP mesher does.
const LENGTH = 0.06;
const SIDE = 0.02;
const FACES = {
  left: { id: "step-face-1", normal: [-1, 0, 0] },
  right: { id: "step-face-2", normal: [1, 0, 0] },
  front: { id: "step-face-3", normal: [0, -1, 0] },
  back: { id: "step-face-4", normal: [0, 1, 0] },
  bottom: { id: "step-face-5", normal: [0, 0, -1] },
  top: { id: "step-face-6", normal: [0, 0, 1] }
} as const;
type FaceName = keyof typeof FACES;

const blockModel: DisplayModel = {
  id: "display-block",
  name: "block",
  bodyCount: 1,
  dimensions: { x: 60, y: 20, z: 20, units: "mm" },
  faces: []
};
const uploadedModel: DisplayModel = { ...blockModel, id: "display-uploaded", name: "part.step" };

function selectionFor(face: FaceName): Study["namedSelections"][number] {
  return {
    id: `selection-${face}`,
    name: face,
    entityType: "face",
    geometryRefs: [{ bodyId: "body-1", entityType: "face", entityId: FACES[face].id, label: `The ${face} face` }],
    fingerprint: face
  };
}

function study(overrides: { constraints?: Constraint[]; loads?: Load[]; type?: Study["type"] } & Partial<Pick<Study, "contacts" | "meshSettings" | "namedSelections">> = {}): Study {
  return StudySchema.parse({
    id: "study-1",
    projectId: "project-1",
    name: "Static",
    type: "static_stress",
    geometryScope: [],
    materialAssignments: [{ id: "assign-1", materialId: "mat-aluminum-6061", selectionRef: "body", parameters: {}, status: "complete" }],
    namedSelections: (Object.keys(FACES) as FaceName[]).map(selectionFor),
    contacts: [],
    constraints: [support("left")],
    loads: [],
    meshSettings: { preset: "medium", status: "complete" },
    solverSettings: {},
    ...overrides
  });
}

function support(face: FaceName, extra: Partial<Constraint> = {}): Constraint {
  return { id: `support-${face}`, type: "fixed", selectionRef: `selection-${face}`, parameters: {}, status: "complete", ...extra };
}

function load(type: Load["type"], face: FaceName, parameters: Record<string, unknown>, extra: Partial<Load> = {}): Load {
  return { id: `load-${type}`, type, selectionRef: `selection-${face}`, parameters, status: "complete", ...extra };
}

function meshFixture(): OpenFEAModelJson & { surfaceFacets: SurfaceFacetJson[] } {
  const { model } = buildOpenFeaCoreModelForStudy(
    study({
      constraints: [support("left", { selectionRef: "x0" })],
      loads: [load("force", "right", { value: 1, direction: [0, -1, 0] }, { selectionRef: "x0" })]
    }),
    { ...blockModel, faces: [{ id: "x0", label: "x0", color: "#fff", center: [0, 0, 0], normal: [-1, 0, 0], stressValue: 0 }] }
  );
  const surfaceFacets = model.surfaceFacets!.map((facet) => {
    const [name] = Object.entries(FACES).find(([, face]) => face.normal.every((value, axis) => Math.abs(value - facet.normal![axis]!) < 1e-9))!;
    return { ...facet, sourceFaceId: FACES[name as FaceName].id };
  });
  return {
    ...model,
    surfaceFacets,
    surfaceSets: [],
    nodeSets: [],
    meshProvenance: { ...model.meshProvenance!, meshSource: "actual_volume_mesh" }
  };
}

function meshSettings(model: OpenFEAModelJson, extra: Record<string, unknown> = {}): Study["meshSettings"] {
  return {
    preset: "medium",
    status: "complete",
    summary: { nodes: 1, elements: 1, warnings: [], artifacts: { actualCoreModel: { model, ...extra } } }
  };
}

const build = (input: Study) => buildOpenFeaCoreModelForStudy(input, uploadedModel);
const facetArea = (model: OpenFEAModelJson, setName: string) => {
  const facets = new Set(model.surfaceSets!.find((set) => set.name === setName)!.facets);
  return model.surfaceFacets!.filter((facet) => facets.has(facet.id)).reduce((total, facet) => total + facet.area!, 0);
};

describe("face mapping", () => {
  test("applies a load to every facet of a face the mesher split into several surface sets", () => {
    const mesh = meshFixture();
    const top = mesh.surfaceFacets.filter((facet) => facet.sourceFaceId === FACES.top.id).map((facet) => facet.id);
    const cut = Math.floor(top.length / 3);
    // What an imprint by a touching body leaves: two mesh surfaces for one CAD
    // face, and an older mesher's alias of only the larger one.
    mesh.surfaceSets = [
      { name: "step_surface_1", facets: top.slice(0, cut) },
      { name: "step_surface_2", facets: top.slice(cut) },
      { name: "selection-top", facets: top.slice(cut) }
    ];
    const { model } = build(study({
      loads: [load("pressure", "top", { value: 1, units: "MPa" })],
      meshSettings: meshSettings(mesh)
    }));
    expect(facetArea(model, "selection-top")).toBeCloseTo(LENGTH * SIDE, 12);
  });

  test("names the load and the face when the mesh does not carry it, and never guesses another face", () => {
    const mesh = meshFixture();
    mesh.surfaceFacets = mesh.surfaceFacets.map((facet) => facet.sourceFaceId === FACES.top.id ? { ...facet, sourceFaceId: undefined } : facet);
    const withLoad = study({
      loads: [load("force", "right", { value: 1, direction: [0, 0, -1] }, { id: "a" }), load("force", "top", { value: 1, direction: [0, 0, -1] })],
      meshSettings: meshSettings(mesh)
    });
    expect(() => build(withLoad)).toThrow(/^Load L2: the mesh has no surface for "The top face"/);
    expect(() => mapStudySelections(withLoad, { model: mesh })).toThrow(/^Load L2: the mesh has no surface for "The top face"/);
    const withSupport = study({
      constraints: [support("left"), support("top", { parameters: { label: "FS 7" } })],
      loads: [load("force", "right", { value: 1, direction: [0, 0, -1] })],
      meshSettings: meshSettings(mesh)
    });
    expect(() => build(withSupport)).toThrow(/^Support FS 7: the mesh has no surface for "The top face"/);
  });

  test("refuses a selection of several faces when one of them is missing", () => {
    const mesh = meshFixture();
    mesh.surfaceFacets = mesh.surfaceFacets.map((facet) => facet.sourceFaceId === FACES.top.id ? { ...facet, sourceFaceId: undefined } : facet);
    expect(() => build(study({
      loads: [load("force", "right", { value: 1, direction: [0, 0, -1] }, { selectionRefs: ["selection-right", "selection-top"] })],
      meshSettings: meshSettings(mesh)
    }))).toThrow(/^Load L1: the mesh has no surface for "The top face"/);
  });

  test("applies a load to a structured block's faces by the way they face", () => {
    const { model } = buildOpenFeaCoreModelForStudy(study({
      constraints: [support("left", { selectionRef: "end" })],
      loads: [load("pressure", "top", { value: 2, units: "MPa", direction: [0, -1, 0], directionMode: "Opposite normal" }, { selectionRef: "lid" })]
    }), {
      ...blockModel,
      // Sample display models are authored Y up; their centers are only roughly on the box.
      faces: [
        { id: "end", label: "End", color: "#fff", center: [-1.9, 0.18, 0], normal: [-1, 0, 0], stressValue: 0 },
        { id: "lid", label: "Lid", color: "#fff", center: [0.4, 0.2, 0.3], normal: [0, 1, 0], stressValue: 0 }
      ]
    });
    expect(facetArea(model, "lid")).toBeCloseTo(LENGTH * SIDE, 12);
    expect(model.loads[0]).toEqual({ name: "pressure0", type: "pressure", surfaceSet: "lid", pressure: 2_000_000 });
  });

  test("keeps the load of a part resting on a structured block under that part", () => {
    const { model } = buildOpenFeaCoreModelForStudy(study({
      constraints: [support("left", { selectionRef: "end" })],
      loads: [load("force", "top", { value: 2, units: "N", direction: [0, -1, 0] }, { selectionRef: "lid" })]
    }), {
      ...blockModel,
      faces: [
        { id: "end", label: "End", color: "#fff", center: [-1.9, 0.18, 0], normal: [-1, 0, 0], stressValue: 0 },
        { id: "lid", label: "Lid", color: "#fff", center: [1.2, 0.2, 0], normal: [0, 1, 0], stressValue: 0 },
        { id: "whole-top", label: "Whole top", color: "#fff", center: [0, 0.2, 0], normal: [0, 1, 0], stressValue: 0 }
      ],
      coreCloudGeometry: {
        kind: "structured_block",
        units: "mm",
        descriptor: { length: LENGTH * 1000, width: SIDE * 1000, height: SIDE * 1000, surfaces: { loadSurface: { sourceFaceId: "lid", contactLength: [LENGTH * 500, LENGTH * 1000] } } }
      }
    });
    const loaded = model.surfaceSets!.find((set) => set.name === "lid")!.facets.map((id) => model.surfaceFacets!.find((facet) => facet.id === id)!);
    expect(Math.min(...loaded.map((facet) => facet.center![0]))).toBeGreaterThan(LENGTH / 2);
    expect(facetArea(model, "lid")).toBeCloseTo((LENGTH * SIDE) / 2, 12);
    expect(facetArea(model, "whole-top")).toBeCloseTo(LENGTH * SIDE, 12);
  });
});

describe("pressure loads", () => {
  const solve = (input: Study) => {
    const outcome = trySolveOpenFeaCoreStudy({ study: input, runId: "run", displayModel: uploadedModel });
    if (!outcome.ok) throw new Error(outcome.reason);
    return outcome.result;
  };

  test("emits a normal pressure without a direction, positive into the material", () => {
    const mesh = meshFixture();
    const pressure = (direction: number[], directionMode?: string) => build(study({
      loads: [load("pressure", "top", { value: 3, units: "MPa", direction, ...(directionMode ? { directionMode } : {}) })],
      meshSettings: meshSettings(mesh)
    })).model.loads[0];
    expect(pressure([0, 0, -1], "Opposite normal")).toEqual({ name: "pressure0", type: "pressure", surfaceSet: "selection-top", pressure: 3e6 });
    expect(pressure([0, 0, 1], "Normal")).toEqual({ name: "pressure0", type: "pressure", surfaceSet: "selection-top", pressure: -3e6 });
  });

  test("reacts with pressure times area", () => {
    const result = solve(study({
      loads: [load("pressure", "top", { value: 1, units: "MPa", direction: [0, 0, -1] })],
      meshSettings: meshSettings(meshFixture())
    }));
    expect(result.summary).toMatchObject({ reactionForceUnits: "N" });
    expect((result.summary as { reactionForce: number }).reactionForce).toBeCloseTo(1e6 * LENGTH * SIDE, 3);
    expect(result.summary.diagnostics ?? []).toEqual([]);
  });

  test.each([
    ["into the face", "Opposite normal", [0, 0, -1], 1],
    ["out of the face (suction)", "Normal", [0, 0, 1], -1]
  ] as const)("a pressure %s is held by the opposite reaction", (_option, directionMode, direction, upward) => {
    const model = build(study({
      loads: [load("pressure", "top", { value: 1, units: "MPa", direction: [...direction], directionMode })],
      meshSettings: meshSettings(meshFixture())
    })).model;
    const solved = solveCoreStatic(model);
    if (!solved.ok) throw new Error(solved.error.message);
    const balance = solved.result.diagnostics.find((entry) => (entry as { id?: string }).id === "core-solve-diagnostics") as CoreSolveDiagnostics;
    const [x, y, z] = balance.reactionVectorN;
    expect(z).toBeCloseTo(upward * 1e6 * LENGTH * SIDE, 3);
    expect(Math.hypot(x, y)).toBeLessThan(1e-3);
  });

  test("applies a sideways pressure as a traction and says so in every result that uses it", () => {
    const sideways = load("pressure", "top", { value: 1, units: "MPa", direction: [1, 0, 0], directionMode: "+X" }, { id: "sideways" });
    const plain = load("force", "right", { value: 10, units: "N", direction: [0, 0, -1] }, { id: "plain" });
    const input = StudySchema.parse({
      ...study({ loads: [sideways, plain], meshSettings: meshSettings(meshFixture()) }),
      loadCases: [
        { id: "a", name: "Sideways", enabled: true, loadIds: ["sideways"] },
        { id: "b", name: "Plain", enabled: true, loadIds: ["plain"] }
      ],
      loadCombinations: [{ id: "c", name: "Both", enabled: true, factors: [{ caseId: "a", factor: 1 }, { caseId: "b", factor: 1 }] }]
    });
    expect(build(input).model.loads[0]).toEqual({ name: "pressure0", type: "surfaceTraction", surfaceSet: "selection-top", traction: [1e6, 0, 0] });
    const result = solve(input);
    const warned = Object.fromEntries(result.variants!.map((variant) => [variant.id, (variant.summary.diagnostics ?? []).map((entry) => entry.message)]));
    const message = expect.stringMatching(/^Load L1: this pressure has a fixed direction \(\+X\) that is not at right angles to its faces/);
    expect(warned).toEqual({ "case:a": [message], "case:b": [], "combination:c": [message], envelope: [message] });
  });
});

describe("bearing loads", () => {
  /** The block bent into a half ring in the xz plane: its bottom becomes the bore, its top the rim, its ends the cut. */
  function halfRingMesh() {
    const mesh = meshFixture();
    const coordinates = [...mesh.nodes.coordinates];
    for (let node = 0; node < coordinates.length; node += 3) {
      const [angle, radius] = [Math.PI * coordinates[node]! / LENGTH, 0.01 + coordinates[node + 2]!];
      coordinates[node] = radius * Math.cos(angle);
      coordinates[node + 2] = -radius * Math.sin(angle);
    }
    // The stored normals are the block's; the mesh itself says where each facet faces.
    return { ...mesh, nodes: { coordinates }, surfaceFacets: mesh.surfaceFacets.map(({ normal: _normal, area: _area, center: _center, ...facet }) => facet) };
  }
  const pin = (parameters: Record<string, unknown>, face: FaceName = "bottom") => load("bearing_load", face, { value: 1000, units: "N", direction: [1, 0, 0], label: "L1", ...parameters });
  const ringStudy = (loads: Load[], overrides: Parameters<typeof study>[0] = {}) => study({
    constraints: [support("top"), support("left", { type: "symmetry" }), support("right", { type: "symmetry" })],
    loads,
    meshSettings: meshSettings(halfRingMesh()),
    ...overrides
  });

  test("passes the total force on, and says how much a one-sided face adds sideways", () => {
    const input = ringStudy([pin({})]);
    expect(build(input).model.loads[0]).toEqual({ name: "bearingLoad0", type: "bearingLoad", surfaceSet: "selection-bottom", totalForce: [1000, 0, 0] });

    const outcome = trySolveOpenFeaCoreStudy({ study: input, runId: "run", displayModel: uploadedModel });
    if (!outcome.ok) throw new Error(outcome.reason);
    // The mesh is linear, so the sideways share is only close to 2/π = 64%.
    expect((outcome.result.summary as { reactionForce: number }).reactionForce).toBeCloseTo(1000 * Math.hypot(1, 2 / Math.PI), -1);
    expect(outcome.result.summary.diagnostics!.map(({ message }) => message)).toEqual([expect.stringMatching(/^Load L1: the part ends at the plane through the axis and the load, so it was taken for half of a symmetric part\. The pressure also pushes sideways with 6[34]% of the force/)]);
  });

  test("the envelope repeats that note, because its numbers include the sideways force", () => {
    const input = StudySchema.parse({
      ...ringStudy([pin({}), load("force", "top", { value: 10, direction: [0, 0, -1] }, { id: "other" })]),
      loadCases: [
        { id: "a", name: "Pin", enabled: true, loadIds: ["load-bearing_load"] },
        { id: "b", name: "Other", enabled: true, loadIds: ["other"] }
      ]
    });
    const outcome = trySolveOpenFeaCoreStudy({ study: input, runId: "run", displayModel: uploadedModel });
    if (!outcome.ok) throw new Error(outcome.reason);
    const notes = Object.fromEntries(outcome.result.variants!.map(({ id, summary }) => [id, (summary.diagnostics ?? []).map((entry) => entry.id)]));
    expect(notes).toEqual({ "case:a": ["one-sided-bearing"], "case:b": [], envelope: ["one-sided-bearing"] });
  });

  test("a load towards the middle of the half ring is balanced and needs no note", () => {
    const outcome = trySolveOpenFeaCoreStudy({ study: ringStudy([pin({ direction: [0, 0, -1] })]), runId: "run", displayModel: uploadedModel });
    if (!outcome.ok) throw new Error(outcome.reason);
    expect((outcome.result.summary as { reactionForce: number }).reactionForce).toBeCloseTo(1000, 3);
    expect(outcome.result.summary.diagnostics ?? []).toEqual([]);
  });

  test.each([
    ["along the hole", pin({ direction: [0, 1, 0] }), /^Load L1 must point across the axis of the hole or pin/],
    ["away from the face", pin({ direction: [0, 0, 1] }), /^Load L1 points away from the face/],
    ["that lifts out of the face", pin({ direction: [Math.cos(0.5), 0, Math.sin(0.5)] }), /^Load L1 presses on one side of its direction only, so it would push the part sideways as well\. Select every face of the hole or pin, or turn the load towards the middle of the face\.$/],
    ["on a flat face", pin({}, "left"), /^Load L1 must act on one round hole or one round pin/]
  ])("refuses one %s by its label", (_name, entry, message) => {
    expect(() => build(ringStudy([entry]))).toThrow(message);
  });

  test("never pulls: not in a frequency response, not with a negative combination factor", () => {
    const combined = (factor: number) => StudySchema.parse({
      ...ringStudy([pin({})]),
      loadCases: [{ id: "a", name: "Pin", enabled: true, loadIds: ["load-bearing_load"] }],
      loadCombinations: [{ id: "c", name: "Reversed", enabled: true, factors: [{ caseId: "a", factor }] }]
    });
    expect(openFeaCoreEligibility(combined(1.5), uploadedModel)).toEqual({ ok: true });
    expect(openFeaCoreEligibility(combined(-1), uploadedModel)).toEqual({ ok: false, reason: expect.stringContaining("Load case Reversed multiplies bearing load L1 by a negative factor, but it can only push.") });
    const swinging = StudySchema.parse({ ...ringStudy([pin({})]), type: "harmonic_response", solverSettings: STUDY_TYPES.harmonic_response.defaultSettings() });
    expect(openFeaCoreEligibility(swinging, uploadedModel)).toEqual({ ok: false, reason: expect.stringContaining("can only push") });
  });
});

describe("incomplete entries", () => {
  const mesh = meshFixture();
  const buildLoad = (entry: Load) => () => build(study({ loads: [entry, load("force", "right", { value: 1, direction: [0, 0, -1] }, { id: "ok" })], meshSettings: meshSettings(mesh) }));

  test.each([
    ["force without a direction", load("force", "top", { value: 5 }), /^Load L1: choose a direction/],
    ["force with a zero direction", load("force", "top", { value: 5, direction: [0, 0, 0] }), /^Load L1: choose a direction/],
    ["negative force", load("force", "top", { value: -5, direction: [0, 0, 1] }), /^Load L1: enter a positive value/],
    ["force without a value", load("force", "top", { direction: [0, 0, 1] }), /^Load L1: enter a number/],
    ["payload mass without a direction", load("gravity", "top", { value: 5 }), /^Load L1: choose a direction/],
    ["remote force without a point", load("remote_force", "top", { value: 5, direction: [0, 0, 1] }), /^Load L1: enter the point/],
    ["bolt preload without an opposing face", load("bolt_preload", "top", { value: 5, direction: [0, 0, 1] }), /^Load L1: a bolt preload needs another face to pull against/]
  ])("rejects a %s", (_name, entry, message) => {
    expect(buildLoad(entry)).toThrow(message);
  });

  test("leaves a zero load out, which changes nothing", () => {
    expect(buildLoad(load("force", "top", { value: 0, direction: [0, 0, 1] }))().model.loads.map((entry) => entry.name)).toEqual(["appliedForce1"]);
  });

  test("rejects supports that say what but not how much", () => {
    const withSupport = (extra: Partial<Constraint>) => () => build(study({ constraints: [support("left"), support("right", extra)], meshSettings: meshSettings(mesh) }));
    expect(withSupport({ type: "prescribed_displacement", parameters: { component: "x" } })).toThrow(/^Support PD 1: enter a number for the displacement/);
    expect(withSupport({ type: "prescribed_displacement", parameters: { value: 1 } })).toThrow(/^Support PD 1: choose the direction/);
  });

  test("never solves a support or load whose number is not typed yet", () => {
    const place = { direction: [0, 0, 1], component: "x", remotePoint: [0, 0, 0], secondarySelectionRef: "selection-bottom" };
    const missing = (["static_stress", "steady_state_thermal"] as const).flatMap((type) => [...STUDY_TYPES[type].constraintTypes, ...STUDY_TYPES[type].loadTypes].flatMap((entryType) =>
      boundaryDefinition(entryType).quantities.map(({ key }) => [type, entryType, key] as const)));
    expect(missing.length).toBeGreaterThan(15);
    for (const [type, entryType, key] of missing) {
      const typed = Object.fromEntries(boundaryDefinition(entryType).quantities.map((quantity) => [quantity.key, 5]));
      const { [key]: _missing, ...parameters }: Record<string, unknown> = { ...place, ...typed };
      const isLoad = entryType in LOAD_DEFINITIONS;
      const thermal = type === "steady_state_thermal";
      const input = study({
        type,
        constraints: [thermal ? support("left", { type: "prescribed_temperature", parameters: { value: 1 } }) : support("left"), ...(isLoad ? [] : [support("top", { type: entryType as Constraint["type"], parameters })])],
        loads: [thermal ? load("heat_flux", "right", { value: 1 }, { id: "ok" }) : load("force", "right", { value: 1, direction: [0, 0, -1] }, { id: "ok" }), ...(isLoad ? [load(entryType as Load["type"], "top", parameters)] : [])],
        meshSettings: meshSettings(mesh)
      });
      expect(() => build(input), `${entryType} ${key}`).toThrow(/^(Load|Support) .*(enter a number|stiffness)/);
    }
  });

  test("rejects a study without supports or without loads instead of inventing them", () => {
    expect(() => build(study({ constraints: [], loads: [load("force", "top", { value: 1, direction: [0, 0, 1] })], meshSettings: meshSettings(mesh) }))).toThrow(/Nothing holds the part/);
    expect(() => build(study({ loads: [], meshSettings: meshSettings(mesh) }))).toThrow(/Nothing acts on the part/);
  });
});

describe("positions stored in the viewer frame", () => {
  test("places a remote force where the viewer shows it on an uploaded part", () => {
    // The STEP preview centers the part and scales its longest side to 2.4.
    const scale = 2.4 / LENGTH;
    const displayFrame = { scale, offset: [-LENGTH / 2, -SIDE / 2, -SIDE / 2].map((value) => value * scale) };
    const withPoint = (artifact: Record<string, unknown>) => study({
      // 20 mm beyond the right end, on the axis.
      loads: [load("remote_force", "right", { value: 10, direction: [0, 0, -1], remotePoint: [1.2 + 0.02 * scale, 0, 0] })],
      meshSettings: meshSettings(meshFixture(), artifact)
    });
    const remote = build(withPoint({ displayFrame })).model.loads[0] as { remotePoint: number[] };
    expect(remote.remotePoint[0]).toBeCloseTo(LENGTH + 0.02, 12);
    expect(remote.remotePoint[1]).toBeCloseTo(SIDE / 2, 12);
    expect(remote.remotePoint[2]).toBeCloseTo(SIDE / 2, 12);
    // A mesh stored before the frame was kept cannot place it.
    expect(() => build(withPoint({}))).toThrow(/^Load L1: the mesh does not say where the remote point lies/);
  });
});

describe("payload bodies left out of the mesh", () => {
  test("rests the payload on the face found when meshing, until the payload or its direction changes", () => {
    const payload = load("gravity", "top", { value: 2, units: "kg", direction: [0, 0, -1], payloadObject: { id: "step-object-2" } });
    // The load was made by picking a face of the payload, which is not meshed.
    const payloadSelection = { ...selectionFor("top"), geometryRefs: [{ bodyId: "body-1", entityType: "face" as const, entityId: "step-face-20", label: "Payload face" }] };
    const namedSelections = [...study().namedSelections.filter((entry) => entry.id !== "selection-top"), payloadSelection];
    const artifact = { payloadContacts: [{ loadId: payload.id, payloadKey: payloadContactKey(payload), faceId: FACES.top.id }] };
    const buildPayload = (entry: Load) => build(study({ namedSelections, loads: [entry], meshSettings: meshSettings(meshFixture(), artifact) }));

    const { model } = buildPayload(payload);
    expect(model.loads[0]).toMatchObject({ name: "payloadGravity0", type: "surfaceForce", surfaceSet: FACES.top.id });
    expect((model.loads[0] as { totalForce: number[] }).totalForce[2]).toBeCloseTo(-2 * 9.80665, 9);
    // Another direction rests it somewhere else, which only a new mesh can find.
    expect(() => buildPayload({ ...payload, parameters: { ...payload.parameters, direction: [1, 0, 0] } })).toThrow(/^Load L1: the mesh has no surface for "Payload face"/);
  });
});
