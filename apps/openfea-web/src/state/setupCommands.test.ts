import { ProjectSchema, type Load, type Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { addLoadToStudy, loadOnHoleFaces, removeLoadFromStudy, updateLoadInStudy, type AddLoadInput } from "./loadCommands";
import { assignMaterialInStudy } from "./materialCommands";
import { setMeshSizingInStudy } from "./meshCommands";
import { updateSolverSettingsInStudy } from "./solverSettings";
import { deriveStudyForType } from "./studyCommands";
import { facesThatStay } from "./studyEdit";
import type { SupportOptions } from "../supportEntries";
import { addSupportToStudy, updateSupportInStudy } from "./supportCommands";
import { sampleProject, withGeneratedMesh } from "./testSupport";

const { project, displayModel, study } = await sampleProject();
const face = (id: string) => displayModel.faces.find((item) => item.id === id)!;

function added(edit: ReturnType<typeof addSupportToStudy>): Study {
  if ("rejected" in edit) throw new Error(edit.rejected);
  return edit.study;
}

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

describe("supports", () => {
  test("a fixed support goes on every picked face", () => {
    const next = added(addSupportToStudy(study, { selectionRef: "selection-web-face", selectionRefs: ["selection-base-face", "selection-web-face", ""] }));
    expect(next.constraints.at(-1)).toMatchObject({ type: "fixed", selectionRef: "selection-web-face", selectionRefs: ["selection-base-face"], parameters: { label: "FS 2" } });
  });

  test("a temperature keeps the additional faces it was added to", () => {
    // They used to be dropped, so only the first face was held at the temperature.
    const thermal = deriveStudyForType(study, "steady_state_thermal", { id: "t", name: "T" });
    const next = added(addSupportToStudy(thermal, { selectionRef: "selection-web-face", selectionRefs: ["selection-base-face"], options: { type: "prescribed_temperature", value: 80 } }));
    expect(next.constraints[0]).toMatchObject({ selectionRefs: ["selection-base-face"], parameters: { value: 80, units: "°C" } });
  });

  test.each<[SupportOptions["type"], Omit<SupportOptions, "type">, object]>([
    ["prescribed_displacement", { value: 0.2, component: "x" }, { value: 0.2, units: "mm", component: "x" }],
    ["prescribed_temperature", {}, { value: 20, units: "°C" }],
    ["elastic_support", { normalStiffness: 1e9, tangentialStiffness: 5e8 }, { normalStiffness: 1e9, tangentialStiffness: 5e8 }],
    ["symmetry", {}, {}],
    ["fixed", { components: ["z"] }, { components: ["z"] }]
  ])("a %s support states its values and units", (type, options, parameters) => {
    const next = added(addSupportToStudy(study, { selectionRef: "selection-web-face", options: { ...options, type } }));
    expect(next.constraints.at(-1)?.parameters).toMatchObject(parameters);
  });

  test("the same support on the same named selection is refused with a reason", () => {
    const named: Study = { ...study, namedSelections: [...study.namedSelections, { ...study.namedSelections.find((item) => item.id === "selection-web-face")!, id: "selection-named-1", name: "Mount" }] };
    const input = { selectionRef: "selection-web-face", boundNamedSelectionId: "selection-named-1" };
    const once = added(addSupportToStudy(named, input));
    expect(once.constraints.at(-1)?.selectionRef).toBe("selection-named-1");
    expect(addSupportToStudy(once, input)).toEqual({ rejected: "Mount already has this support. Edit or remove it in the list." });
  });

  test("moving a support to a face without a selection creates one", () => {
    const bare: Study = { ...study, namedSelections: study.namedSelections.filter((item) => item.id !== "selection-face-rib-side") };
    const { study: next, message } = updateSupportInStudy(bare, bare.constraints[0]!, face("face-rib-side"));
    const selection = next.namedSelections.find((item) => item.id === next.constraints[0]?.selectionRef);
    expect(selection?.geometryRefs[0]?.entityId).toBe("face-rib-side");
    expect(message).toBe(`Support moved to ${face("face-rib-side").label}.`);
    expect(bare.namedSelections).not.toContain(selection);
  });
});

describe("loads", () => {
  const input = (patch: Partial<AddLoadInput> = {}): AddLoadInput => ({
    type: "force", value: 250, selectionRef: "selection-web-face", direction: "-Z", selectedFace: null, selectedLoadPoint: null, selectedPayloadObject: null, displayModel, ...patch
  });

  test("a new load joins the first load case, and leaves it when removed", () => {
    const next = addLoadToStudy(study, input())!.study;
    const load = next.loads.at(-1)!;
    expect(load.parameters).toMatchObject({ value: 250, units: "N", direction: [0, -1, 0] });
    expect(next.loadCases?.[0]?.loadIds).toEqual([study.loads[0]!.id, load.id]);
    expect(removeLoadFromStudy(next, load.id).study.loadCases?.[0]?.loadIds).toEqual([study.loads[0]!.id]);
  });

  test("a load on a face the study has no selection for keeps the additional faces", () => {
    // The additional faces used to be lost whenever the first face was new to the study.
    const bare: Study = { ...study, namedSelections: study.namedSelections.filter((item) => item.id !== "selection-face-rib-side") };
    const next = addLoadToStudy(bare, input({ type: "pressure", selectionRef: undefined, selectedFace: face("face-rib-side"), metadata: { selectionRefs: ["selection-base-face"] } }))!.study;
    expect(next.loads.at(-1)?.selectionRefs).toEqual(["selection-base-face"]);
    expect(ProjectSchema.safeParse({ ...project, studies: [next] }).success).toBe(true);
  });

  test("only a load that has a direction stores one", () => {
    const stored = (type: AddLoadInput["type"], metadata?: AddLoadInput["metadata"]) => addLoadToStudy(study, input({ type, metadata }))!.study.loads.at(-1)!.parameters;
    expect(stored("force")).toHaveProperty("direction");
    const heated = stored("temperature", { referenceTemperature: 25, sourceStudyId: "thermal" });
    expect(heated).toMatchObject({ value: 250, units: "°C", referenceTemperature: 25, sourceStudyId: "thermal" });
    expect(heated).not.toHaveProperty("direction");
  });

  test("nothing is added when there is no face to put it on", () => {
    expect(addLoadToStudy(study, input({ selectionRef: "missing" }))).toBeNull();
  });

  test("a load that moves to another face takes its arrow along, but not the point of a remote force", () => {
    const added = addLoadToStudy(study, input({ type: "remote_force", selectedLoadPoint: [1, 2, 3], metadata: { remotePoint: [4, 5, 6] } }))!.study;
    const target = { ...face("face-rib-side"), center: [7, 8, 9] as [number, number, number] };
    const moved = updateLoadInStudy(added, added.loads.at(-1)!, target).study.loads.at(-1)!;
    expect(moved.selectionRef).not.toBe(added.loads.at(-1)!.selectionRef);
    expect(moved.parameters).toMatchObject({ applicationPoint: [7, 8, 9], remotePoint: [4, 5, 6] });
  });

  test("a load joins the case chosen for it, and the first one otherwise", () => {
    const study2 = { ...study, loadCases: ["a", "b"].map((id) => ({ id, name: id, enabled: true, loadIds: [] })) } as Study;
    const joined = (metadata?: AddLoadInput["metadata"]) => {
      const next = addLoadToStudy(study2, input({ metadata }))!.study;
      return { cases: next.loadCases!.map(({ loadIds }) => loadIds.length), parameters: next.loads.at(-1)!.parameters };
    };
    expect(joined({ loadCaseId: "b" }).cases).toEqual([0, 1]);
    expect(joined({ loadCaseId: "b" }).parameters).not.toHaveProperty("loadCaseId");
    expect(joined({ loadCaseId: "gone" }).cases).toEqual([1, 0]);
    expect(joined().cases).toEqual([1, 0]);
  });

  test("a thermal study gets a heat load and no load cases", () => {
    const thermal = deriveStudyForType(study, "steady_state_thermal", { id: "t", name: "T" });
    const next = addLoadToStudy(thermal, input({ type: "heat_flux", value: 1200 }))!.study;
    expect(next.loads[0]?.parameters).toMatchObject({ value: 1200, units: "W/m²" });
    expect(next.loadCases ?? []).toEqual([]);
  });

  test("the load of a payload stays a mass, with the material it came from", () => {
    const metadata = { payloadMaterialId: "payload-aluminum-6061", payloadVolumeM3: 0.001, payloadMassMode: "material" as const };
    const payload = { id: "payload-1", label: "Payload part", center: [1, 2, 3] as [number, number, number], volumeM3: 0.001, volumeSource: "mesh" as const, volumeStatus: "available" as const };
    const load = addLoadToStudy(study, input({ type: "gravity", value: 2.7, metadata, selectedPayloadObject: payload }))!.study.loads.at(-1)!;
    expect(load.parameters).toMatchObject({ value: 2.7, units: "kg", applicationPoint: [1, 2, 3], payloadObject: { id: "payload-1", volumeM3: 0.001 }, ...metadata });
  });

  test("loads that need more than a face keep it, in the solver's units", () => {
    const remote = addLoadToStudy(study, input({ type: "remote_force", metadata: { remotePoint: [4, 5, 6] } }))!.study.loads.at(-1)!;
    expect(remote.parameters).toMatchObject({ units: "N", remotePoint: [4, 5, 6] });
    expect(addLoadToStudy(study, input({ type: "volume_force" }))!.study.loads.at(-1)!.parameters.units).toBe("N/m^3");
    // The picked point and the way the direction was chosen stay with the load, so it can be edited again.
    const normal = addLoadToStudy(study, input({ direction: "Opposite normal", selectedLoadPoint: [1, 2, 3] }))!.study.loads.at(-1)!;
    expect(normal.parameters).toMatchObject({ directionMode: "Opposite normal", applicationPoint: [1, 2, 3] });
  });

  test("moving a load keeps its other faces and values", () => {
    const load = { ...study.loads[0]!, selectionRefs: ["selection-base-face"] };
    const { study: next } = updateLoadInStudy({ ...study, loads: [load] }, load, face("face-web-front"));
    expect(next.loads[0]).toEqual({ ...load, selectionRef: "selection-web-face" });
  });

  test("a bearing load gains faces of its hole, and leaves the faces of the old one behind when it moves", () => {
    const { selectionRefs: _refs, ...onOneFace } = study.loads[0]!;
    const load = { ...onOneFace, type: "bearing_load", selectionRefs: ["left"] } as Load;
    expect(loadOnHoleFaces(load, false, [])).toEqual(load);
    expect(loadOnHoleFaces(load, false, ["third"]).selectionRefs).toEqual(["left", "third"]);
    expect(loadOnHoleFaces(load, true, ["next"]).selectionRefs).toEqual(["next"]);
    expect(loadOnHoleFaces(load, true, [])).not.toHaveProperty("selectionRefs");
    expect([facesThatStay(load), facesThatStay({ ...load, type: "force" })]).toEqual([null, "the other face stays"]);
  });
});

describe("materials", () => {
  test("a whole-model material replaces every body's", () => {
    const perBody = assignMaterialInStudy(study, { materialId: "mat-steel", bodyId: "body-1" }).study;
    expect(perBody.materialAssignments).toHaveLength(2);
    expect(assignMaterialInStudy(perBody, { materialId: "mat-steel" }).study.materialAssignments).toHaveLength(1);
  });

  test("a body's own material needs a mesh that knows its bodies", () => {
    const { study: next, message } = assignMaterialInStudy(withGeneratedMesh(study), { materialId: "mat-steel", bodyId: "body-1" });
    expect(next.meshSettings.status).toBe("not_started");
    expect(message).toContain("Regenerate the mesh");
    const tagged = { ...study, meshSettings: { ...study.meshSettings, summary: { ...study.meshSettings.summary!, artifacts: { actualCoreModel: { model: { elementBlocks: [{ name: "body:body-1" }] } } } } } } as Study;
    expect(assignMaterialInStudy(tagged, { materialId: "mat-steel", bodyId: "body-1" }).study.meshSettings.status).toBe("complete");
  });

  test("a body's material changes on its own", () => {
    const whole = assignMaterialInStudy(study, { materialId: "mat-steel" }).study;
    const { study: next, message } = assignMaterialInStudy(whole, { materialId: "mat-pla", parameters: { infillDensity: 35 }, bodyId: "step-object-2" });
    expect(message).toMatch(/^PLA Plastic assigned to Body 2\./);
    expect(next.materialAssignments).toEqual([
      whole.materialAssignments[0],
      { id: "assign-material-step-object-2", materialId: "mat-pla", selectionRef: whole.materialAssignments[0]!.selectionRef, bodyId: "step-object-2", parameters: { infillDensity: 35 }, status: "complete" }
    ]);
    const again = assignMaterialInStudy(next, { materialId: "mat-abs", bodyId: "step-object-2" }).study;
    expect(again.materialAssignments.map((assignment) => [assignment.bodyId, assignment.materialId])).toEqual([[undefined, "mat-steel"], ["step-object-2", "mat-abs"]]);
  });

  test("an unknown material, or a process it cannot be made with, is refused", () => {
    expect(() => assignMaterialInStudy(study, { materialId: "mat-unobtainium" })).toThrow();
    expect(() => assignMaterialInStudy(study, { materialId: "mat-abs", parameters: { manufacturingProcessId: "sla" } })).toThrow(/SLA printing.*not compatible with ABS/i);
    const printed = { manufacturingProcessId: "fdm", printed: true, infillDensity: 35, wallCount: 3, layerOrientation: "z" };
    expect(assignMaterialInStudy(study, { materialId: "mat-abs", parameters: printed }).study.materialAssignments[0]).toMatchObject({ materialId: "mat-abs", parameters: printed });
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

  test("switching yielding off leaves the study as it was before, so its results are current again", () => {
    const on = updateSolverSettingsInStudy(study, { yielding: true, loadSteps: 20 }).study;
    expect(on.solverSettings).toMatchObject({ yielding: true, loadSteps: 20 });
    expect(updateSolverSettingsInStudy(on, { yielding: undefined, loadSteps: undefined }).study.solverSettings).toEqual(study.solverSettings);
    expect(Object.keys(settings({ yielding: undefined, loadSteps: undefined }, on))).toEqual(Object.keys(study.solverSettings));
  });
});
