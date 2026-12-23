import type { Study } from "@openfea/schema";
import { beforeEach, describe, expect, test } from "vitest";
import { answerButtons, doAnswerAction, type AnswerButtonContext, type StripAction } from "./answerActions";
import { activeStudyOf, fakeSolver, sampleProject, sampleWorkspace, settled } from "./testSupport";
import { createWorkspace, type Workspace } from "./workspace";
import { patchSlice } from "./workspaceState";

const { study } = await sampleProject();

const labels = (actions: StripAction[], patch: Partial<AnswerButtonContext> = {}) =>
  answerButtons(actions, { study, activeStep: "results", canRun: true, unitSystem: "SI", report: { busy: false, disabled: false }, ...patch }).map(({ label, disabled }) => (disabled ? `(${label})` : label));

describe("the buttons of an answer", () => {
  test("say what they do, and hold back what can not start", () => {
    const actions: StripAction[] = [{ id: "run" }, { id: "check_finer_meshes", caseId: "down" }, { id: "accept", point: "corner" }, { id: "report" }];
    expect(labels(actions)).toEqual(["Run simulation", "Check with finer meshes", "Accept…", "Download report"]);
    expect(labels(actions, { canRun: false, report: { busy: true, disabled: false } })).toEqual(["(Run simulation)", "(Check with finer meshes)", "Accept…", "(Generating…)"]);
  });

  test("leave out what leads to where the user already is", () => {
    const actions: StripAction[] = [{ id: "go_to", step: "loads" }, { id: "use_part_with_fillets" }];
    expect(labels(actions)).toEqual(["Go to Loads", "Use a part with fillets"]);
    expect(labels(actions, { activeStep: "loads" })).toEqual(["Use a part with fillets"]);
    expect(labels(actions, { activeStep: "model" })).toEqual(["Go to Loads"]);
  });

  test("name the finer mesh they run, and lead to the mesh where there is none or no run", () => {
    const sized = (patch: object) => ({ ...study, meshSettings: { ...study.meshSettings, ...patch } }) as Study;
    expect(labels([{ id: "use_finer_mesh" }])).toEqual(["Run with the fine mesh"]);
    expect(labels([{ id: "use_finer_mesh" }], { study: sized({ targetSizeMm: 8 }) })[0]).toMatch(/^Run with \d.* mm elements$/);
    expect(labels([{ id: "use_finer_mesh" }], { study: sized({ preset: "ultra" }) })).toEqual(["Refine the mesh"]);
    expect(labels([{ id: "use_finer_mesh" }], { canRun: false })).toEqual(["Refine the mesh"]);
    expect(labels([{ id: "use_finer_mesh" }], { canRun: false, activeStep: "mesh" })).toEqual([]);
  });
});

describe("a finer mesh as the next step", () => {
  let workspace: Workspace;
  let solver: ReturnType<typeof fakeSolver>;
  beforeEach(async () => {
    solver = fakeSolver();
    workspace = createWorkspace({ services: solver.services });
    const ready = await sampleWorkspace();
    workspace.store.update(() => ready);
  });

  test("is stored and solved", async () => {
    doAnswerAction(workspace, { id: "use_finer_mesh" });
    await settled();
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("fine");
    expect(solver.calls).toHaveLength(1);
  });

  test("changes nothing while a run cannot start, and opens the mesh", async () => {
    workspace.store.update((state) => patchSlice(state, "mesh", { convergence: { studyId: activeStudyOf(workspace).id, progress: "Solving." } }));
    const before = workspace.store.getState().document;
    doAnswerAction(workspace, { id: "use_finer_mesh" });
    await settled();
    expect(workspace.store.getState().document).toBe(before);
    expect(workspace.store.getState().navigation.activeStep).toBe("mesh");
    expect(solver.calls).toHaveLength(0);
  });
});
