import type { Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import type { AnalysisAnswer } from "./analysisAnswers";
import type { Answer } from "./answer";
import { checkStepText, nextCheckStep, withCheck, type CheckStep } from "./checkSteps";

const studyOn = (preset: string, targetSizeMm?: number) => ({ type: "static_stress", meshSettings: { preset, targetSizeMm } }) as unknown as Study;
const medium = studyOn("medium");
const answer = (patch: Partial<Answer>) => ({ kind: "probably", next: [{ id: "report" }], ...patch }) as Answer;
const analysis = (patch: Partial<AnalysisAnswer>) => ({ kind: "probably", buttons: [], checks: [], figuresAreUnreal: false, ...patch }) as unknown as AnalysisAnswer;
const meshLine = (action: object, state = "open") => ({ checks: [{ id: "meshes", state, label: "", value: "", detail: "", button: { action, label: "" } }] }) as unknown as Partial<AnalysisAnswer>;

describe("the next solve of a check", () => {
  test("is a run where there is no answer to this study yet, and only once", () => {
    for (const first of [null, answer({ kind: "not_run", next: [{ id: "run" }] }), answer({ kind: "outdated", next: [{ id: "run_again" }] }), answer({ next: [{ id: "run_again" }, { id: "report" }] }), analysis({ kind: "outdated", buttons: [{ action: { id: "run_again" }, label: "Run again" }] })]) {
      expect(nextCheckStep(first, medium)).toEqual({ id: "solve" });
      expect(nextCheckStep(first, medium, [{ id: "solve" }])).toBeNull();
    }
  });

  test("is every comparison that is asked for, then a finer mesh", () => {
    const said = answer({ meshSteps: [{ id: "check_finer_meshes", caseId: "a" }, { id: "check_finer_meshes", caseId: "b" }, { id: "use_finer_mesh", beyondCheck: true }] });
    const done: CheckStep[] = [];
    for (let step = nextCheckStep(said, medium); step; step = nextCheckStep(said, medium, done)) done.push(step);
    expect(done).toEqual([{ id: "compare", caseId: "a" }, { id: "compare", caseId: "b" }, { id: "refine", sizing: { preset: "ultra" } }]);
  });

  test("starts from the comparison where a typed size is coarser than it", () => {
    const said = answer({ meshSteps: [{ id: "use_finer_mesh", beyondCheck: true }], comparedSizeMm: 5 });
    expect(nextCheckStep(said, studyOn("medium", 10))).toEqual({ id: "refine", sizing: { preset: "medium", targetSizeMm: 3.5 } });
    expect(nextCheckStep({ ...said, comparedSizeMm: 12 }, studyOn("medium", 10))).toEqual({ id: "refine", sizing: { preset: "medium", targetSizeMm: 7 } });
  });

  test("goes to the size of the finest mesh compared where only this run is off from it", () => {
    const said = answer({ meshSteps: [{ id: "use_finer_mesh" }], comparedSizeMm: 2.924 });
    expect(nextCheckStep(said, studyOn("medium", 10))).toEqual({ id: "refine", sizing: { preset: "medium", targetSizeMm: 2.9 } });
    expect(nextCheckStep({ ...said, comparedSizeMm: 9 }, studyOn("medium", 10))).toEqual({ id: "refine", sizing: { preset: "medium", targetSizeMm: 7 } });
  });

  test("is none where the mesh is the finest the browser solves, unlike one with larger elements for their shape", () => {
    const said = answer({ meshSteps: [{ id: "use_finer_mesh" }] });
    const made = (density: object) => ({ type: "static_stress", meshSettings: { preset: "medium", targetSizeMm: 2, summary: { density: { requestedMeshSizeMm: 2, ...density } } } }) as unknown as Study;
    expect(nextCheckStep(said, made({ actualMeshSizeMm: 2.36, isAtNodeBudget: true }))).toBeNull();
    expect(nextCheckStep(said, made({ actualMeshSizeMm: 3 }))).toMatchObject({ sizing: { targetSizeMm: 1.4 } });
  });

  test("goes through every preset that is left", () => {
    const said = answer({ meshSteps: [{ id: "use_finer_mesh" }] });
    const sizes = (["medium", "fine"] as const).map((preset) => ({ id: "refine" as const, sizing: { preset } }));
    expect(nextCheckStep(said, studyOn("fine"), sizes)).toEqual({ id: "refine", sizing: { preset: "ultra" } });
  });

  test("ends past the finest preset, and after two smaller typed sizes", () => {
    const said = answer({ meshSteps: [{ id: "use_finer_mesh" }] });
    expect(nextCheckStep(said, studyOn("ultra"))).toBeNull();
    const twice: CheckStep[] = [{ id: "refine", sizing: { preset: "medium", targetSizeMm: 7 } }, { id: "refine", sizing: { preset: "medium", targetSizeMm: 4.9 } }];
    expect(nextCheckStep(said, studyOn("medium", 7), twice.slice(0, 1))).toEqual(twice[1]);
    expect(nextCheckStep(said, studyOn("medium", 4.9), twice)).toBeNull();
  });

  test("is none where something else has to be put right first", () => {
    expect(nextCheckStep(answer({ kind: "undecided", next: [{ id: "go_to", step: "supports" }] }), medium)).toBeNull();
  });

  test("of another analysis is the other mesh its two runs are compared on", () => {
    expect(nextCheckStep(analysis(meshLine({ id: "use_finer_mesh" })), medium)).toEqual({ id: "refine", sizing: { preset: "fine" } });
    expect(nextCheckStep(analysis(meshLine({ id: "run_on_mesh", preset: "coarse", targetSizeMm: 3 })), medium)).toEqual({ id: "refine", sizing: { preset: "coarse", targetSizeMm: 3 } });
    expect(nextCheckStep(analysis(meshLine({ id: "go_to", step: "mesh" })), medium)).toBeNull();
    expect(nextCheckStep(analysis(meshLine({ id: "use_finer_mesh" }, "info")), medium)).toBeNull();
    expect(nextCheckStep(analysis({ ...meshLine({ id: "use_finer_mesh" }), kind: "no" }), medium)).toBeNull();
    expect(nextCheckStep(analysis({ ...meshLine({ id: "use_finer_mesh" }), figuresAreUnreal: true }), medium)).toBeNull();
  });
});

describe("the button of a check", () => {
  const ids = (said: Answer, study = medium) => withCheck(said.next, said, study).map(({ id }) => id);

  test("takes the place of the solves on finer meshes", () => {
    expect(ids(answer({ next: [{ id: "check_finer_meshes", caseId: "a" }, { id: "report" }], meshSteps: [{ id: "check_finer_meshes", caseId: "a" }] }))).toEqual(["check_answer", "report"]);
    expect(ids(answer({ kind: "no", next: [{ id: "use_part_with_fillets" }, { id: "use_finer_mesh" }, { id: "report" }], meshSteps: [{ id: "use_finer_mesh" }] }))).toEqual(["use_part_with_fillets", "check_answer", "report"]);
  });

  test("comes before the question whether a point can be accepted", () => {
    const open = answer({ kind: "undecided", next: [{ id: "use_part_with_fillets" }, { id: "accept", point: "corner" }, { id: "check_finer_meshes", caseId: "a" }, { id: "report" }], meshSteps: [{ id: "check_finer_meshes", caseId: "a" }] });
    expect(ids(open)).toEqual(["check_answer", "use_part_with_fillets", "accept", "report"]);
    // Also where the answer does not name the mesh, because the corner hides it.
    expect(ids({ ...open, next: [{ id: "accept", point: "corner" }, { id: "report" }], meshSteps: [{ id: "use_finer_mesh" }] })).toEqual(["check_answer", "accept", "report"]);
  });

  test("is not there where a check has nothing to do, or only the first run", () => {
    expect(ids(answer({ next: [{ id: "use_finer_mesh" }, { id: "report" }], meshSteps: [{ id: "use_finer_mesh" }] }), studyOn("ultra"))).toEqual(["use_finer_mesh", "report"]);
    expect(ids(answer({ kind: "outdated", next: [{ id: "run_again" }] }))).toEqual(["run_again"]);
    expect(ids(answer({ kind: "no" }))).toEqual(["report"]);
  });
});

test("each step says what it solves", () => {
  expect(checkStepText({ id: "refine", sizing: { preset: "ultra" } }, "SI")).toBe("solving with the ultra mesh");
  expect(checkStepText({ id: "refine", sizing: { preset: "medium", targetSizeMm: 4.9 } }, "SI")).toBe("solving with 4.9 mm elements");
});
