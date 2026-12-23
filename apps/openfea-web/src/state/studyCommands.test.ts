import { ProjectSchema, STUDY_ANALYSIS_TYPES, type LoadCombination, type Study, type SupportedStudyType } from "@openfea/schema";
import { storedColumns } from "@openfea/study-core";
import { describe, expect, test } from "vitest";
import { newConnection } from "../connections";
import { selectionFaceIds } from "../namedSelections";
import { studyDiagnostics } from "../runReadiness";
import { openDocument, undoDocument } from "./projectDocument";
import { addStudyToDocument, deleteStudyFromDocument, deriveStudyForType, duplicateOfStudy, newStudy, renameStudyInDocument, studyNameError, studyToTakeOver, uniqueStudyName, withBoundariesOf } from "./studyCommands";
import { sampleProject } from "./testSupport";

const { project, displayModel, study } = await sampleProject();
const combination: LoadCombination = { id: "combo-1", name: "Combined", enabled: true, factors: [{ caseId: "case-default", factor: 1.5 }] } as unknown as LoadCombination;
const derived = (source: Study, type: SupportedStudyType) => deriveStudyForType(source, type, { id: "study-new", name: "New" });

describe("deriveStudyForType", () => {
  test.each(STUDY_ANALYSIS_TYPES.flatMap((from) => STUDY_ANALYSIS_TYPES.map((to) => [from, to] as const)))("%s to %s gives a project the schema accepts", (from, to) => {
    const source = { ...derived({ ...study, loadCombinations: [combination] } as Study, from), id: "study-source" };
    const target = derived(source, to);
    const parsed = ProjectSchema.safeParse({ ...project, studies: [source, target] });
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  test("a dynamic study made from a static one drops the load combinations it cannot have", () => {
    // They used to be carried over, and the project could then not be opened again.
    const source = { ...study, loadCombinations: [combination] } as Study;
    expect(derived(source, "dynamic_structural").loadCombinations).toEqual([]);
    expect(derived(source, "static_stress").loadCombinations).toEqual([combination]);
  });

  test("each load carries over when the other analysis can use it, and leaves its load case when it cannot", () => {
    const heated = { ...study.loads[0]!, id: "load-heat", type: "temperature", parameters: { value: 80, referenceTemperature: 20, units: "°C" } } as Study["loads"][number];
    const source = { ...study, loads: [...study.loads, heated], loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: [study.loads[0]!.id, heated.id] }] } as Study;
    expect(derived(source, "linear_buckling").loads).toEqual(source.loads);
    const dynamic = derived(source, "dynamic_structural");
    expect(dynamic.loads).toEqual(study.loads);
    expect(dynamic.loadCases?.[0]?.loadIds).toEqual([study.loads[0]!.id]);
  });

  test("keeps the backend and simulation level, and starts the other settings at the type's defaults", () => {
    const source = { ...study, solverSettings: { backend: "opencae_core_local", fidelity: "detailed", yielding: true } } as Study;
    expect(derived(source, "modal_analysis").solverSettings).toEqual({ backend: "opencae_core_local", fidelity: "detailed", modeCount: 6 });
  });

  test("supports and loads carry over between structural types only", () => {
    expect(derived(study, "modal_analysis").constraints).toEqual(study.constraints);
    expect(derived(study, "dynamic_structural").loads).toEqual(study.loads);
    const thermal = derived(study, "steady_state_thermal");
    expect([thermal.constraints, thermal.loads]).toEqual([[], []]);
    expect(thermal.materialAssignments).toEqual(study.materialAssignments);
    expect(thermal.meshSettings).toBe(study.meshSettings);
  });

  test("the new study has no runs of the old one", () => {
    const solved = { ...study, runs: [{ id: "run-1", studyId: study.id, status: "complete", jobId: "job-1", solverBackend: "local", solverVersion: "1", diagnostics: [] }] } as Study;
    expect(derived(solved, "modal_analysis").runs).toEqual([]);
    expect(duplicateOfStudy(project, solved, "copy").runs).toEqual([]);
  });
});

describe("supports and loads of another study", () => {
  const [force] = study.loads;
  const heat = { ...force!, id: "load-heat", type: "temperature", parameters: { value: 80, referenceTemperature: 20, units: "°C" } } as Study["loads"][number];
  const loadCase = (id: string, loadIds: string[], enabled = true) => ({ id, name: id, enabled, loadIds });
  const both = (...caseIds: string[]) => ({ id: "both", name: "Both", enabled: true, factors: caseIds.map((caseId) => ({ caseId, factor: 1.5 })) }) as LoadCombination;
  const with3 = (patch: Partial<Study>) => ({ ...study, loads: [force!, { ...force!, id: "push" }, heat], loadCases: [loadCase("Lift", [force!.id]), loadCase("Push", ["push"]), loadCase("Heat", ["load-heat"])], ...patch }) as Study;
  const empty = (type: SupportedStudyType) => ({ ...newStudy(type, project, displayModel), materialAssignments: study.materialAssignments });
  const taken = (source: Study, type: SupportedStudyType) => withBoundariesOf(empty(type), source, type);

  test("a load case whose loads stay behind does not come along empty", () => {
    const { study: dynamic, message } = taken(with3({}), "dynamic_structural");
    expect(dynamic.loadCases).toMatchObject([{ name: "Lift", loadIds: [force!.id] }, { name: "Push", loadIds: ["push"] }]);
    expect(studyDiagnostics(dynamic)).toEqual([]);
    expect(message).toBe(`Supports and loads taken over from ${study.name}. Some of the loads were not copied because they do not apply to this analysis.`);
  });

  test("a load case that only a combination solved is solved by itself where there are no combinations", () => {
    const source = with3({ loads: [force!, { ...force!, id: "push" }], loadCases: [loadCase("Lift", [force!.id], false), loadCase("Push", ["push"], false)], loadCombinations: [both("Lift", "Push")] });
    const { study: dynamic, message } = taken(source, "dynamic_structural");
    expect(dynamic).toMatchObject({ loadCases: [{ enabled: true }, { enabled: true }], loadCombinations: [] });
    expect(studyDiagnostics(dynamic)).toEqual([]);
    expect(message).toContain("Both was not copied because this analysis takes each load once and in full.");
    expect(taken(source, "static_stress").study).toMatchObject({ loadCases: source.loadCases, loadCombinations: source.loadCombinations });
  });

  test("where all loads act together, it says so, and leaves out those that were switched off", () => {
    const { study: buckling, message } = taken(with3({ loadCases: [loadCase("Lift", [force!.id]), loadCase("Push", ["push"], false), loadCase("Heat", ["load-heat"])] }), "linear_buckling");
    expect(buckling.loads.map(({ id }) => id)).toEqual([force!.id, "load-heat"]);
    expect(message).toBe(`Supports and loads taken over from ${study.name}. The loads of Push were not copied because that load case is switched off. The 2 load cases act together here.`);
  });

  describe("from a table with factors", () => {
    const loads = ["dead", "live", "wind", "spare"].map((id) => ({ ...force!, id, parameters: { ...force!.parameters, label: id } }));
    const factors = (row: Record<string, number>) => new Map(Object.entries(row));
    const table = { ...study, loads, ...storedColumns(loads, [
      { id: "a", name: "Use", enabled: true, factors: factors({ dead: 1.35, live: 1.5 }) },
      { id: "b", name: "Storm", enabled: true, factors: factors({ dead: 1, wind: 1 }) },
      { id: "c", name: "Lift", enabled: false, factors: factors({ live: 1 }) }
    ]) } as Study;

    test("an analysis with load cases takes each load once and in full, and says which load cases that changes", () => {
      const { study: dynamic, message } = taken(table, "dynamic_structural");
      expect(dynamic.loadCases!.filter(({ enabled }) => enabled)).toEqual([{ id: "a", name: "Use", enabled: true, loadIds: ["dead", "live"] }, { id: "b", name: "Storm", enabled: true, loadIds: ["wind"] }]);
      expect(dynamic.loadCombinations).toEqual([]);
      expect(studyDiagnostics(dynamic)).toEqual([]);
      expect(message).toBe(`Supports and loads taken over from ${study.name}. Lift was not copied because this analysis takes each load once and in full. Use and Storm are not the same here, because this analysis takes each load once and in full.`);
    });

    test("an analysis that joins all loads leaves out what no load case has", () => {
      const { study: buckling, message } = taken(table, "linear_buckling");
      expect(buckling.loads.map(({ id }) => id)).toEqual(["dead", "live", "wind"]);
      expect(message).toContain("spare was not copied because no load case has it. The 2 load cases act together here.");
    });

    test("another static study takes the table as it is", () => {
      expect(taken(table, "static_stress").study).toMatchObject({ loadCases: table.loadCases, loadCombinations: table.loadCombinations });
    });
  });

  test("connections come along where there are none, with the faces they need and no others", () => {
    const face = (id: string, faceId: string) => ({ id, name: id, entityType: "face", geometryRefs: [{ bodyId: "b", entityType: "face", entityId: faceId, label: faceId }], fingerprint: faceId }) as Study["namedSelections"][number];
    const [support] = study.constraints;
    const source = { ...study, constraints: [{ ...support!, selectionRef: "held" }], loads: [], namedSelections: [face("held", "face-1"), face("one", "face-2"), face("other", "face-3"), face("unused", "face-4")], contacts: [newConnection("tie", "one", "other")] } as Study;
    // Here the same name stands for another face.
    const target = { ...empty("static_stress"), namedSelections: [face("held", "face-9"), face("one", "face-2")] } as Study;
    const { study: next, message } = withBoundariesOf(target, source, "static_stress");
    expect(message).toBe(`Supports and connections taken over from ${study.name}.`);
    expect(selectionFaceIds(next, next.constraints[0]!.selectionRef)).toEqual(["face-1"]);
    expect(selectionFaceIds(next, "held")).toEqual(["face-9"]);
    expect(next.contacts).toEqual(source.contacts);
    expect(next.namedSelections.map(({ id }) => id)).toEqual(["held", "one", next.constraints[0]!.selectionRef, "other"]);
    const own = { ...target, contacts: [newConnection("fuse", "held", "one")] } as Study;
    expect(withBoundariesOf(own, source, "static_stress").study.contacts).toBe(own.contacts);
  });

  test("come from a study that has both, before one that has only some", () => {
    const [heldOnly, complete, bare] = [{ ...study, id: "held", loads: [] }, { ...study, id: "complete" }, empty("static_stress")] as [Study, Study, Study];
    expect(studyToTakeOver({ studies: [bare, heldOnly, complete] }, bare)).toBe(complete);
    expect(studyToTakeOver({ studies: [bare, heldOnly] }, bare)).toBe(heldOnly);
    expect(studyToTakeOver({ studies: [bare, heldOnly] }, heldOnly)).toBeNull();
  });
});

describe("study commands", () => {
  const document = openDocument(project, displayModel);

  test("an added study becomes the open one, and undo opens the study before it", () => {
    const added = addStudyToDocument(document, derived(study, "modal_analysis"), "Add study");
    expect(added.activeStudyId).toBe("study-new");
    expect(added.project?.studies[0]).toBe(study);
    expect(undoDocument(added).activeStudyId).toBe(study.id);
  });

  test("deleting the open study opens the one next to it and drops the records of its runs", () => {
    const second = derived(study, "modal_analysis");
    const both = { ...project, studies: [study, second], convergenceRecords: [{ id: "c1", studyId: study.id }, { id: "c2", studyId: second.id }], runHistory: [{ runId: "r1", studyId: study.id }, { runId: "r2", studyId: second.id }] } as unknown as typeof project;
    const deleted = deleteStudyFromDocument(openDocument(both, displayModel, study.id), study.id);
    expect(deleted.activeStudyId).toBe(second.id);
    expect(deleted.project?.convergenceRecords?.map((record) => record.id)).toEqual(["c2"]);
    expect(deleted.project?.runHistory?.map((record) => record.runId)).toEqual(["r2"]);
    expect(undoDocument(deleted).project?.studies).toHaveLength(2);
  });

  test("deleting the last study leaves a project without one", () => {
    const deleted = deleteStudyFromDocument(document, study.id);
    expect(deleted.project?.studies).toEqual([]);
    expect(deleted.activeStudyId).toBeNull();
  });

  test("names stay unique, whatever their case", () => {
    const named = { studies: [{ ...study, name: "Modal Analysis" }] };
    expect(uniqueStudyName(named, "modal analysis")).toBe("modal analysis 2");
    expect(duplicateOfStudy(named, { ...study, name: "Modal Analysis" }, "x").name).toBe("Modal Analysis copy");
    expect(studyNameError(named, " MODAL  analysis ")).toBe("Another study already has this name.");
    expect(studyNameError(named, "  ")).toBe("Enter a study name.");
    expect(studyNameError(named, "Modal Analysis", study.id)).toBeNull();
  });

  test("a refused name changes nothing", () => {
    expect(renameStudyInDocument(document, study.id, "  ")).toBe(document);
    expect(renameStudyInDocument(document, study.id, " Stiff   bracket ").project?.studies[0]?.name).toBe("Stiff bracket");
  });
});
