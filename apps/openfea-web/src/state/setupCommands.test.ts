import type { Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { assignMaterialInStudy } from "./materialCommands";
import { setMeshSizingInStudy } from "./meshCommands";
import { updateSolverSettingsInStudy } from "./solverSettings";
import { deriveStudyForType } from "./studyCommands";
import { sampleProject, withGeneratedMesh } from "./testSupport";

const { study } = await sampleProject();

describe("mesh size", () => {
  test("another size discards the mesh that was made at the old one, and going back to a preset clears the typed size", () => {
    const typed = setMeshSizingInStudy(study, { preset: "medium", targetSizeMm: 5.08 }, "US")!;
    expect(typed.study.meshSettings).toEqual({ preset: "medium", targetSizeMm: 5.08, status: "not_started" });
    expect(typed.message).toBe("Element size set to 0.2 in. The next run builds a new mesh.");
    const preset = setMeshSizingInStudy(typed.study, { preset: "medium" }, "US")!;
    expect(preset.study.meshSettings).toEqual({ preset: "medium", status: "not_started" });
    expect(preset.message).toBe("Mesh quality set to medium.");
  });

  test("the size it already has changes nothing", () => {
    expect(setMeshSizingInStudy(study, { preset: study.meshSettings.preset }, "SI")).toBeNull();
  });

  test("a sample that was never meshed can still be run, which builds its mesh", () => {
    const seeded: Study = { ...study, meshSettings: { preset: "medium", status: "complete", summary: { nodes: 42381, elements: 26944, warnings: [] } } };
    expect(setMeshSizingInStudy(seeded, { preset: "fine" }, "SI")!.study.meshSettings).toEqual({ preset: "fine", status: "complete" });
  });
});

describe("materials", () => {
  test("a whole-model material replaces every body's", () => {
    const perBody = assignMaterialInStudy(study, { materialId: "mat-steel", bodyId: "body-1" })!.study;
    expect(perBody.materialAssignments).toHaveLength(2);
    expect(assignMaterialInStudy(perBody, { materialId: "mat-steel" })!.study.materialAssignments).toHaveLength(1);
  });

  test("a body's own material needs a mesh that knows its bodies", () => {
    const { study: next, message } = assignMaterialInStudy(withGeneratedMesh(study), { materialId: "mat-steel", bodyId: "body-1" })!;
    expect(next.meshSettings.status).toBe("not_started");
    expect(message).toContain("Regenerate the mesh");
    const tagged = { ...study, meshSettings: { ...study.meshSettings, summary: { ...study.meshSettings.summary!, artifacts: { actualCoreModel: { model: { elementBlocks: [{ name: "body:body-1" }] } } } } } } as Study;
    expect(assignMaterialInStudy(tagged, { materialId: "mat-steel", bodyId: "body-1" })!.study.meshSettings.status).toBe("complete");
  });

  test("a body's material changes on its own", () => {
    const whole = assignMaterialInStudy(study, { materialId: "mat-steel" })!.study;
    const { study: next, message } = assignMaterialInStudy(whole, { materialId: "mat-pla", parameters: { infillDensity: 35 }, bodyId: "step-object-2" })!;
    expect(message).toMatch(/^PLA Plastic assigned to Body 2\./);
    expect(next.materialAssignments).toEqual([
      whole.materialAssignments[0],
      { id: "assign-material-step-object-2", materialId: "mat-pla", selectionRef: whole.materialAssignments[0]!.selectionRef, bodyId: "step-object-2", parameters: { infillDensity: 35 }, status: "complete" }
    ]);
    const again = assignMaterialInStudy(next, { materialId: "mat-abs", bodyId: "step-object-2" })!.study;
    expect(again.materialAssignments.map((assignment) => [assignment.bodyId, assignment.materialId])).toEqual([[undefined, "mat-steel"], ["step-object-2", "mat-abs"]]);
  });

  test("the one it has already changes nothing", () => {
    const steel = assignMaterialInStudy(study, { materialId: "mat-steel" })!.study;
    expect(assignMaterialInStudy(steel, { materialId: "mat-steel" })).toBeNull();
    const body = assignMaterialInStudy(steel, { materialId: "mat-pla", parameters: { infillDensity: 35 }, bodyId: "step-object-2" })!.study;
    expect(assignMaterialInStudy(body, { materialId: "mat-pla", parameters: { infillDensity: 35 }, bodyId: "step-object-2" })).toBeNull();
    expect(assignMaterialInStudy(body, { materialId: "mat-pla", parameters: { infillDensity: 40 }, bodyId: "step-object-2" })).not.toBeNull();
  });

  test("an unknown material, or a process it cannot be made with, is refused", () => {
    expect(() => assignMaterialInStudy(study, { materialId: "mat-unobtainium" })).toThrow();
    expect(() => assignMaterialInStudy(study, { materialId: "mat-abs", parameters: { manufacturingProcessId: "sla" } })).toThrow(/SLA printing.*not compatible with ABS/i);
    const printed = { manufacturingProcessId: "fdm", printed: true, infillDensity: 35, wallCount: 3, layerOrientation: "z" };
    expect(assignMaterialInStudy(study, { materialId: "mat-abs", parameters: printed })!.study.materialAssignments[0]).toMatchObject({ materialId: "mat-abs", parameters: printed });
  });
});

describe("solver settings", () => {
  const dynamic = deriveStudyForType(study, "dynamic_structural", { id: "d", name: "D" });
  const settings = (patch: Parameters<typeof updateSolverSettingsInStudy>[1], source: Study = dynamic) => updateSolverSettingsInStudy(source, patch).study.solverSettings;

  test("a smaller time step does not store more output", () => {
    expect(settings({ timeStep: 0.0005 })).toMatchObject({ timeStep: 0.0005, outputInterval: 0.005 });
  });

  test("output is never stored more often than the solver steps", () => {
    expect(settings({ timeStep: 0.02 })).toMatchObject({ outputInterval: 0.02 });
    expect(settings({ outputInterval: 0.001 })).toMatchObject({ outputInterval: 0.005 });
    expect(settings({ timeStep: 0.0005, outputInterval: 0.001 })).toMatchObject({ outputInterval: 0.001 });
  });

  test("an output interval from an older file that is shorter than the step is brought up to it by the next edit", () => {
    const legacy = { ...dynamic, solverSettings: { ...dynamic.solverSettings, outputInterval: 0.0001 } } as Study;
    expect(settings({ endTime: 0.2 }, legacy)).toMatchObject({ endTime: 0.2, outputInterval: 0.005 });
  });

  test("the other settings stay as they were", () => {
    expect(settings({ dampingRatio: 0.05 })).toEqual({ ...dynamic.solverSettings, dampingRatio: 0.05 });
  });

  test.each(["dynamic_structural", "harmonic_response"] as const)("another damping of a %s study is an assumption again until it is said to be measured", (type) => {
    const source = deriveStudyForType(study, type, { id: "d", name: "D" });
    const measured = updateSolverSettingsInStudy(source, { dampingRatio: 0.01, dampingMeasured: true } as never).study;
    expect(measured.solverSettings).toMatchObject({ dampingRatio: 0.01, dampingMeasured: true });
    expect(settings({ endTime: 0.2, maximumFrequency: 900 } as never, measured)).toMatchObject({ dampingMeasured: true });
    expect(settings({ dampingRatio: 0.01 }, measured)).toMatchObject({ dampingMeasured: true });
    const changed = settings({ dampingRatio: 0.03 }, measured) as { dampingMeasured?: boolean };
    expect(changed.dampingMeasured).toBeUndefined();
    expect(updateSolverSettingsInStudy(measured, { dampingRatio: 0.03 }).message).toBe("Solver settings updated. The new damping is not marked as measured.");
    expect(updateSolverSettingsInStudy(source, { dampingRatio: 0.03 }).message).toBe("Solver settings updated.");
  });

  test("switching yielding off leaves the study as it was before, so its results are current again", () => {
    const on = updateSolverSettingsInStudy(study, { yielding: true, loadSteps: 20 }).study;
    expect(on.solverSettings).toMatchObject({ yielding: true, loadSteps: 20 });
    expect(updateSolverSettingsInStudy(on, { yielding: undefined, loadSteps: undefined }).study.solverSettings).toEqual(study.solverSettings);
    expect(Object.keys(settings({ yielding: undefined, loadSteps: undefined }, on))).toEqual(Object.keys(study.solverSettings));
  });
});
