import { describe, expect, test } from "vitest";
import { StudySchema, type Study } from "@openfea/schema";

import { TET4_BENDING_LOCKING_NOTE, runAdvisoriesForStudy, tet4BendingLockingApplies } from "./runAdvisories";

const SLENDER = { dimensions: { x: 1000, y: 20, z: 20, units: "mm" } };
const PLATE = { dimensions: { x: 200, y: 200, z: 5, units: "mm" } };
const BLOCK = { dimensions: { x: 200, y: 100, z: 100, units: "mm" } };

function study(type: Study["type"], options: { nodes?: number; elementOrder?: 1 | 2; modeCount?: number } = {}): Study {
  const meshed = options.nodes !== undefined;
  return StudySchema.parse({
    id: "study-advisory",
    projectId: "project-advisory",
    name: "Advisory",
    type,
    geometryScope: [],
    materialAssignments: [],
    namedSelections: [],
    contacts: [],
    constraints: [],
    loads: [],
    meshSettings: meshed
      ? { preset: "medium", status: "complete", summary: { nodes: options.nodes, elements: options.nodes, warnings: [], source: "wasm_gmsh", ...(options.elementOrder ? { density: { elementOrder: options.elementOrder } } : {}) } }
      : { preset: "medium", status: "not_started" },
    solverSettings: { ...(options.elementOrder ? { elementOrder: options.elementOrder } : {}), ...(options.modeCount ? { modeCount: options.modeCount } : {}) },
    validation: [],
    runs: []
  });
}

const ids = (advisories: ReturnType<typeof runAdvisoriesForStudy>) => advisories.map((advisory) => advisory.id);

describe("long-run warning", () => {
  const transient = { startTime: 0, endTime: 5, timeStep: 0.001, outputInterval: 0.005, dampingRatio: 0.02, integrationMethod: "newmark_average_acceleration", loadProfile: "ramp" };

  test("appears with the range and what shortens the run when a run takes long", () => {
    const long = { ...study("dynamic_structural", { nodes: 20_000, elementOrder: 2 }), solverSettings: transient } as Study;
    const warning = runAdvisoriesForStudy(long, BLOCK).find((advisory) => advisory.id === "long-run");
    expect(warning?.tone).toBe("warning");
    expect(warning?.text).toMatch(/estimated to take about \d+/);
    expect(warning?.text).toContain("a longer output interval");
  });

  test.each([["compact", BLOCK], ["slender", SLENDER]] as const)("does not appear for an ordinary static study of a %s part", (_name, model) => {
    expect(ids(runAdvisoriesForStudy(study("static_stress", { nodes: 50_000, elementOrder: 2 }), model))).not.toContain("long-run");
  });

  test("does not appear before a mesh exists (no size to estimate from)", () => {
    expect(ids(runAdvisoriesForStudy(study("static_stress"), SLENDER))).not.toContain("long-run");
  });
});

describe("Tet4 bending-locking note", () => {
  test.each(["static_stress", "modal_analysis"] as const)("appears for a slender Tet4 %s study", (type) => {
    const note = runAdvisoriesForStudy(study(type, { nodes: 2_000, elementOrder: 1 }), SLENDER).find((advisory) => advisory.id === "tet4-bending-locking");
    expect(note?.tone).toBe("note");
    expect(note?.text).toContain(TET4_BENDING_LOCKING_NOTE);
    expect(note?.text).toContain("5–14%");
  });

  test("appears for a thin plate, which the bounding box also reads as slender", () => {
    expect(ids(runAdvisoriesForStudy(study("static_stress", { nodes: 2_000, elementOrder: 1 }), PLATE))).toContain("tet4-bending-locking");
  });

  test("uses the requested order before meshing", () => {
    expect(ids(runAdvisoriesForStudy(study("static_stress", { elementOrder: 1 }), SLENDER))).toContain("tet4-bending-locking");
    // Default request is quadratic.
    expect(ids(runAdvisoriesForStudy(study("static_stress"), SLENDER))).not.toContain("tet4-bending-locking");
  });

  test("does not appear for a large quadratic modal mesh, which is solved as it is", () => {
    expect(ids(runAdvisoriesForStudy(study("modal_analysis", { nodes: 40_000, elementOrder: 2 }), SLENDER))).not.toContain("tet4-bending-locking");
  });

  test.each([
    ["Tet10", study("static_stress", { nodes: 2_000, elementOrder: 2 }), SLENDER],
    ["a compact part", study("static_stress", { nodes: 2_000, elementOrder: 1 }), BLOCK],
    ["dynamic", study("dynamic_structural", { nodes: 2_000, elementOrder: 1 }), SLENDER],
    ["thermal", study("steady_state_thermal", { nodes: 2_000, elementOrder: 1 }), SLENDER],
    ["unknown extents", study("static_stress", { nodes: 2_000, elementOrder: 1 }), {}]
  ] as const)("does not appear for %s", (_label, candidate, model) => {
    expect(ids(runAdvisoriesForStudy(candidate, model))).not.toContain("tet4-bending-locking");
  });

  test("rule table", () => {
    expect(tet4BendingLockingApplies({ analysis: "static", elementOrder: "Tet4", aspectRatio: 20 })).toBe(true);
    expect(tet4BendingLockingApplies({ analysis: "static", elementOrder: "Tet4", aspectRatio: 19.9 })).toBe(false);
    expect(tet4BendingLockingApplies({ analysis: "modal", elementOrder: "Tet10", aspectRatio: 50 })).toBe(false);
    expect(tet4BendingLockingApplies({ analysis: "static", elementOrder: "Tet4", aspectRatio: null })).toBe(false);
  });
});

describe("a load that goes straight into a support", () => {
  const face = (id: string) => ({ id: `s-${id}`, name: id, entityType: "face" as const, geometryRefs: [{ bodyId: "body", entityType: "face" as const, entityId: id, label: id }], fingerprint: id });
  const load = (id: string, type: Study["loads"][number]["type"], ...faces: string[]) => ({ id, type, selectionRef: `s-${faces[0]}`, selectionRefs: faces.slice(1).map((name) => `s-${name}`), parameters: { label: id.toUpperCase(), value: 1, direction: [0, 0, -1] }, status: "complete" as const });
  const advice = (patch: Partial<Study>, type: Study["type"] = "static_stress") => runAdvisoriesForStudy({
    ...study(type),
    namedSelections: ["base", "end"].map(face),
    constraints: [{ id: "c", type: "fixed", selectionRef: "s-base", parameters: {}, status: "complete" }],
    ...patch
  } as Study, BLOCK).find(({ id }) => id === "load-on-support")?.text;

  test("is named, in static and dynamic studies", () => {
    expect(advice({ loads: [load("l1", "force", "base"), load("l2", "force", "end")] })).toMatch(/^L1 acts on a face that is fixed/);
    expect(advice({ loads: [load("l1", "pressure", "base")] }, "dynamic_structural")).toMatch(/^L1 /);
    expect(advice({ loads: [load("l1", "force", "base"), load("l2", "pressure", "base")] })).toMatch(/^L1, L2 act on faces/);
  });

  test("is not a load that also acts elsewhere, or one the support holds in some directions only", () => {
    expect(advice({ loads: [load("l1", "force", "base", "end")] })).toBeUndefined();
    expect(advice({ loads: [load("l1", "bolt_preload", "base")] })).toBeUndefined();
    expect(advice({ loads: [load("l1", "force", "base")], constraints: [{ id: "c", type: "fixed", selectionRef: "s-base", parameters: { components: ["y"] }, status: "complete" }] })).toBeUndefined();
    expect(advice({ loads: [load("l1", "force", "base")], constraints: [{ id: "c", type: "prescribed_displacement", selectionRef: "s-base", parameters: { component: "z", value: 0 }, status: "complete" }] as Study["constraints"] })).toBeUndefined();
  });
});
