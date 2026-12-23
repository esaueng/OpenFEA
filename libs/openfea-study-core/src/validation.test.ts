import { describe, expect, it } from "vitest";
import type { DisplayModel, Study } from "@openfea/schema";
import { STUDY_TYPES, globalBuildAxisToModelAxis, inferCriticalPrintAxis, modelAxisToGlobalBuildAxis, validateStaticStressStudy, validateStudy } from "./index";

describe("validateStaticStressStudy", () => {
  const readyStudy: Study = {
    id: "study-test",
    projectId: "project-test",
    name: "Static Stress",
    type: "static_stress",
    geometryScope: [],
    materialAssignments: [{ id: "assign", materialId: "mat-aluminum-6061", selectionRef: "body", status: "complete" }],
    contacts: [],
    constraints: [{ id: "fixed", type: "fixed", selectionRef: "face", parameters: {}, status: "complete" }],
    namedSelections: [
      {
        id: "face",
        name: "Face",
        entityType: "face",
        geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-1", label: "Face" }],
        fingerprint: "face"
      }
    ],
    loads: [{ id: "force", type: "force", selectionRef: "face", parameters: { value: 500, direction: [0, -1, 0] }, status: "complete" }],
    meshSettings: { preset: "medium", status: "complete", summary: { nodes: 10, elements: 4, warnings: [] } },
    solverSettings: {},
    validation: [],
    runs: []
  };

  it("treats the Bracket Demo as ready", () => {
    expect(validateStaticStressStudy(readyStudy)).toEqual([]);
  });

  it("returns friendly setup messages for missing setup, and none for the mesh, which the run builds", () => {
    const study = {
      ...readyStudy,
      materialAssignments: [],
      constraints: [],
      loads: [],
      meshSettings: { preset: "medium" as const, status: "not_started" as const }
    };

    expect(validateStaticStressStudy(study).map((item) => item.message)).toEqual([
      "Choose what the part is made of.",
      "Choose where the part is held fixed.",
      "Choose where force, pressure, or payload weight is applied."
    ]);
  });

  it("validates every load definition", () => {
    const study = {
      ...readyStudy,
      loads: [
        { id: "bad-value", type: "force" as const, selectionRef: "face", parameters: { value: -1, direction: [0, -1, 0] }, status: "complete" as const },
        { id: "bad-direction", type: "pressure" as const, selectionRef: "face", parameters: { value: 10, direction: [0, 1] }, status: "complete" as const },
        { id: "bad-selection", type: "gravity" as const, selectionRef: "missing", parameters: { value: 9.81, direction: [0, -1, 0] }, status: "complete" as const }
      ]
    };

    expect(validateStaticStressStudy(study).map((item) => item.message)).toEqual([
      "Load bad-value needs a positive finite magnitude.",
      "Load bad-direction needs a 3D direction vector.",
      "Load bad-selection must reference a face selection."
    ]);
  });

  it("says what is missing, and tells a load without a size from one with a wrong size", () => {
    const load = (id: string, parameters: Record<string, unknown>) => ({ id, type: "force" as const, selectionRef: "face", parameters: { direction: [0, -1, 0], units: "N", ...parameters }, status: "complete" as const });
    const problems = (study: Study) => validateStudy(study).map(({ message, step, entryId, missing }) => ({ message, step, entryId, missing }));
    expect(problems({ ...readyStudy, loads: [load("no-size", {}), load("wrong-size", { value: -1 })] })).toEqual([
      { message: "Load no-size has no force yet.", step: "loads", entryId: "no-size", missing: "size" },
      { message: "Load wrong-size needs a positive finite magnitude.", step: "loads", entryId: "wrong-size", missing: undefined }
    ]);
    expect(problems({ ...readyStudy, materialAssignments: [], constraints: [], loads: [] }).map(({ step, missing }) => [step, missing])).toEqual([["material", "material"], ["supports", "support"], ["loads", "load"]]);
  });

  it("requires each load to belong to exactly one structurally shared load case", () => {
    const study: Study = {
      ...readyStudy,
      loadCases: [
        { id: "case-a", name: "Case A", enabled: false, loadIds: ["force", "missing"] },
        { id: "case-b", name: "Case B", enabled: false, loadIds: ["force"] }
      ],
      loadCombinations: [{ id: "combo", name: "Bad combo", enabled: true, factors: [{ caseId: "missing-case", factor: 1 }] }]
    };

    expect(validateStaticStressStudy(study).map((item) => item.message)).toEqual(expect.arrayContaining([
      "Load case Case A references unknown load missing.",
      "Load force belongs to more than one load case.",
      "Enable at least one non-empty load case.",
      "Load case Bad combo is made of a load case that does not exist (missing-case)."
    ]));
  });

  it("validates prescribed-displacement supports instead of blocking them", () => {    // Decision 1 (plans/029): prescribed displacement is implemented end to
    // end, so the validator checks value/component instead of refusing.
    const study: Study = {
      ...readyStudy,
      constraints: [{ id: "pd-1", type: "prescribed_displacement", selectionRef: "face", parameters: { value: 0.5, units: "mm", component: "z" }, status: "complete" }]
    };

    expect(validateStudy(study)).toEqual([]);
    expect(validateStudy({ ...study, type: "modal_analysis", solverSettings: { modeCount: 6 } } as Study)).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ id: "validation-support-unsupported-pd-1" })])
    );
    const bad: Study = {
      ...readyStudy,
      constraints: [{ id: "pd-2", type: "prescribed_displacement", selectionRef: "face", parameters: {}, status: "complete" }]
    };
    expect(validateStudy(bad).map((item) => item.id)).toEqual(
      expect.arrayContaining(["validation-support-value-pd-2", "validation-support-component-pd-2"])
    );
  });

  it("accepts symmetry and per-component fixed supports and flags an empty component list (plan 036 R1.4)", () => {
    const study: Study = {
      ...readyStudy,
      constraints: [
        { id: "fs-xz", type: "fixed", selectionRef: "face", parameters: { components: ["x", "z"] }, status: "complete" },
        { id: "sym", type: "symmetry", selectionRef: "face", parameters: {}, status: "complete" }
      ]
    };
    expect(validateStudy(study)).toEqual([]);
    const bad: Study = { ...readyStudy, constraints: [{ id: "fs-none", type: "fixed", selectionRef: "face", parameters: { components: [] }, status: "complete" }] };
    expect(validateStudy(bad).map((item) => item.id)).toContain("validation-support-components-fs-none");
  });

  it("accepts an elastic foundation that holds every direction and refuses one that cannot (plan 036 R1.5)", () => {
    const elastic = (normalStiffness: number, tangentialStiffness: number): Study["constraints"][number] =>
      ({ id: "es", type: "elastic_support", selectionRef: "face", parameters: { normalStiffness, tangentialStiffness, units: "N/m^3" }, status: "complete" });
    expect(validateStudy({ ...readyStudy, constraints: [elastic(5e7, 2e7)] })).toEqual([]);
    const ids = (study: Study) => validateStudy(study).map((item) => item.id);
    expect(ids({ ...readyStudy, constraints: [elastic(5e7, 0)] })).toContain("validation-elastic-support-rigid-body");
    expect(ids({ ...readyStudy, constraints: [elastic(0, 0)] })).toContain("validation-support-stiffness-es");
    // A normal-only foundation beside a fixed support is fine.
    expect(ids({ ...readyStudy, constraints: [elastic(5e7, 0), { id: "fs", type: "fixed", selectionRef: "face", parameters: {}, status: "complete" }] })).toEqual([]);
  });

  it("flags an enabled load case that carries no loads", () => {
    // 2026-09 review D10: an empty enabled case solved to numerical noise and
    // was reported as "Unlikely to yield" with a safety factor of 2.8e12.
    const study: Study = {
      ...readyStudy,
      loadCases: [
        { id: "case-default", name: "Default", enabled: true, loadIds: ["force"] },
        { id: "case-2", name: "Case 2", enabled: true, loadIds: [] }
      ]
    };

    expect(validateStaticStressStudy(study).map((item) => item.message)).toEqual([
      "Load case Case 2 is enabled but has no loads. Add a load to it or disable it."
    ]);
    // A disabled empty case is fine, and so is an empty Default case before any load exists.
    expect(validateStaticStressStudy({ ...study, loadCases: [study.loadCases![0]!, { ...study.loadCases![1]!, enabled: false }] })).toEqual([]);
  });

  it("judges a load case of loads with factors as any other, and none that only holds a load for it", () => {
    const study: Study = {
      ...readyStudy,
      loadCases: [{ id: "load:force", name: "force", enabled: false, loadIds: ["force"] }],
      loadCombinations: [{ id: "storm", name: "Storm", enabled: true, factors: [{ caseId: "load:force", factor: 1.5 }] }]
    };
    const messages = (enabled: boolean, factor: number) => validateStudy({ ...study, loadCombinations: [{ ...study.loadCombinations![0]!, enabled, factors: [{ caseId: "load:force", factor }] }] }).map((item) => item.message);

    expect(messages(true, 1.5)).toEqual([]);
    expect(messages(false, 1.5)).toEqual(["Enable at least one non-empty load case."]);
    expect(messages(true, 0)).toEqual(["Enable at least one non-empty load case.", "Load case Storm is enabled but has no loads. Add a load to it or disable it."]);
  });

  it("rejects a zero-length load direction", () => {
    const study = {
      ...readyStudy,
      loads: [{ ...readyStudy.loads[0]!, parameters: { value: 500, direction: [0, 0, 0] } }]
    };

    expect(validateStaticStressStudy(study).map((item) => item.message)).toEqual([
      "Load force needs a 3D direction vector."
    ]);
    expect(inferCriticalPrintAxis(study, [{ selectionId: "face", entityId: "face-1", center: [1, 0, 0] }])).toBeUndefined();
  });

  it("validates advanced load selection and static-only contracts", () => {
    const selections = [
      ...readyStudy.namedSelections,
      { id: "face-b", name: "Face B", entityType: "face" as const, geometryRefs: [{ bodyId: "body", entityType: "face" as const, entityId: "face-2", label: "Face B" }], fingerprint: "face-b" },
      { id: "body", name: "Body", entityType: "body" as const, geometryRefs: [{ bodyId: "body", entityType: "body" as const, entityId: "body", label: "Body" }], fingerprint: "body" }
    ];
    const advanced: Study = {
      ...readyStudy,
      namedSelections: selections,
      loads: [
        { id: "traction", type: "surface_traction", selectionRef: "face", parameters: { value: 10, direction: [1, 0, 0] }, status: "complete" },
        { id: "volume", type: "volume_force", selectionRef: "body", parameters: { value: 10, direction: [0, -1, 0] }, status: "complete" },
        { id: "remote", type: "remote_force", selectionRef: "face", parameters: { value: 10, direction: [0, 0, -1], remotePoint: [0, 0, 0] }, status: "complete" },
        { id: "preload", type: "bolt_preload", selectionRef: "face", parameters: { value: 10, direction: [1, 0, 0], secondarySelectionRef: "face-b" }, status: "complete" }
      ]
    };

    expect(validateStaticStressStudy(advanced)).toEqual([]);
    const alone: Study = { ...advanced, loads: [{ id: "preload", type: "bolt_preload", selectionRef: "face", parameters: { value: 10, direction: [1, 0, 0] }, status: "complete" }] };
    expect(validateStaticStressStudy(alone).map((diagnostic) => diagnostic.message)).toEqual(["Load preload has no opposing face yet."]);
    const dynamic = {
      ...advanced,
      name: "Dynamic",
      type: "dynamic_structural" as const,
      solverSettings: {
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.01,
        outputInterval: 0.01,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration" as const,
        loadProfile: "ramp" as const
      }
    };
    expect(validateStudy(dynamic).map((diagnostic) => diagnostic.message)).toContain("Load preload is an equivalent bolt preload and is static-only.");
  });

  it("retains the dominant bending span when the cantilever clamp normal follows the span", () => {
    const study: Study = {
      ...readyStudy,
      constraints: [{ id: "fixed", type: "fixed", selectionRef: "selection-fixed-face", parameters: {}, status: "complete" }],
      namedSelections: [
        {
          id: "selection-fixed-face",
          name: "Fixed end face",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-base-left", label: "Fixed end face" }],
          fingerprint: "fixed"
        },
        {
          id: "selection-load-face",
          name: "Free end load face",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-load-top", label: "Free end load face" }],
          fingerprint: "load"
        }
      ],
      loads: [{
        id: "load-free-end",
        type: "force",
        selectionRef: "selection-load-face",
        parameters: { value: 500, direction: [0, 0, -1] },
        status: "complete"
      }]
    };

    expect(inferCriticalPrintAxis(study, [
      { selectionId: "selection-fixed-face", entityId: "face-base-left", center: [-1.8, 0.18, 0] },
      { selectionId: "selection-load-face", entityId: "face-load-top", center: [1.75, 0.18, 0] }
    ])).toBe("x");
  });

  it("ranks pressures with the solver's unit reading (missing label is Pa, labels are case-insensitive)", () => {
    // A 10 N force bending about x competes with a pressure on a 1 cm² face bending about y.
    // The pressure only wins when it is read as 1e6 Pa (100 N), never as 1000 kPa from a missing label.
    const studyWithPressure = (parameters: Record<string, unknown>): Study => ({
      ...readyStudy,
      constraints: [{ id: "fixed", type: "fixed", selectionRef: "support", parameters: {}, status: "complete" }],
      namedSelections: [],
      loads: [
        { id: "force", type: "force", selectionRef: "force-face", parameters: { value: 10, direction: [0, 0, -1] }, status: "complete" },
        { id: "pressure", type: "pressure", selectionRef: "pressure-face", parameters: { ...parameters, direction: [0, 0, -1] }, status: "complete" }
      ]
    });
    const faces = [
      { selectionId: "support", center: [0, 0, 0] as [number, number, number] },
      { selectionId: "force-face", center: [1, 0, 0] as [number, number, number] },
      { selectionId: "pressure-face", center: [0, 1, 0] as [number, number, number], areaM2: 1e-4 }
    ];

    expect(inferCriticalPrintAxis(studyWithPressure({ value: 1000 }), faces)).toBe("x");
    expect(inferCriticalPrintAxis(studyWithPressure({ value: 1, units: "mpa" }), faces)).toBe("y");
    expect(inferCriticalPrintAxis(studyWithPressure({ value: 1000, units: "kPa" }), faces)).toBe("y");
  });

  it("removes the force-parallel span before choosing the bracket bending axis", () => {
    const bracketStudy: Study = {
      ...readyStudy,
      constraints: [{ id: "fixed", type: "fixed", selectionRef: "selection-fixed-face", parameters: {}, status: "complete" }],
      namedSelections: [
        {
          id: "selection-fixed-face",
          name: "Fixed base face",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-base", label: "Fixed base face" }],
          fingerprint: "fixed"
        },
        {
          id: "selection-load-face",
          name: "Top load face",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-load", label: "Top load face" }],
          fingerprint: "load"
        }
      ],
      loads: [{
        id: "load-downward",
        type: "force",
        selectionRef: "selection-load-face",
        // Stored sample-model -Y renders and solves as user-facing global -Z.
        parameters: { value: 500, direction: [0, -1, 0] },
        status: "complete"
      }]
    };
    const faces = [
      { selectionId: "selection-fixed-face", entityId: "face-base", center: [0.65, 0.02, 0.58] },
      { selectionId: "selection-load-face", entityId: "face-load", center: [-1.18, 2.53, 0] }
    ] satisfies Parameters<typeof inferCriticalPrintAxis>[1];

    expect(inferCriticalPrintAxis(bracketStudy, faces)).toBe("x");
    expect(inferCriticalPrintAxis({
      ...bracketStudy,
      loads: [{ ...bracketStudy.loads[0]!, parameters: { value: 500, direction: [0, 1, 0] } }]
    }, faces)).toBe("x");
  });

  it("uses the span axis for axial loads regardless of force sign", () => {
    const axialStudy: Study = {
      ...readyStudy,
      constraints: [{ id: "fixed", type: "fixed", selectionRef: "selection-fixed-face", parameters: {}, status: "complete" }],
      namedSelections: [
        {
          id: "selection-fixed-face",
          name: "Fixed end face",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-fixed", label: "Fixed end face" }],
          fingerprint: "fixed"
        },
        {
          id: "selection-load-face",
          name: "Axial load face",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-load", label: "Axial load face" }],
          fingerprint: "load"
        }
      ],
      loads: [{
        id: "load-axial",
        type: "force",
        selectionRef: "selection-load-face",
        parameters: { value: 500, direction: [0, -1, 0] },
        status: "complete"
      }]
    };
    const faces = [
      { selectionId: "selection-fixed-face", entityId: "face-fixed", center: [0, 0, 0] },
      { selectionId: "selection-load-face", entityId: "face-load", center: [0, 3, 0] }
    ] satisfies Parameters<typeof inferCriticalPrintAxis>[1];

    expect(inferCriticalPrintAxis(axialStudy, faces)).toBe("y");
    expect(inferCriticalPrintAxis({
      ...axialStudy,
      loads: [{ ...axialStudy.loads[0]!, parameters: { value: 500, direction: [0, 1, 0] } }]
    }, faces)).toBe("y");
  });

  it("uses force magnitude when competing load paths govern different axes", () => {
    const competingStudy: Study = {
      ...readyStudy,
      constraints: [{ id: "fixed", type: "fixed", selectionRef: "selection-fixed", parameters: {}, status: "complete" }],
      namedSelections: [
        {
          id: "selection-fixed",
          name: "Fixed face",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-fixed", label: "Fixed face" }],
          fingerprint: "fixed"
        },
        {
          id: "selection-x",
          name: "X load face",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-x", label: "X load face" }],
          fingerprint: "x"
        },
        {
          id: "selection-y",
          name: "Y load face",
          entityType: "face",
          geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-y", label: "Y load face" }],
          fingerprint: "y"
        }
      ],
      loads: [
        { id: "load-x", type: "force", selectionRef: "selection-x", parameters: { value: 10, direction: [0, 0, -1] }, status: "complete" },
        { id: "load-y", type: "force", selectionRef: "selection-y", parameters: { value: 100, direction: [0, 0, -1] }, status: "complete" }
      ]
    };
    const faces = [
      { selectionId: "selection-fixed", entityId: "face-fixed", center: [0, 0, 0] },
      { selectionId: "selection-x", entityId: "face-x", center: [4, 0, 0] },
      { selectionId: "selection-y", entityId: "face-y", center: [0, 2, 0] }
    ] satisfies Parameters<typeof inferCriticalPrintAxis>[1];

    expect(inferCriticalPrintAxis(competingStudy, faces)).toBe("y");
    expect(inferCriticalPrintAxis({
      ...competingStudy,
      loads: [
        { ...competingStudy.loads[0]!, parameters: { value: 100, direction: [0, 0, -1] } },
        { ...competingStudy.loads[1]!, parameters: { value: 10, direction: [0, 0, -1] } }
      ]
    }, faces)).toBe("x");

    expect(inferCriticalPrintAxis({
      ...competingStudy,
      loads: [
        { ...competingStudy.loads[0]!, parameters: { value: 100, units: "N", direction: [0, 0, -1] } },
        { ...competingStudy.loads[1]!, type: "gravity", parameters: { value: 30, units: "kg", direction: [0, 0, -1] } }
      ]
    }, faces)).toBe("y");

    const facesWithPressureArea = faces.map((face) => face.selectionId === "selection-y" ? { ...face, areaM2: 0.01 } : face);
    expect(inferCriticalPrintAxis({
      ...competingStudy,
      loads: [
        { ...competingStudy.loads[0]!, parameters: { value: 100, units: "N", direction: [0, 0, -1] } },
        { ...competingStudy.loads[1]!, type: "pressure", parameters: { value: 30, units: "kPa", direction: [0, 0, -1] } }
      ]
    }, facesWithPressureArea)).toBe("y");
    expect(inferCriticalPrintAxis({
      ...competingStudy,
      loads: [
        { ...competingStudy.loads[0]!, parameters: { value: 100, units: "N", direction: [0, 0, -1] } },
        { ...competingStudy.loads[1]!, type: "pressure", parameters: { value: 30, units: "kPa", direction: [0, 0, -1] } }
      ]
    }, faces)).toBeUndefined();
  });

  it("round-trips model and global build axes for sample and uploaded frames", () => {
    const sample: DisplayModel = { id: "sample-bracket", name: "Sample bracket", bodyCount: 1, faces: [], orientation: { x: 0, y: 0, z: 0 } };
    expect(modelAxisToGlobalBuildAxis("x", sample)).toBe("x");
    expect(modelAxisToGlobalBuildAxis("y", sample)).toBe("z");
    expect(modelAxisToGlobalBuildAxis("z", sample)).toBe("y");

    const rotatedSample = { ...sample, orientation: { x: 0, y: 0, z: 90 } };
    expect(modelAxisToGlobalBuildAxis("x", rotatedSample)).toBe("y");
    expect(globalBuildAxisToModelAxis("y", rotatedSample)).toBe("x");

    const uploaded = { ...sample, id: "uploaded-step" };
    expect(modelAxisToGlobalBuildAxis("y", uploaded)).toBe("y");
    const rotatedUpload = { ...uploaded, orientation: { x: 0, y: 0, z: 90 } };
    expect(modelAxisToGlobalBuildAxis("x", rotatedUpload)).toBe("y");
    expect(globalBuildAxisToModelAxis("y", rotatedUpload)).toBe("x");
  });

  it("preserves static validation through the generic validator", () => {
    expect(validateStudy(readyStudy)).toEqual([]);
  });

  it("resolves project custom materials and reports dangling material IDs clearly", () => {
    const custom = {
      id: "0ac4dbda-1d37-43c0-b3ac-9d1d2cc28e84",
      name: "Shop aluminum",
      category: "metal" as const,
      youngsModulus: 70e9,
      poissonRatio: 0.33,
      density: 2710,
      yieldStrength: 290e6,
      verification: "user_supplied_unverified" as const
    };
    const customStudy = {
      ...readyStudy,
      materialAssignments: [{ ...readyStudy.materialAssignments[0]!, materialId: custom.id }]
    };
    const unknownStudy = {
      ...readyStudy,
      materialAssignments: [{ ...readyStudy.materialAssignments[0]!, materialId: "deleted-custom-material" }]
    };

    expect(validateStudy(customStudy, [custom])).toEqual([]);
    expect(validateStudy(unknownStudy).map((diagnostic) => diagnostic.message)).toContain('Unknown material "deleted-custom-material".');
  });

  it("validates dynamic structural time settings and required setup", () => {
    const dynamicStudy: Study = {
      ...readyStudy,
      name: "Dynamic",
      type: "dynamic_structural",
      materialAssignments: [],
      constraints: [],
      loads: [],
      meshSettings: { preset: "medium", status: "not_started" },
      solverSettings: {
        startTime: 0.1,
        endTime: 0.1,
        timeStep: 0,
        outputInterval: 0,
        dampingRatio: -0.1,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    };

    expect(validateStudy(dynamicStudy).map((item) => item.message)).toEqual([
      "Choose what the part is made of.",
      "Choose where force, pressure, or payload weight is applied.",
      "Add at least one support for the dynamic run.",
      "Dynamic end time must be greater than start time.",
      "Dynamic time step must be greater than zero.",
      "Dynamic output interval must be greater than zero and no smaller than the time step.",
      "Dynamic damping ratio cannot be negative."
    ]);
  });

  it("rejects an enabled combination that turns a bearing load into a pull", () => {
    const messages = (factor: number, enabled = true) => validateStudy({
      ...readyStudy,
      loads: [{ id: "pin", type: "bearing_load", selectionRef: "face", parameters: { value: 500, direction: [0, -1, 0], label: "BL" }, status: "complete" }],
      loadCases: [{ id: "a", name: "Pin load", enabled: true, loadIds: ["pin"] }],
      loadCombinations: [{ id: "c", name: "Reversed", enabled, factors: [{ caseId: "a", factor }] }]
    }).map((item) => item.message);

    expect(messages(1.5)).toEqual([]);
    expect(messages(0)).toEqual(["Load case Reversed is enabled but has no loads. Add a load to it or disable it."]);
    expect(messages(-1, false)).toEqual([]);
    expect(messages(-1)).toEqual([expect.stringMatching(/^Load case Reversed multiplies bearing load BL by a negative factor, but it can only push\./)]);
  });

  it("rejects an enabled combination that turns a bolt preload into a push", () => {
    const messages = (factor: number) => validateStudy({
      ...readyStudy,
      loads: [{ id: "bolt", type: "bolt_preload", selectionRef: "face", parameters: { value: 500, axis: [0, -1, 0], secondarySelectionRef: "face", label: "BP" }, status: "complete" }],
      loadCases: [{ id: "a", name: "Tight", enabled: true, loadIds: ["bolt"] }],
      loadCombinations: [{ id: "c", name: "Reversed", enabled: true, factors: [{ caseId: "a", factor }] }]
    }).map((item) => item.message).filter((message) => message.includes("negative factor"));

    expect(messages(1.5)).toEqual([]);
    expect(messages(-1)).toEqual(["Load case Reversed multiplies bolt preload BP by a negative factor, but it can only clamp. Use a positive factor."]);
  });

  it("rejects a bearing load in a study whose loads swing or heat", () => {
    const loads: Study["loads"] = [{ id: "pin", type: "bearing_load", selectionRef: "face", parameters: { value: 500, direction: [0, -1, 0] }, status: "complete" }];
    for (const type of ["harmonic_response", "steady_state_thermal"] as const) {
      const messages = validateStudy({ ...readyStudy, type, solverSettings: STUDY_TYPES[type].defaultSettings(), loads } as Study).map((item) => item.message);
      expect(messages).toContain("Load pin is a bearing load, which can only push. It applies to static, dynamic and buckling studies only.");
    }
    expect(validateStudy({ ...readyStudy, loads })).toEqual([]);
  });

  it("rejects combinations on dynamic studies", () => {
    const dynamicStudy: Study = {
      ...readyStudy,
      type: "dynamic_structural",
      loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: ["force"] }],
      loadCombinations: [{ id: "combo", name: "Not supported", enabled: true, factors: [{ caseId: "case-default", factor: 1 }] }],
      solverSettings: {
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.01,
        outputInterval: 0.01,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    };

    expect(validateStudy(dynamicStudy).map((item) => item.message)).toContain("Load case Not supported has a load with a factor, or one that another load case has too, which a dynamic study cannot solve.");
  });

  it("rejects dynamic time settings that request an excessive number of integration steps", () => {
    const dynamicStudy: Study = {
      ...readyStudy,
      name: "Dynamic",
      type: "dynamic_structural",
      solverSettings: {
        startTime: 0,
        endTime: 1_000_000_000,
        timeStep: 0.005,
        outputInterval: 0.005,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp"
      }
    };

    expect(validateStudy(dynamicStudy).map((item) => item.message)).toEqual([
      "Dynamic run would need more than 2,000,000 integration steps. Increase the time step or shorten the time range."
    ]);
  });

  it("asks for a support in a dynamic run also with free motion enabled, as the solver does", () => {
    const dynamicStudy: Study = {
      ...readyStudy,
      name: "Dynamic",
      type: "dynamic_structural",
      constraints: [],
      solverSettings: {
        startTime: 0,
        endTime: 0.1,
        timeStep: 0.005,
        outputInterval: 0.005,
        dampingRatio: 0.02,
        integrationMethod: "newmark_average_acceleration",
        loadProfile: "ramp",
        allowFreeMotion: true
      }
    };

    expect(validateStudy(dynamicStudy).map(({ id }) => id)).toEqual(["validation-dynamic-support"]);
    expect(validateStudy({ ...dynamicStudy, constraints: readyStudy.constraints })).toEqual([]);
  });
});

describe("per-body materials (plan 036 R1.3)", () => {
  const study: Study = {
    id: "study-bodies",
    projectId: "project-test",
    name: "Assembly",
    type: "static_stress",
    geometryScope: [],
    materialAssignments: [
      { id: "b1", materialId: "mat-steel", selectionRef: "body", bodyId: "step-object-1", status: "complete" }
    ],
    contacts: [],
    constraints: [{ id: "fixed", type: "fixed", selectionRef: "face", parameters: {}, status: "complete" }],
    namedSelections: [
      { id: "face", name: "Face", entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-1", label: "Face" }], fingerprint: "face" }
    ],
    loads: [{ id: "force", type: "force", selectionRef: "face", parameters: { value: 500, direction: [0, -1, 0] }, status: "complete" }],
    meshSettings: { preset: "medium", status: "complete", summary: { nodes: 10, elements: 4, warnings: [] } },
    solverSettings: {},
    validation: [],
    runs: []
  };
  const bodyIds = ["step-object-1", "step-object-2"];

  it("blocks the run until every body has a material", () => {
    for (const type of ["static_stress", "dynamic_structural", "modal_analysis", "steady_state_thermal"] as const) {
      const diagnostics = validateStudy({ ...study, type } as Study, [], { bodyIds });
      expect(diagnostics.filter((item) => item.id.startsWith("validation-material")), type).toEqual([
        expect.objectContaining({ id: "validation-material-body-step-object-2", message: "Choose what Body 2 is made of." })
      ]);
    }
  });

  it("accepts a whole-model default as every unassigned body's material", () => {
    const withDefault = { ...study, materialAssignments: [...study.materialAssignments, { id: "all", materialId: "mat-aluminum-6061", selectionRef: "body", status: "complete" as const }] };
    expect(validateStaticStressStudy(withDefault, [], { bodyIds })).toEqual([]);
  });

  it("keeps single-material studies exactly as before", () => {
    const legacy = { ...study, materialAssignments: [{ id: "assign", materialId: "mat-steel", selectionRef: "body", status: "complete" as const }] };
    expect(validateStaticStressStudy(legacy, [], { bodyIds })).toEqual(validateStaticStressStudy(legacy));
    expect(validateStaticStressStudy(legacy)).toEqual([]);
  });
});

describe("multi-face BCs (Decision 2)", () => {
  const readyStudy: Study = {
    id: "study-test",
    projectId: "project-test",
    name: "Static Stress",
    type: "static_stress",
    geometryScope: [],
    materialAssignments: [{ id: "assign", materialId: "mat-aluminum-6061", selectionRef: "body", status: "complete" }],
    contacts: [],
    constraints: [{ id: "fixed", type: "fixed", selectionRef: "face-a", selectionRefs: ["face-b"], parameters: {}, status: "complete" }],
    namedSelections: [
      { id: "face-a", name: "Face A", entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-1", label: "A" }], fingerprint: "a" },
      { id: "face-b", name: "Face B", entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "face-2", label: "B" }], fingerprint: "b" }
    ],
    loads: [{ id: "force", type: "force", selectionRef: "face-a", selectionRefs: ["face-b"], parameters: { value: 500, direction: [0, -1, 0] }, status: "complete" }],
    meshSettings: { preset: "medium", status: "complete", summary: { nodes: 10, elements: 4, warnings: [] } },
    solverSettings: {},
    validation: [],
    runs: []
  };

  it("accepts one support/load spanning two faces", () => {
    expect(validateStudy(readyStudy)).toEqual([]);
  });

  it("rejects a multi-face entry with a missing face", () => {
    const bad: Study = {
      ...readyStudy,
      loads: [{ ...readyStudy.loads[0]!, selectionRefs: ["face-missing"] }]
    };
    expect(validateStudy(bad).map((item) => item.id)).toContain("validation-load-selection-force");
  });

  it("keeps single-face studies valid (round-trip)", () => {
    const single: Study = {
      ...readyStudy,
      constraints: [{ id: "fixed", type: "fixed", selectionRef: "face-a", parameters: {}, status: "complete" }],
      loads: [{ id: "force", type: "force", selectionRef: "face-a", parameters: { value: 500, direction: [0, -1, 0] }, status: "complete" }]
    };
    expect(validateStudy(single)).toEqual([]);
  });
});
