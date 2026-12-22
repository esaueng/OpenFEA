import { expect, test } from "vitest";
import { createProjectActions } from "./projectActions";
import { projectRecordOf, restoredWorkspaceState, type ProjectRecord } from "./projectRecord";
import { createResultLoader } from "./resultLoader";
import { computedResults, runtimeFor, sampleWorkspace } from "./testSupport";

test("a file takes the results of the project it was asked for, not of one opened meanwhile", async () => {
  const seed = await sampleWorkspace();
  const studyId = seed.document.project!.studies[0]!.id;
  const recordWith = (name: string, runId: string): ProjectRecord => {
    const record = projectRecordOf(seed)!;
    return { ...record, project: { ...record.project, name }, results: { [studyId]: { runId, inputsSignature: null, elapsedMs: null, outdatedBy: null } } };
  };
  const runtime = runtimeFor(restoredWorkspaceState(recordWith("First", "run-first")));
  const results = createResultLoader(runtime, {
    getResults: async (runId) => computedResults(runId, runId === "run-first" ? 3 : 42),
    loadStored: async () => null,
    restoreBackup: async () => null
  }, async () => undefined);
  let pick: (target: { save: (blob: Blob) => Promise<void> }) => void = () => undefined;
  const picked = new Promise((resolve) => { pick = resolve; });
  let written: Blob | undefined;
  const actions = createProjectActions(runtime, { prepareBlobSaveToDisk: () => picked } as never, {
    results,
    runs: { abandon: () => undefined },
    meshes: { abandon: () => undefined },
    persistence: { openProjectId: () => null, noteFile: () => undefined, leaveProject: async () => undefined, adopt: () => undefined }
  } as never);

  const saving = actions.saveToFile();
  // The other project is a copy of the first, so it has a study of the same id.
  actions.showStored({ record: recordWith("Second", "run-second") } as never);
  pick({ save: async (blob) => { written = blob; } });
  await saving;

  const file = JSON.parse(await written!.text());
  expect(file.project.name).toBe("First");
  expect(file.results).toMatchObject({ completedRunId: "run-first", summary: { maxStress: 3 } });
});
