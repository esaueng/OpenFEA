import { beforeEach, describe, expect, test } from "vitest";
import { applyQualityRemedy } from "./qualityRemedy";
import { activeStudyOf, fakeSolver, sampleWorkspace, settled } from "./testSupport";
import { createWorkspace, type Workspace } from "./workspace";
import { patchSlice } from "./workspaceState";

const ready = await sampleWorkspace();
let workspace: Workspace;
let solver: ReturnType<typeof fakeSolver>;

beforeEach(() => {
  solver = fakeSolver();
  workspace = createWorkspace({ services: solver.services });
  workspace.store.update(() => ready);
});

describe("a finer mesh as the remedy", () => {
  test("is stored and solved", async () => {
    applyQualityRemedy(workspace, "finer_mesh");
    await settled();
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("fine");
    expect(solver.calls).toHaveLength(1);
  });

  test("changes nothing while a run cannot start", async () => {
    workspace.store.update((state) => patchSlice(state, "mesh", { convergence: { studyId: activeStudyOf(workspace).id, progress: "Solving." } }));
    const before = workspace.store.getState().document;
    applyQualityRemedy(workspace, "finer_mesh");
    await settled();
    expect(workspace.store.getState().document).toBe(before);
    expect(solver.calls).toHaveLength(0);
  });
});
