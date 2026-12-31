// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Study } from "@openfea/schema";
import type { LiveOutcome, LivePart, LiveRequest, UnitField } from "../workers/liveProtocol";
import { defaultWorkspaceServices } from "./services";
import { activeStudyOf, fakeSolver } from "./testSupport";
import { patchSlice } from "./workspaceState";
import { createWorkspace, type Workspace } from "./workspace";

/* A part of one element corner: 1 N gives 0.02 MPa and moves it by 0.001 mm. */
const PART: LivePart = {
  surfaceMesh: { nodes: [[0, 0, 0]], nodeMap: [0] },
  unknowns: 3,
  elementOfCorner: Uint32Array.of(0),
  strengths: Float64Array.of(276),
  regions: Uint8Array.of(0),
  distances: {}
};
const FIELD: UnitField = { displacement: Float64Array.of(0.001, 0, 0), cornerStress: Float64Array.of(0.02, 0, 0, 0, 0), surfaceStress: Float64Array.of(0.02, 0, 0, 0, 0, 0) };

const stops: Array<() => void> = [];
beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Asked = Omit<LiveRequest, "id"> & { answer: (outcome?: LiveOutcome) => Promise<void> };

/** The bracket with a mesh of one element. Where it lies does not matter here. */
const ONE_ELEMENT = {
  schema: "opencae.model", schemaVersion: "0.1.0",
  nodes: { coordinates: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
  elementBlocks: [{ name: "part", type: "Tet4", material: "m", connectivity: [0, 1, 2, 3] }],
  materials: [], nodeSets: [], elementSets: [], boundaryConditions: [], loads: [], steps: [],
  meshProvenance: { meshSource: "actual_volume_mesh" }
};
const meshed = (study: Study) => ({ study: { ...study, meshSettings: { ...study.meshSettings, status: "complete", summary: { nodes: 4, elements: 1, warnings: [], source: "wasm_gmsh", artifacts: { actualCoreModel: { model: ONE_ELEMENT } } } } }, message: "Meshed." });

async function start(sample: "cantilever" | "bracket" = "cantilever") {
  const asked: Asked[] = [];
  const end = vi.fn();
  const solver = fakeSolver();
  const startLiveSolver = vi.fn(() => ({
    end,
    solve: (request: Omit<LiveRequest, "id">) => new Promise<LiveOutcome>((resolve) => {
      asked.push({ ...request, answer: async (outcome = { ok: true, part: PART, fields: request.study.loads.map(() => FIELD) }) => {
        resolve(outcome);
        await vi.advanceTimersByTimeAsync(0);
      } });
    })
  }));
  const generateMesh = (async (_id: string, _preset: string, study: Study) => meshed(study)) as never;
  const workspace = createWorkspace({ services: { ...defaultWorkspaceServices, ...solver.services, startLiveSolver, generateMesh } });
  stops.push(workspace.start());
  await workspace.projects.loadSample(sample, "static_stress");
  const load = activeStudyOf(workspace).loads[0]!;
  const ref = { kind: "load", id: load.id } as const;
  workspace.entries.open(ref, null);
  await vi.advanceTimersByTimeAsync(300);
  return { workspace, solver, asked, end, startLiveSolver, ref };
}

const editStudy = ({ store }: Workspace, change: (study: Study) => Study) => store.update((state) => {
  const project = state.document.project!;
  return patchSlice(state, "document", { project: { ...project, studies: project.studies.map(change) } });
});
const live = ({ store }: Workspace) => store.getState().live;
const pull = (workspace: Workspace, ref: { kind: "load"; id: string }, stored: number) => workspace.store.update((state) => patchSlice(state, "viewer", { pulled: { ref, key: "value", stored } }));

describe("the answer that follows a load", () => {
  test("has the unit loads solved once a load is open, and reads every size from them", async () => {
    const { workspace, asked, ref } = await start();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.study.loads.map(({ parameters }) => [parameters.value, parameters.direction])).toEqual([[1, [1, 0, 0]], [1, [0, 1, 0]], [1, [0, 0, 1]]]);
    expect(live(workspace).isSolving).toBe(true);
    await asked[0]!.answer();
    expect(live(workspace).isSolving).toBe(false);

    pull(workspace, ref, 1000);
    const { select, store } = workspace;
    expect(select.liveAnswer(store.getState())!.figures).toMatchObject({ movementMm: { value: 1 } });
    pull(workspace, ref, 2000);
    expect(select.liveAnswer(store.getState())!.figures.movementMm.value).toBeCloseTo(2, 9);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toHaveLength(1);
  });

  test("is there for the first pull on a sample, before any run", async () => {
    const { workspace, solver, asked, ref } = await start("bracket");
    const { select, store } = workspace;
    expect(asked).toHaveLength(1);
    await asked[0]!.answer();
    pull(workspace, ref, 3000);
    expect(select.liveAnswer(store.getState())!.figures).toMatchObject({ movementMm: { value: 3 } });
    expect(select.strip(store.getState())).toMatchObject({ sentence: "This follows the load. Run it for the answer.", actions: [{ id: "run" }] });
    expect(store.getState().results).toEqual({});
    expect(solver.calls).toEqual([]);
  });

  test("has them solved ahead where the pointer is at the slider of a load, and keeps them", async () => {
    const { workspace, asked, ref } = await start();
    await asked[0]!.answer();
    workspace.selection.goToStep("mesh");
    workspace.setLiveInvited(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(asked).toHaveLength(1);
    // Another material needs others, though no load is open.
    workspace.store.update((state) => {
      const { project } = state.document;
      const studies = project!.studies.map((study) => ({ ...study, materialAssignments: study.materialAssignments.map((item) => ({ ...item, materialId: "mat-aluminum-7075" })) }));
      return patchSlice(state, "document", { project: { ...project!, studies } });
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(workspace.store.getState().navigation.openEntry).toBeNull();
    expect(asked).toHaveLength(2);
    await asked[1]!.answer();
    workspace.setLiveInvited(false);
    workspace.entries.open(ref, null);
    pull(workspace, ref, 1000);
    await vi.advanceTimersByTimeAsync(300);
    expect(asked).toHaveLength(2);
    expect(workspace.select.liveAnswer(workspace.store.getState())!.figures).toMatchObject({ movementMm: { value: 1 } });
  });

  test("solves again for another material, and reads nothing from the fields of the old one", async () => {
    const { workspace, asked, ref } = await start();
    await asked[0]!.answer();
    workspace.store.update((state) => {
      const { project } = state.document;
      const studies = project!.studies.map((study) => ({ ...study, materialAssignments: study.materialAssignments.map((item) => ({ ...item, materialId: "mat-aluminum-7075" })) }));
      return patchSlice(state, "document", { project: { ...project!, studies } });
    });
    workspace.entries.open(ref, null);
    expect(workspace.select.liveFigures(workspace.store.getState())).toBeNull();
    await vi.advanceTimersByTimeAsync(300);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.stiffnessKey).not.toBe(asked[0]!.stiffnessKey);
  });

  test("ends the worker in a hidden tab, and keeps the fields", async () => {
    const { workspace, asked, end } = await start();
    await asked[0]!.answer();
    const before = end.mock.calls.length;
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(end.mock.calls.length).toBe(before + 1);
    expect(live(workspace).fields).not.toBeNull();
  });

  test("gives the memory to a run", async () => {
    const { workspace, asked, end } = await start();
    await workspace.runs.start();
    expect(end).toHaveBeenCalled();
    expect(live(workspace).isSolving).toBe(false);
    // What the ended worker still says is about nothing.
    await asked[0]!.answer();
    expect(live(workspace).fields).toBeNull();
  });

  test("ends the worker a while after the load is closed", async () => {
    const { workspace, asked, end } = await start();
    await asked[0]!.answer();
    const before = end.mock.calls.length;
    workspace.selection.goToStep("material");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(end.mock.calls.length).toBe(before);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(end.mock.calls.length).toBe(before + 1);
  });

  test("does not ask again for a stiffness that was refused, of which another size is none", async () => {
    const { workspace, asked, end } = await start();
    await asked[0]!.answer({ ok: false, refusal: "too_large", message: "" });
    expect(live(workspace)).toMatchObject({ isSolving: false, refused: { refusal: "too_large" }, fields: null });
    expect(end).toHaveBeenCalled();
    workspace.entries.setQuantity({ kind: "load", id: activeStudyOf(workspace).loads[0]!.id }, "value" as never, 700 as never);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toHaveLength(1);
  });

  test("has nothing to say once the only load is removed, or its case is off", async () => {
    for (const change of ["remove", "off"] as const) {
      const { workspace, asked, ref } = await start();
      await asked[0]!.answer();
      const { select, store } = workspace;
      expect(select.liveAnswer(store.getState())).not.toBeNull();
      if (change === "remove") workspace.entries.remove(ref);
      else editStudy(workspace, (study) => ({ ...study, loadCases: study.loadCases!.map((item) => ({ ...item, enabled: false })) }) as Study);
      const state = store.getState();
      expect(select.liveAnswer(state)).toBeNull();
      expect(() => [select.strip(state), select.loadMarkers(state)]).not.toThrow();
    }
  });

  test("does not follow a load whose unit a run reads in its own way", async () => {
    const { workspace, asked } = await start();
    await asked[0]!.answer();
    const { select, store } = workspace;
    editStudy(workspace, (study) => ({ ...study, loads: study.loads.map((load) => ({ ...load, type: "pressure", parameters: { ...load.parameters, units: undefined } })) }) as Study);
    expect(select.liveNeeds(store.getState())).toBeUndefined();
    expect(select.liveAnswer(store.getState())).toBeNull();
  });

  test("tries again when a load is opened after the worker did not start", async () => {
    const { workspace, asked, ref } = await start();
    await asked[0]!.answer({ ok: false, refusal: "failed", message: "" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toHaveLength(1);
    workspace.selection.goToStep("material");
    workspace.entries.open(ref, null);
    await vi.advanceTimersByTimeAsync(300);
    expect(asked).toHaveLength(2);
  });

  test("keeps what the last run said only while nothing but the size of the load is new", async () => {
    const { workspace, ref } = await start();
    const { select, store } = workspace;
    const setup = select.openSetup(store.getState());
    store.update((state) => patchSlice(state, "live", { before: { runId: undefined, text: "At 500 N: Yes.", setup } }));
    expect(select.strip(store.getState())).toMatchObject({ sign: "before", sentence: "At 500 N: Yes." });
    workspace.entries.setQuantity(ref, "value" as never, 700 as never);
    expect(select.openSetup(store.getState())).toBe(setup);
    editStudy(workspace, (study) => ({ ...study, materialAssignments: study.materialAssignments.map((item) => ({ ...item, materialId: "mat-aluminum-7075" })) }));
    workspace.entries.open(ref, null);
    expect(select.strip(store.getState())?.sentence).not.toBe("At 500 N: Yes.");
  });

  test("leaves its mark out of the pictures of a report", async () => {
    const { workspace, asked } = await start();
    await asked[0]!.answer();
    const { select, store } = workspace;
    const marks = () => select.loadMarkers(store.getState()).map(({ holdsToStretch }) => holdsToStretch);
    expect(marks()).toEqual([expect.any(Number)]);
    store.update((state) => patchSlice(state, "viewer", { captureViewMode: "model" }));
    expect(marks()).toEqual([undefined]);
    store.update((state) => patchSlice(patchSlice(state, "viewer", { captureViewMode: null }), "exports", { capturing: true }));
    expect(marks()).toEqual([undefined]);
  });

  test("forgets the part that is left", async () => {
    const { workspace, asked } = await start();
    await asked[0]!.answer();
    expect(live(workspace).fields).not.toBeNull();
    await workspace.projects.loadSample("plate", "static_stress");
    expect(live(workspace)).toMatchObject({ refused: null, fields: null, before: null });
  });

  test("is not in the saved project", async () => {
    const { workspace, asked, ref } = await start();
    await asked[0]!.answer();
    const { runs = [] } = workspace.store.getState().document.project as { runs?: unknown[] };
    pull(workspace, ref, 5);
    expect((workspace.store.getState().document.project as { runs?: unknown[] }).runs ?? []).toEqual(runs);
    expect(JSON.stringify(workspace.store.getState().document.project)).not.toContain("cornerStress");
  });
});
