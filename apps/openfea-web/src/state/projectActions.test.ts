import { buildParametricPartStep, defaultPartParameters } from "@openfea/step";
import { describe, expect, test } from "vitest";
import { createProjectActions } from "./projectActions";
import { projectRecordOf, restoredWorkspaceState, type ProjectRecord } from "./projectRecord";
import { createResultLoader } from "./resultLoader";
import { createDocumentActions } from "./documentActions";
import { computedResults, runtimeFor, sampleProject, sampleWorkspace } from "./testSupport";
import { createViewerActions } from "./viewerActions";
import { dimensionsShown, initialWorkspaceState } from "./workspaceState";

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
    runs: { abandon: () => undefined, isCheckWriting: () => false },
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

describe("the size of a new part", () => {
  async function created(name: string, content: string) {
    const { project, displayModel } = await sampleProject();
    const blank = { ...project, studies: [] };
    const runtime = runtimeFor(initialWorkspaceState());
    const actions = createProjectActions(runtime, {
      createProject: async () => ({ project: blank, displayModel }),
      uploadModel: async (_id: string, _file: File, current: typeof blank) => ({ project: current, displayModel })
    } as never, {
      runs: { abandon: () => undefined, isCheckWriting: () => false },
      meshes: { abandon: () => undefined },
      persistence: { unsavedWork: async () => null, leaveProject: async () => undefined, enterNewProject: () => undefined }
    } as never);
    const create = (file: string, text: string) => actions.create(new File([text], file), ["static_stress"]);
    await create(name, content);
    const strip = () => runtime.select.strip(runtime.store.getState())!;
    return { ...runtime, create, strip, documents: createDocumentActions(runtime) };
  }
  const foreign = "ISO-10303-21;\nHEADER;\nFILE_NAME('part.step','',(''),(''),'','','');";

  test("is asked once, until something is set up", async () => {
    const { store, select, strip, documents, create } = await created("part.STP", foreign);
    expect(strip()).toMatchObject({ sentence: expect.stringMatching(/^Is this its real size\? [\d.,]+\u00a0×\u00a0[\d.,]+\u00a0×\u00a0[\d.,]+\u00a0mm$/), actions: [{ id: "size_is_right", label: "Yes" }, { id: "size_is_wrong" }] });
    // It is a question, not a condition.
    expect(select.gaps(store.getState()).map(({ id }) => id)).toEqual(["material", "support", "load"]);
    // The sizes are drawn at the part while it is asked, unless they are switched off.
    const viewer = createViewerActions({ store, select } as never);
    expect(dimensionsShown(store.getState())).toBe(true);
    viewer.toggleDimensions();
    expect(dimensionsShown(store.getState())).toBe(false);
    viewer.toggleDimensions();
    expect(dimensionsShown(store.getState())).toBe(true);
    viewer.toggleDimensions();
    documents.giveMaterial("mat-steel");
    expect(strip().sentence).toBe("What holds it? Click that face.");
    documents.undo();
    expect(strip().sentence).toBe("What is it made of?");
    // The next part has a size of its own.
    await create("other.step", foreign);
    expect(strip().sentence).toMatch(/^Is this its real size/);
  });

  test("is not asked of a part that was built here, nor of a surface that has no unit", async () => {
    const built = buildParametricPartStep("plate", defaultPartParameters("plate"));
    expect((await created(built.filename, built.stepText)).strip().sentence).toBe("What is it made of?");
    expect((await created("part.stl", "solid a")).store.getState().imports.sizeQuestion).toBeNull();
  });
});
