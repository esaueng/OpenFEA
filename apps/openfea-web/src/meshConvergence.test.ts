import { describe, expect, test, vi } from "vitest";
import { MeshConvergenceRecordSchema } from "@openfea/schema";
import type { MeshConvergenceRung, Project, ResultField, StructuralResultSummary, Study } from "@openfea/schema";
import { runMeshConvergence } from "./lib/api";
import { createLocalSampleProject, openLocalProjectPayload } from "./localProjectFactory";
import {
  classifyConvergenceRungs,
  convergenceRecordForCase,
  convergenceSetupFingerprint,
  convergenceStudyForCase,
  isConvergenceCancelled,
  nearestSurfacePoint,
  runStaticMeshConvergence,
  solvedLoadCaseId,
  solverFrameExtentsMm,
  type ConvergenceMeshStatistics
} from "./meshConvergence";
import { analyzeConvergence, analyzeRegionStress, convergenceHeadline, describeConvergence, lastMeshesAgree } from "./meshConvergenceAnalysis";
import { buildLocalProjectFile } from "./projectFile";
import { loadColumns, storedColumns } from "@openfea/study-core";
import { amendProject, commitProject, openDocument, redoDocument, undoDocument } from "./state/projectDocument";

const study: Extract<Study, { type: "static_stress" }> = {
  id: "study-static",
  projectId: "project-1",
  name: "Static",
  type: "static_stress",
  geometryScope: [{ bodyId: "body", entityType: "body", entityId: "body", label: "Body" }],
  materialAssignments: [{ id: "material", materialId: "mat-aluminum-6061", selectionRef: "body-selection", status: "complete" }],
  namedSelections: [
    { id: "body-selection", name: "Body", entityType: "body", geometryRefs: [{ bodyId: "body", entityType: "body", entityId: "body", label: "Body" }], fingerprint: "body" },
    { id: "load-selection", name: "Loaded face", entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: "load-face", label: "Loaded face" }], fingerprint: "load" }
  ],
  contacts: [],
  constraints: [{ id: "fixed", type: "fixed", selectionRef: "body-selection", parameters: {}, status: "complete" }],
  loads: [
    { id: "load-a", type: "force", selectionRef: "load-selection", parameters: { value: 10, units: "N", direction: [0, 0, -1], applicationPoint: [250, 250, 0] }, status: "complete" },
    { id: "load-b", type: "force", selectionRef: "load-selection", parameters: { value: 5, units: "N", direction: [1, 0, 0] }, status: "complete" }
  ],
  loadCases: [
    { id: "case-a", name: "A", enabled: true, loadIds: ["load-a"] },
    { id: "case-b", name: "B", enabled: true, loadIds: ["load-b"] }
  ],
  loadCombinations: [{ id: "combo", name: "Combo", enabled: true, factors: [{ caseId: "case-a", factor: 1 }, { caseId: "case-b", factor: -1 }] }],
  meshSettings: { preset: "ultra", status: "complete", meshRef: "working-mesh", summary: { nodes: 999, elements: 999, warnings: [] } },
  solverSettings: {},
  validation: [],
  runs: [{ id: "old-run", studyId: "study-static", status: "complete", jobId: "job", solverBackend: "local", solverVersion: "1", diagnostics: [] }]
};

const project: Pick<Project, "customMaterials" | "geometryFiles" | "studies"> = { geometryFiles: [], studies: [study] };

const surfaceMesh = {
  id: "solver-surface",
  nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] as [number, number, number][],
  triangles: [[0, 1, 2]] as [number, number, number][]
};

/** Peaks as reported in the summary; the surface only carries a third of the peak displacement. */
function solveResult(displacement: number, stress: number, overrides: { surfaceMesh?: typeof surfaceMesh; rawUnits?: string } = {}) {
  const mesh = overrides.surfaceMesh ?? surfaceMesh;
  const local = displacement / 3;
  const summary: StructuralResultSummary = {
    maxStress: stress,
    maxStressUnits: "MPa",
    maxDisplacement: displacement,
    maxDisplacementUnits: "mm",
    safetyFactor: 2,
    reactionForce: 10,
    reactionForceUnits: "N"
  };
  const fields: ResultField[] = [
    {
      id: "displacement-surface",
      runId: "convergence",
      type: "displacement",
      location: "node",
      values: [local, local, local],
      vectors: [[0, 0, local], [0, 0, local], [0, 0, local]],
      min: local,
      max: local,
      units: "mm",
      surfaceMeshRef: mesh.id
    },
    {
      id: "stress-von-mises-element",
      runId: "convergence",
      type: "stress",
      component: "von_mises",
      location: "element",
      values: [stress * 0.6, stress * 0.5],
      min: stress * 0.5,
      max: stress * 0.6,
      units: "MPa"
    }
  ];
  return { summary, fields, surfaceMesh: mesh, artifacts: { rawUnits: overrides.rawUnits ?? "m-N-s-Pa" } };
}

function statistics(index: number): ConvergenceMeshStatistics {
  return {
    nodes: 100 * (index + 1),
    elements: [300, 1000, 3000][index]!,
    totalDofs: 300 * (index + 1),
    freeDofs: 270 * (index + 1),
    actualMeshSizeMm: [18, 12, 8][index]!
  };
}

describe("static mesh convergence", () => {
  test("runs coarse to medium to fine on an isolated case and classifies apparent convergence", async () => {
    const original = structuredClone(study);
    const presetIndex = new Map(["coarse", "medium", "fine"].map((preset, index) => [preset, index]));
    const preparedStudies: Array<Extract<Study, { type: "static_stress" }>> = [];
    const solve = vi.fn(async (_isolated: Study, preset: "coarse" | "medium" | "fine") => {
      const index = presetIndex.get(preset)!;
      return solveResult([1, 1.04, 1.05][index]!, [10, 11, 11.5][index]!);
    });

    const record = await runStaticMeshConvergence({
      project,
      study,
      caseId: "case-a",
      recordId: "convergence-test",
      now: () => "2026-07-14T12:00:00.000Z",
      prepareMesh: async (preset, isolatedStudy) => {
        preparedStudies.push(isolatedStudy);
        const index = presetIndex.get(preset)!;
        return { study: { ...isolatedStudy, meshSettings: { preset, status: "complete" } }, statistics: statistics(index) };
      },
      solve
    });

    expect(record.rungs.map((rung) => rung.requestedPreset)).toEqual(["coarse", "medium", "fine"]);
    expect(record.rungs.map((rung) => rung.status)).toEqual(["complete", "complete", "complete"]);
    // The reported peaks, not the element-centroid field that sits below them.
    expect(record.rungs[2]).toMatchObject({ maxDisplacement: 1.05, rawElementPeakVonMises: 11.5 });
    expect(record.probe).toBeUndefined();
    expect(record.rungs.some((rung) => rung.probeDisplacement !== undefined)).toBe(false);
    expect(MeshConvergenceRecordSchema.parse(record)).toEqual(record);
    expect(record.classification).toBe("apparent_convergence");
    expect(record.lastStepChanges).toMatchObject({ displacement: expect.any(Number), stress: expect.any(Number) });
    expect(preparedStudies.every((candidate) => candidate.loads.map((load) => load.id).join() === "load-a")).toBe(true);
    expect(preparedStudies.every((candidate) => candidate.runs.length === 0 && candidate.loadCombinations?.length === 0)).toBe(true);
    expect(study).toEqual(original);
    expect(solve).toHaveBeenCalledTimes(3);
  });

  test("skips a generated rung above the pipeline limit before solving", async () => {
    const solve = vi.fn(async () => solveResult(1, 10));
    const record = await runStaticMeshConvergence({
      project,
      study,
      caseId: "case-a",
      prepareMesh: async (preset, isolatedStudy) => ({
        study: isolatedStudy,
        statistics: { ...statistics(preset === "coarse" ? 0 : preset === "medium" ? 1 : 2), ...(preset === "fine" ? { nodes: 340_000, totalDofs: 1_020_000, freeDofs: 1_019_970 } : {}) }
      }),
      solve
    });

    expect(record.rungs[2]).toMatchObject({ status: "skipped", totalDofs: 1_020_000, skipReason: expect.stringContaining("340,000 nodes, more than the 333,333") });
    expect(solve).toHaveBeenCalledTimes(2);
    expect(record.classification).toBe("inconclusive");
  });

  test("continues after a rung failure and reports an inconclusive record", async () => {
    const solved: string[] = [];
    const record = await runStaticMeshConvergence({
      project,
      study,
      caseId: "case-a",
      prepareMesh: async (preset, isolatedStudy) => {
        if (preset === "medium") throw new Error("gmsh failed");
        return { study: isolatedStudy, statistics: statistics(preset === "coarse" ? 0 : 2) };
      },
      solve: async (_isolated, preset) => {
        solved.push(preset);
        return solveResult(1, 10);
      }
    });

    expect(solved).toEqual(["coarse", "fine"]);
    expect(record.rungs[1]).toMatchObject({ status: "failed", skipReason: "gmsh failed" });
    expect(record.classification).toBe("inconclusive");
  });

  test("stops the ladder on cancel instead of recording the cancelled rung as a failure", async () => {
    const controller = new AbortController();
    const prepared: string[] = [];
    const solved: string[] = [];
    const run = runStaticMeshConvergence({
      project,
      study,
      caseId: "case-a",
      signal: controller.signal,
      prepareMesh: async (preset, isolatedStudy) => {
        prepared.push(preset);
        return { study: isolatedStudy, statistics: statistics(preset === "coarse" ? 0 : preset === "medium" ? 1 : 2) };
      },
      solve: async (_isolated, preset) => {
        solved.push(preset);
        if (preset === "medium") {
          // The worker rejects once the caller's abort listener cancels it.
          controller.abort();
          throw new Error("The run was stopped.");
        }
        return solveResult(1, 10);
      }
    });

    const error = await run.then(() => null, (reason: unknown) => reason);
    expect(isConvergenceCancelled(error)).toBe(true);
    expect(prepared).toEqual(["coarse", "medium"]);
    expect(solved).toEqual(["coarse", "medium"]);
  });

  test("does not start a ladder whose signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const prepareMesh = vi.fn();
    await expect(runStaticMeshConvergence({
      project,
      study,
      caseId: "case-a",
      signal: controller.signal,
      prepareMesh,
      solve: vi.fn()
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(prepareMesh).not.toHaveBeenCalled();
  });

  test("treats non-monotonic DOF as inconclusive and threshold misses as unconverged", () => {
    const rung = (totalDofs: number, probeDisplacement: number, rawElementPeakVonMises: number): MeshConvergenceRung => ({
      requestedPreset: "coarse",
      status: "complete",
      actualNodeCount: totalDofs / 3,
      actualElementCount: totalDofs,
      totalDofs,
      freeDofs: totalDofs - 3,
      actualMeshSizeMm: 1,
      probeDisplacement,
      displacementUnits: "mm",
      rawElementPeakVonMises,
      stressUnits: "MPa"
    });
    expect(classifyConvergenceRungs([rung(300, 1, 10), rung(900, 1, 10), rung(600, 1, 10)]).classification).toBe("inconclusive");
    expect(classifyConvergenceRungs([rung(300, 1, 10), rung(600, 1, 10), rung(900, 1.2, 12)]).classification).toBe("unconverged");
  });

  test("places a millimetre probe on the surface using the mesh's declared unit", () => {
    const mapped = nearestSurfacePoint([250, 250, 0], surfaceMesh, 1000)!;
    expect(mapped).toMatchObject({ triangle: [0, 1, 2], barycentric: [0.5, 0.25, 0.25], pointMm: [250, 250, 0], distanceMm: 0 });
    // The same numbers read in a millimetre mesh are far off the part, never rescaled until they fit.
    const misread = nearestSurfacePoint([250, 250, 0], surfaceMesh, 1)!;
    expect(misread.distanceMm).toBeGreaterThan(misread.toleranceMm);
  });

  test("records the optional probe beside the peaks and never fails a rung for it", async () => {
    const presetIndex = new Map(["coarse", "medium", "fine"].map((preset, index) => [preset, index]));
    const run = (point: [number, number, number], rawUnits?: string) => runStaticMeshConvergence({
      project,
      study,
      caseId: "case-a",
      probe: { point },
      prepareMesh: async (preset, isolatedStudy) => ({ study: isolatedStudy, statistics: statistics(presetIndex.get(preset)!) }),
      solve: async () => solveResult(1.05, 11.5, { rawUnits })
    });
    const placed = await run([250, 250, 0]);
    expect(placed.probe).toEqual({ point: [250, 250, 0], source: "explicit", coordinateSpace: "solver", units: "mm" });
    expect(placed.rungs[2]).toMatchObject({ status: "complete", maxDisplacement: 1.05 });
    expect(placed.rungs[2]!.probeDisplacement).toBeCloseTo(0.35, 12);
    expect(MeshConvergenceRecordSchema.parse(placed)).toEqual(placed);

    const missed = await run([250, 250, 500]);
    expect(missed.rungs.every((rung) => rung.status === "complete" && rung.probeDisplacement === undefined)).toBe(true);
    expect(missed.rungs[0]?.probeSkipReason).toContain("500.00 mm from the surface");
    expect(missed.classification).toBe("apparent_convergence");

    // Without a declared unit the point cannot be placed; guessing one is what broke this study before.
    const undeclared = await run([250, 250, 0], "unknown");
    expect(undeclared.rungs[0]?.probeSkipReason).toContain("length unit");
  });

  test("solves the loads of a load case times their factors, and notices when a factor changes", () => {
    const { loads, loadCases, loadCombinations } = convergenceStudyForCase(study, "combo");
    expect(loads.map(({ id }) => id)).toEqual(["load-a", "load-b"]);
    expect(loadColumns({ loads, loadCases, loadCombinations })).toEqual([{ id: "combo", name: "Combo", enabled: true, factors: new Map([["load-a", 1], ["load-b", -1]]) }]);
    const fingerprint = (changed: typeof study, caseId = "combo") => convergenceSetupFingerprint({ project, study: changed, caseId });
    const doubled = { ...study, loadCombinations: [{ ...study.loadCombinations![0]!, factors: [{ caseId: "case-a", factor: 1 }, { caseId: "case-b", factor: -2 }] }] };
    expect(fingerprint(doubled)).not.toBe(fingerprint(study));
    expect(fingerprint(doubled, "case-a")).toBe(fingerprint(study, "case-a"));
    // The same factors stored another way are the same setup.
    const table = { ...study, ...storedColumns(study.loads, loadColumns(study).filter(({ id }) => id === "combo")) };
    expect(table.loadCases!.map(({ id }) => id)).toEqual(["load:load-a", "load:load-b"]);
    expect(fingerprint(table)).toBe(fingerprint(study));
  });

  test("a case in which only a moved face drives the part is solved without loads", () => {
    const moved = { ...study, loads: [], loadCases: study.loadCases!.map((loadCase) => ({ ...loadCase, loadIds: [] })) };
    expect(() => convergenceStudyForCase(moved, "case-a")).toThrow("has no loads, so there is nothing to check");
    const constraints = [...study.constraints, { id: "moved", type: "prescribed_displacement" as const, selectionRef: "face-c", parameters: { value: 0.5, direction: [0, 0, 1] }, status: "complete" as const }];
    expect(convergenceStudyForCase({ ...moved, constraints }, "case-a").loads).toEqual([]);
  });

  test("isolates one case and notices when the setup it solved has changed", () => {
    expect(convergenceStudyForCase(study, "case-b").loads.map((load) => load.id)).toEqual(["load-b"]);
    const fingerprint = (changed: typeof study, caseId = "case-a") => convergenceSetupFingerprint({ project, study: changed, caseId });
    const original = fingerprint(study);
    const reordered = { ...study, loads: study.loads.map((load) => ({ ...load, parameters: Object.fromEntries(Object.entries(load.parameters).reverse()) })) };
    expect(fingerprint(reordered)).toBe(original);
    const heavier = { ...study, loads: study.loads.map((load) => ({ ...load, parameters: { ...load.parameters, value: 11 } })) };
    expect(fingerprint(heavier)).not.toBe(original);
    // Loads of another case, the name of this one, the combinations, the goal and the working mesh do not enter it.
    const elsewhere = {
      ...study,
      loads: study.loads.map((load) => load.id === "load-b" ? { ...load, parameters: { ...load.parameters, value: 99 } } : load),
      loadCases: study.loadCases!.map((loadCase) => ({ ...loadCase, name: `${loadCase.name} renamed` })),
      loadCombinations: [],
      goal: { safetyFactor: 3 },
      meshSettings: { preset: "coarse" as const, status: "not_started" as const }
    };
    expect(fingerprint(elsewhere)).toBe(original);

    const record = { id: "r", studyId: study.id, caseId: "case-a", createdAt: "", completedAt: "", setupFingerprint: original, rungs: [], classification: "inconclusive" as const };
    const found = (changed: typeof study, setupFingerprint: string | undefined = original) => convergenceRecordForCase({ project: { ...project, convergenceRecords: [{ ...record, setupFingerprint }] }, study: changed, caseId: "case-a" });
    expect(found(study)).toEqual({ record, current: true });
    expect(found(heavier)?.current).toBe(false);
    expect(found({ ...study, loadCases: study.loadCases!.slice(1) })?.current).toBe(false);
    // The fingerprint of versions that covered the material, supports and loads only, and records from before it.
    expect(found(study, "setup-0a1b2c3d")?.current).toBe(false);
    expect(convergenceRecordForCase({ project: { ...project, convergenceRecords: [{ ...record, setupFingerprint: undefined }] }, study, caseId: "case-a" })?.current).toBe(false);
    expect(convergenceRecordForCase({ project: { ...project, convergenceRecords: [record] }, study, caseId: "case-b" })).toBeNull();

  });

  test("after an undo, the check made for the restored setup counts again", async () => {
    const { project: sample, displayModel } = await createLocalSampleProject("cantilever", "static_stress");
    const caseId = solvedLoadCaseId(sample.studies[0] as typeof study, undefined)!;
    const withLoad = (target: Project, value: number): Project => ({ ...target, studies: target.studies.map((item) => ({ ...item, loads: item.loads.map((load) => ({ ...load, parameters: { ...load.parameters, value } })) }) as Study) });
    const checked = (target: Project, id: string): Project => ({
      ...target,
      convergenceRecords: [...(target.convergenceRecords ?? []), { id, studyId: target.studies[0]!.id, caseId, createdAt: "", completedAt: "", setupFingerprint: convergenceSetupFingerprint({ project: target, study: target.studies[0] as typeof study, caseId, displayModel }), rungs: [], classification: "inconclusive" }]
    });
    const shown = ({ project: open }: { project: Project | null }) => {
      const found = convergenceRecordForCase({ project: open!, study: open!.studies[0] as typeof study, caseId, displayModel });
      return [found?.record.id, found?.current];
    };
    const before = openDocument(checked(checked(sample, "first"), "repeated"), displayModel);
    const after = amendProject(commitProject(before, { label: "Edit load" }, withLoad(before.project!, 999)), "Mesh convergence recorded.", (target) => checked(target, "after the edit"));
    expect(shown(before)).toEqual(["repeated", true]);
    expect(shown(after)).toEqual(["after the edit", true]);
    const undone = undoDocument(after);
    expect(undone.project!.convergenceRecords).toHaveLength(3);
    expect(shown(undone)).toEqual(["repeated", true]);
    expect(shown(redoDocument(undone))).toEqual(["after the edit", true]);
    // A setup that no check covers keeps the newest one, as out of date.
    expect(shown({ project: withLoad(undone.project!, 12) })).toEqual(["after the edit", false]);
  });

  test("a record is out of date after any edit that changes the answer, wherever the project keeps it", async () => {
    const sample = await createLocalSampleProject("bracket", "static_stress");
    const custom = { id: "custom-1", name: "My alloy", category: "metal", youngsModulus: 7e10, poissonRatio: 0.33, density: 2700, yieldStrength: 2e8 } as unknown as NonNullable<Project["customMaterials"]>[number];
    const thermal = { ...study, id: "thermal", type: "steady_state_thermal", loads: [{ id: "heat", type: "heat_flux", selectionRef: "load-selection", parameters: { value: 5 }, status: "complete" }] } as unknown as Study;
    const solved = {
      ...study,
      materialAssignments: [{ ...study.materialAssignments[0]!, materialId: custom.id }],
      loads: [{ id: "load-a", type: "temperature", selectionRef: "body-selection", parameters: { sourceStudyId: "thermal" }, status: "complete" }]
    } as unknown as typeof study;
    const base = { customMaterials: [custom], geometryFiles: sample.project.geometryFiles, studies: [solved, thermal] };
    const digest = (changes: Partial<typeof base> = {}, changed: typeof study = solved, displayModel = sample.displayModel) => convergenceSetupFingerprint({ project: { ...base, ...changes }, study: changed, caseId: "case-a", displayModel });
    const original = digest();
    expect(digest()).toBe(original);
    const edited = {
      materialDefinition: digest({ customMaterials: [{ ...custom, youngsModulus: 2e11 }] }),
      geometry: digest({ geometryFiles: sample.project.geometryFiles.map((file) => ({ ...file, metadata: { ...file.metadata, coreCloudGeometry: { kind: "structured_block" } } })) as never }),
      displayGeometry: digest({}, solved, { ...sample.displayModel, coreCloudGeometry: { kind: "structured_block" } as never }),
      connections: digest({}, { ...solved, contacts: [{ id: "tie", type: "tie", source: "body-selection", target: "load-selection" }] as never }),
      solverSettings: digest({}, { ...solved, solverSettings: { nonlinear: true } as never }),
      thermalLoads: digest({ studies: [solved, { ...thermal, loads: thermal.loads.map((load) => ({ ...load, parameters: { value: 9 } })) } as Study] }),
      selectedFaces: digest({}, { ...solved, namedSelections: solved.namedSelections.map((selection) => ({ ...selection, geometryRefs: [{ ...selection.geometryRefs[0]!, entityId: "elsewhere" }] })) })
    };
    for (const [what, changed] of Object.entries(edited)) expect(changed, what).not.toBe(original);
  });

  test("a record is still current after its project was saved to a file and opened again", async () => {
    for (const name of ["bracket", "cantilever"] as const) {
      const { project: saved, displayModel } = await createLocalSampleProject(name, "static_stress");
      const study = saved.studies[0] as Extract<Study, { type: "static_stress" }>;
      const caseId = solvedLoadCaseId(study, undefined)!;
      const record = { id: "r", studyId: study.id, caseId, createdAt: "2026-09-01T00:00:00.000Z", completedAt: "2026-09-01T00:01:00.000Z", setupFingerprint: convergenceSetupFingerprint({ project: saved, study, caseId, displayModel }), rungs: (["coarse", "medium", "fine"] as const).map((requestedPreset) => ({ requestedPreset, status: "failed" as const, skipReason: "no mesh" })), classification: "inconclusive" as const };
      const file = buildLocalProjectFile({ ...saved, convergenceRecords: [record] }, displayModel, "2026-09-01T00:02:00.000Z");
      const opened = openLocalProjectPayload(JSON.parse(JSON.stringify(file)));
      expect(convergenceRecordForCase({ project: opened.project, study: opened.project.studies[0] as typeof study, caseId, displayModel: opened.displayModel }), name).toMatchObject({ current: true, record: { importedFromFile: true } });
    }
  });

  test("the cantilever sample converges on its 0.513 mm tip displacement and flags the clamped root", { timeout: 120000 }, async () => {
    const { project, displayModel } = await createLocalSampleProject("cantilever", "static_stress");
    const sample = project.studies[0]!;
    if (sample.type !== "static_stress") throw new Error("Expected the static sample.");
    expect(solverFrameExtentsMm(sample, displayModel)).toEqual({ min: [0, 0, 0], max: [180, 24, 24] });

    const record = await runMeshConvergence(sample, sample.loadCases?.[0]?.id ?? "case-default", { point: [180, 12, 12] }, displayModel, { project });
    expect(record.rungs.map((rung) => rung.status)).toEqual(["complete", "complete", "complete"]);
    expect(record.rungs[2]!.maxDisplacement).toBeCloseTo(0.5133, 3);
    // The middle of the loaded face, not a point of the viewer's own space near the clamp.
    expect(record.rungs[2]!.probeDisplacement).toBeCloseTo(0.511, 2);

    const { displacement, peak_stress: stress } = analyzeConvergence(record);
    expect(displacement.verdict).toBe("converged");
    expect(displacement.observedOrder!).toBeGreaterThan(1.5);
    // Timoshenko tip deflection of the 68.9 GPa bar, less the end effects a beam ignores.
    expect(displacement.extrapolated!).toBeGreaterThan(0.512);
    expect(displacement.extrapolated!).toBeLessThan(0.516);
    expect(stress.verdict).toBe("singular_suspected");
    expect(record.rungs[2]!.peakStressSite).toBe("support_edge");
    expect(convergenceHeadline(record)).toBe("Movement settled, highest stress keeps rising");
    // Away from the clamp the meshes agree on the stress. The bar has no inside corner.
    expect(lastMeshesAgree(analyzeRegionStress(record, ["rest"])!)).toBe(true);
    expect(record.rungs.map(({ regions }) => regions?.held_edge?.stress)).toEqual(record.rungs.map((rung) => rung.rawElementPeakVonMises));
    expect(record.rungs[2]!.regions).toMatchObject({ rest: { stress: expect.closeTo(36.5, 0) }, held_edge: { bandMm: expect.closeTo(9.6, 6) } });
    expect(record.rungs[2]!.regions!.corner).toBeUndefined();
    expect(describeConvergence(stress, "SI", record.rungs[2]!.peakStressSite)).toContain("edge of a rigid support");
    expect(MeshConvergenceRecordSchema.parse(record)).toEqual(record);
  });
});
