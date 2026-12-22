import { ProjectSchema, type LoadCombination, type Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { openDocument, undoDocument } from "./projectDocument";
import { addStudyToDocument, deleteStudyFromDocument, deriveStudyForType, duplicateOfStudy, renameStudyInDocument, studyNameError, uniqueStudyName, STUDY_TYPES, type StudyType } from "./studyCommands";
import { sampleProject } from "./testSupport";

const { project, displayModel, study } = await sampleProject();
const combination: LoadCombination = { id: "combo-1", name: "Combined", enabled: true, factors: [{ caseId: "case-default", factor: 1.5 }] } as unknown as LoadCombination;
const derived = (source: Study, type: StudyType) => deriveStudyForType(source, type, { id: "study-new", name: "New" });

describe("deriveStudyForType", () => {
  test.each(STUDY_TYPES.flatMap((from) => STUDY_TYPES.map((to) => [from, to] as const)))("%s to %s gives a project the schema accepts", (from, to) => {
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

  test("supports and loads carry over between structural types only", () => {
    expect(derived(study, "modal_analysis").constraints).toEqual(study.constraints);
    expect(derived(study, "dynamic_structural").loads).toEqual(study.loads);
    const thermal = derived(study, "steady_state_thermal");
    expect([thermal.constraints, thermal.loads]).toEqual([[], []]);
    expect(thermal.materialAssignments).toEqual(study.materialAssignments);
    expect(thermal.meshSettings).toBe(study.meshSettings);
  });

  test("the new study has no runs of the old one", () => {
    expect(study.runs.length).toBeGreaterThan(0);
    expect(derived(study, "modal_analysis").runs).toEqual([]);
    expect(duplicateOfStudy(project, study, "copy").runs).toEqual([]);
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

  test("deleting the open study opens the one next to it and drops its convergence records", () => {
    const second = derived(study, "modal_analysis");
    const both = { ...project, studies: [study, second], convergenceRecords: [{ id: "c1", studyId: study.id }, { id: "c2", studyId: second.id }] } as unknown as typeof project;
    const deleted = deleteStudyFromDocument(openDocument(both, displayModel, study.id), study.id);
    expect(deleted.activeStudyId).toBe(second.id);
    expect(deleted.project?.convergenceRecords?.map((record) => record.id)).toEqual(["c2"]);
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
