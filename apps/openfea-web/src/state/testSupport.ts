import type { DisplayModel, MeshConvergenceRecord, Project, ResultField, RunEvent, SolveRecord, StressRegions, Study } from "@openfea/schema";
import { loadSampleProject, type SampleAnalysisType, type SampleModelId } from "../lib/api";
import { convergenceSetupFingerprint, type ConvergenceSetup } from "../meshConvergence";
import type { LocalResultBundle, SolverSurfaceMesh } from "../projectFile";
import { analysisAnswerFor, type AnalysisAnswerInput } from "./analysisAnswers";
import { answerFor } from "./answer";
import type { StudyAnswer } from "./answerRule";
import { createWorkspaceSelectors } from "./derived";
import { createOpenEdits } from "./openEdits";
import { openDocument } from "./projectDocument";
import type { WorkspaceRuntime } from "./runtime";
import type { WorkspaceServices } from "./services";
import { createWorkspaceStore, initialWorkspaceState, type WorkspaceSeed, type WorkspaceState } from "./workspaceState";

/** A sample project whose study is ready to run. */
export async function sampleProject(type: SampleAnalysisType = "static_stress", sample: SampleModelId = "bracket"): Promise<{ project: Project; displayModel: DisplayModel; study: Study }> {
  const { project, displayModel } = await loadSampleProject(sample, type);
  const study = withGeneratedMesh(project.studies[0]!);
  return { project: { ...project, studies: [study] }, displayModel, study };
}

export function withGeneratedMesh(study: Study, nodes = 557): Study {
  return { ...study, meshSettings: { ...study.meshSettings, status: "complete", summary: { nodes, elements: 1605, warnings: [], source: "core_solver" } } } as Study;
}

export async function sampleWorkspace(type: SampleAnalysisType = "static_stress", seed: WorkspaceSeed = {}): Promise<WorkspaceState> {
  const { project, displayModel } = await sampleProject(type);
  return initialWorkspaceState({ ...seed, document: openDocument(project, displayModel), navigation: { homeRequested: false, activeStep: "model", openEntry: null, ...seed.navigation } });
}

/** What the workspace says of a study once the rule of the other analyses is there. */
export const studyAnswerOf = (input: AnalysisAnswerInput): StudyAnswer | null => analysisAnswerFor(input) ?? answerFor(input);

export function runtimeFor(state: WorkspaceState): WorkspaceRuntime {
  // Loaded at once, where the workspace waits for the first result it is for.
  const store = createWorkspaceStore({ ...state, answerRule: { judge: analysisAnswerFor, failed: false } });
  return { store, select: createWorkspaceSelectors(), edits: createOpenEdits({ store }) };
}

export function activeStudyOf({ store }: Pick<WorkspaceRuntime, "store">): Study {
  const { project, activeStudyId } = store.getState().document;
  const study = project?.studies.find((item) => item.id === activeStudyId);
  if (!study) throw new Error("The workspace has no open study.");
  return study;
}

export function sessionFor({ store }: Pick<WorkspaceRuntime, "store">, studyId = activeStudyOf({ store }).id) {
  return store.getState().results[studyId];
}

export function logOf({ store }: Pick<WorkspaceRuntime, "store">): string[] {
  return store.getState().messages.logs.map((entry) => entry.message);
}

const surfaceMesh: SolverSurfaceMesh = {
  id: "surface",
  nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
  triangles: [[0, 1, 2]],
  coordinateSpace: "solver",
  source: "openfea_core_volume_mesh",
  nodeMap: [0, 1, 2],
  volumeNodeCount: 3
};

function field(runId: string, patch: Partial<ResultField>): ResultField {
  const values = patch.values ?? [1, 2, 3];
  return { id: `${patch.type}-${patch.frameIndex ?? "static"}`, runId, type: "stress", location: "node", values, min: Math.min(...values), max: Math.max(...values), units: "MPa", surfaceMeshRef: surfaceMesh.id, ...patch };
}

/** Static results with one known peak stress in MPa. */
export function staticResults(runId: string, maxStress = 3): LocalResultBundle {
  return {
    activeRunId: runId,
    completedRunId: runId,
    summary: { maxStress, maxStressUnits: "MPa", maxDisplacement: 0.01, maxDisplacementUnits: "mm", safetyFactor: 276 / maxStress, reactionForce: 500, reactionForceUnits: "N", diagnostics: [] },
    fields: [
      field(runId, { type: "stress", component: "von_mises", values: [1, 2, maxStress] }),
      field(runId, { type: "displacement", values: [0, 0.005, 0.01], units: "mm" })
    ],
    surfaceMesh
  };
}

/** Static results that say a finite element solve computed them. */
export function computedResults(runId: string, maxStress = 3): LocalResultBundle {
  const bundle = staticResults(runId, maxStress);
  const provenance = { kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", solverVersion: "0.1.4", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa" };
  return { ...bundle, summary: { ...bundle.summary, provenance } as LocalResultBundle["summary"] };
}

/** The highest stress in each region, in MPa. */
export type RegionStresses = { corner?: number; rest: number };

function regionsFor({ corner, rest }: RegionStresses, meshTooCoarse = false): StressRegions {
  const peak = (stress: number) => ({ stress, safetyFactor: 276 / stress, pointMm: [0, 0, 0] as [number, number, number] });
  return { ...(corner ? { corner: { ...peak(corner), bandMm: 5, ...(meshTooCoarse ? { meshTooCoarse } : {}) } } : {}), rest: peak(rest) };
}

/** Results of a solve that tells apart where the stress is. */
export function solvedStress(runId: string, stresses: RegionStresses, meshTooCoarse = false): LocalResultBundle {
  const bundle = computedResults(runId);
  const maxStress = Math.max(...Object.values(stresses));
  const solveRecord: SolveRecord = {
    version: 1,
    mesh: { elementType: "Tet10", nodes: 2_000, elements: 900, totalDofs: 6_000, freeDofs: 5_900 },
    equations: { residual: 1e-10, residualKind: "relative_residual", equilibriumError: 1e-10 },
    stress: { elementPeak: maxStress, regions: regionsFor(stresses, meshTooCoarse) }
  };
  return { ...bundle, summary: { ...bundle.summary, maxStress, safetyFactor: 276 / maxStress, solveRecord } as LocalResultBundle["summary"] };
}

/** A finished check with what the coarse, the medium and the fine mesh give. The medium one is that of `solvedStress`. */
export function meshCheckRecord(setup: ConvergenceSetup, stresses: readonly [RegionStresses, RegionStresses, RegionStresses]): MeshConvergenceRecord {
  return {
    id: `check-${setup.study.id}-${setup.caseId}`, studyId: setup.study.id, caseId: setup.caseId, createdAt: "", completedAt: "", classification: "unconverged",
    setupFingerprint: convergenceSetupFingerprint(setup),
    rungs: (["coarse", "medium", "fine"] as const).map((requestedPreset, mesh) => ({
      requestedPreset, status: "complete", elementType: "Tet10", actualElementCount: [300, 900, 2_700][mesh]!, actualNodeCount: [600, 2_000, 6_000][mesh]!, totalDofs: [1_800, 6_000, 18_000][mesh]!, freeDofs: 1_000, actualMeshSizeMm: [12, 8, 5][mesh]!,
      maxDisplacement: 0.01, displacementUnits: "mm", rawElementPeakVonMises: Math.max(...Object.values(stresses[mesh]!)), stressUnits: "MPa", regions: regionsFor(stresses[mesh]!)
    }))
  };
}

/** Five output frames, 5 ms apart, with the highest stress in frame 3. */
export function dynamicResults(runId: string): LocalResultBundle {
  const peaks = [0, 1, 2, 4, 3];
  return {
    ...staticResults(runId, 4),
    summary: {
      ...staticResults(runId, 4).summary,
      transient: { analysisType: "dynamic_structural", startTime: 0, endTime: 0.02, timeStep: 0.005, outputInterval: 0.005, frameCount: peaks.length, peakDisplacementTimeSeconds: 0.015, peakDisplacement: 0.01 }
    } as LocalResultBundle["summary"],
    fields: peaks.flatMap((peak, frameIndex) => [
      field(runId, { id: `stress-${frameIndex}`, type: "stress", component: "von_mises", values: [0, peak / 2, peak], frameIndex, timeSeconds: frameIndex * 0.005 }),
      field(runId, { id: `displacement-${frameIndex}`, type: "displacement", values: [0, 0, peak / 400], units: "mm", frameIndex, timeSeconds: frameIndex * 0.005 })
    ])
  };
}

export function runEvent(event: Partial<RunEvent> & Pick<RunEvent, "type">): RunEvent {
  return { runId: "run-1", message: "", timestamp: "2026-01-01T00:00:00.000Z", ...event };
}

/**
 * A solver that starts at once and answers only when the test says so.
 * `emit` sends an event to the latest run.
 */
export function fakeSolver(results: (runId: string, call: number) => LocalResultBundle = (runId) => staticResults(runId)) {
  const calls: Array<{ study: Study; options: Parameters<WorkspaceServices["runSimulation"]>[3] }> = [];
  const cancelled: string[] = [];
  let listener: ((event: RunEvent) => void) | null = null;
  const services = {
    runSimulation: async (_studyId: string, study: Study, _displayModel?: DisplayModel, options?: Parameters<WorkspaceServices["runSimulation"]>[3]) => {
      calls.push({ study, options });
      return { run: { id: `run-local-${calls.length}` }, message: "Simulation running." };
    },
    subscribeToRun: (_runId: string, onEvent: (event: RunEvent) => void) => {
      listener = onEvent;
      return { close: () => { if (listener === onEvent) listener = null; } };
    },
    getResults: async (runId: string) => results(runId, calls.length),
    getRunVariant: async () => { throw new Error("no variants"); },
    cancelRun: async (runId: string) => {
      cancelled.push(runId);
      return { message: "Simulation cancelled." };
    }
  } as unknown as Pick<WorkspaceServices, "runSimulation" | "subscribeToRun" | "getResults" | "getRunVariant" | "cancelRun">;
  return {
    services,
    calls,
    cancelled,
    isListening: () => listener !== null,
    async emit(event: Partial<RunEvent> & Pick<RunEvent, "type">): Promise<void> {
      listener?.(runEvent(event));
      await settled();
    }
  };
}

export function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key)
  };
}

/** The browser's lock manager, shared by the tabs of one test. */
export function fakeLocks() {
  const held = new Set<string>();
  return {
    async request<Result>(name: string, work: () => Promise<Result>): Promise<Result> {
      held.add(name);
      try {
        return await work();
      } finally {
        held.delete(name);
      }
    },
    query: async () => ({ held: [...held].map((name) => ({ name })) })
  };
}

/**
 * Gives fake-indexeddb room for `room.left` characters in all. A write beyond
 * that fails the way browsers report it: when the transaction ends, or at the
 * request itself with `atRequest`. What it replaces makes no room for it.
 */
export function limitStorage(room: { left: number; atRequest?: boolean }) {
  const { put, delete: remove } = IDBObjectStore.prototype;
  const sizes = new Map<string, number>();
  function resize(store: IDBObjectStore, key: string, size: number): void {
    const id = `${store.transaction.db.name}/${store.name}/${key}`;
    const before = sizes.get(id) ?? 0;
    const change = (by: number) => {
      sizes.set(id, (sizes.get(id) ?? 0) + by);
      room.left -= by;
    };
    change(size - before);
    store.transaction.addEventListener("abort", () => change(before - size));
  }
  IDBObjectStore.prototype.put = function (value: Record<string, string>, ...rest) {
    const size = JSON.stringify(value).length;
    const fits = size <= room.left;
    const transaction = this.transaction as unknown as { _abort: (name: string) => void; _execRequestAsync: (request: { source: IDBObjectStore; operation: () => void }) => IDBRequest<IDBValidKey> };
    if (!fits && room.atRequest) return transaction._execRequestAsync({ source: this, operation: () => { throw new DOMException("Not enough room.", "QuotaExceededError"); } });
    const request = put.call(this, value, ...rest);
    resize(this, value[this.keyPath as string]!, size);
    if (!fits) request.addEventListener("success", () => transaction._abort("QuotaExceededError"));
    return request;
  };
  IDBObjectStore.prototype.delete = function (key) {
    resize(this, String(key), 0);
    return remove.call(this, key);
  };
  return {
    /** What a database holds. */
    used: (database: string) => [...sizes].reduce((sum, [id, size]) => sum + (id.startsWith(`${database}/`) ? size : 0), 0),
    restore(): void {
      Object.assign(IDBObjectStore.prototype, { put, delete: remove });
    }
  };
}

/** The autosave of the versions that kept one project, with one study, in localStorage. */
export function legacyAutosave(project: Project, displayModel: DisplayModel, { results, ui = {}, savedAt = "2026-01-02T03:04:05.000Z" }: { results?: LocalResultBundle; ui?: Record<string, unknown>; savedAt?: string } = {}): string {
  return JSON.stringify({
    version: 1,
    savedAt,
    projectFile: { format: "openfea-local-project", version: 2, savedAt, project, displayModel, ...(results ? { results } : {}) },
    ui: { activeStep: "results", resultMode: "displacement", completedRunId: results?.completedRunId ?? "", undoStack: [], redoStack: [], status: "Ready", logs: [], ...ui }
  });
}

/** Lets promise chains that are already resolved run to their end. */
export async function settled(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}
