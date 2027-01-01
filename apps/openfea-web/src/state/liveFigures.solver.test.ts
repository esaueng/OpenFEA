// The live figures against runs of the same setups: samples opened, meshed and
// solved the way the app does it. Whatever `answerFor` says of a run on a mesh
// that is not checked, the added unit loads must say too.
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import type { DisplayModel, Load, Project, Study } from "@openfea/schema";
import { studyOfUnitLoads } from "@openfea/core-adapter";
import { generateMesh, loadSampleProject, type SampleModelId } from "../lib/api";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { runMeshOperation } from "../workers/meshOperations";
import type { MeshWorkerPayloads } from "../workers/meshProtocol";
import { packedPreparedPlaybackFieldSlot } from "../resultPlaybackCache";
import { resolveSafetyFactorBasis } from "../safetyFactorBasis";
import { resultFieldForUnits } from "../unitDisplay";
import { createLiveSolver } from "../workers/liveSolve";
import { solveRecorded } from "../workers/recordedSolve";
import { answerFor, judgedPeakOf, movementMm, regionsOf } from "./answer";
import { goalOf } from "./goals";
import { createLiveFigures } from "./liveFigures";
import { livePictureFor } from "./liveSurface";
import type { ResultData } from "./resultSession";
import { hasSameMaterialAt, liveNeedsOf, liveSetupOf, missingLoads, type LiveFields } from "./liveSetup";

vi.stubGlobal("Worker", class {});
vi.mock("../workers/meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: MeshWorkerPayloads["meshStepFile"]) => runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk),
  cancelMeshWork: () => {}
}));

type StaticStudy = Extract<Study, { type: "static_stress" }>;
interface Opened { project: Project; displayModel: DisplayModel; study: StaticStudy }

async function open(sample: SampleModelId): Promise<Opened> {
  const { project, displayModel } = await loadSampleProject(sample, "static_stress");
  const { study } = await generateMesh(project.studies[0]!.id, "coarse", project.studies[0]!, displayModel);
  return { project: { ...project, studies: [study] }, displayModel, study: study as StaticStudy };
}

async function solveLive(solver: ReturnType<typeof createLiveSolver>, { project, displayModel }: Opened, study: StaticStudy, known: LiveFields | null = null) {
  const needs = liveNeedsOf(project, study, displayModel)!;
  const missing = missingLoads(needs, known);
  const outcome = !missing.length ? { ok: true as const, fields: [] } : await solver.solve({ stiffnessKey: needs.stiffnessKey, study: studyOfUnitLoads(study, missing.map(({ unit }) => unit)), loadedAs: study, displayModel, customMaterials: project.customMaterials ?? [], maxUnknowns: 1e6 });
  if (!outcome.ok) throw new Error(outcome.message);
  const kept = known?.stiffnessKey === needs.stiffnessKey ? known : null;
  const fields: LiveFields = {
    stiffnessKey: needs.stiffnessKey,
    part: ("part" in outcome && outcome.part) || kept!.part,
    base: ("base" in outcome && outcome.base) || kept?.base,
    byLoad: new Map([...(kept?.byLoad ?? []), ...missing.map(({ key }, index) => [key, outcome.fields[index]!] as const)])
  };
  return { fields, solved: missing.length, figures: (pulledId?: string) => createLiveFigures(liveSetupOf(project, study, displayModel, needs, fields, pulledId)) };
}

async function run({ project, displayModel }: Opened, study: StaticStudy) {
  const outcome = await solveRecorded({ study, displayModel, runId: "run" }, {});
  if (!outcome.ok) throw new Error(outcome.reason);
  const { summary, variants = [] } = outcome.result as Pick<ResultData, "summary" | "variants">;
  const answer = answerFor({ project: { ...project, studies: [study] }, study, displayModel, result: { summary, variants, outdatedBy: null } })!;
  if (summary.provenance === undefined || !("maxStress" in summary)) throw new Error("Expected stresses.");
  const cases = variants.filter(({ kind }) => kind !== "envelope").map((variant) => variant.summary);
  return { answer, summaries: (cases.length ? cases : [summary]) as Array<typeof summary> };
}

const RELATIVE = 1e-6;
const close = (found: number, expected: number) => expect(Math.abs(found / expected - 1)).toBeLessThan(RELATIVE);
const withLoad = (study: StaticStudy, change: (load: Load) => Partial<Load["parameters"]>): StaticStudy => ({ ...study, loads: study.loads.map((load, index) => (index ? load : { ...load, parameters: { ...load.parameters, ...change(load) } })) }) as StaticStudy;

/** The samples name the loads of their case, so an added one is in none. */
const inOneCase = (study: StaticStudy) => ({ ...study, loadCases: [{ id: "all", name: "All", enabled: true, loadIds: study.loads.map(({ id }) => id) }] }) as StaticStudy;

/** Compares what is said live of one size of the first load with a run of it. */
async function compare(opened: Opened, study: StaticStudy, live: Awaited<ReturnType<typeof solveLive>>, size: number) {
  const { answer, summaries } = await run(opened, withLoad(study, () => ({ value: size })));
  const said = live.figures(study.loads[0]!.id).at(size);
  const factor = resolveSafetyFactorBasis({ study, customMaterials: opened.project.customMaterials, displayModel: opened.displayModel, unitSystem: "SI" }).factor;
  const left = answer.openPoints.map(({ id, judgedFrom }) => ({ id, judgedFrom }));
  expect(said.leftOut).toEqual(["corner", "held_edge"].filter((place) => left.some(({ id }) => id === place)));
  close(said.safetyFactor!.value, factor * Math.min(...summaries.map((summary) => judgedPeakOf(regionsOf(summary), left)!.peak.safetyFactor!)));
  close(said.movementMm.value, Math.max(...summaries.map(movementMm)));
  expect(said.state === "misses").toBe(answer.kind === "no");
  return { said, answer };
}

describe("live figures", { timeout: 120_000 }, () => {
  const opened: Partial<Record<SampleModelId, Opened>> = {};
  beforeAll(async () => {
    [opened.bracket, opened.cantilever] = await Promise.all([open("bracket"), open("cantilever")]);
  }, 60_000);
  const solver = () => createLiveSolver(async () => ({}));

  test("follow the bracket's load, with its sharp corner left out, to the size it holds to", async () => {
    const { study } = opened.bracket!;
    const live = await solveLive(solver(), opened.bracket!, study);
    const figures = live.figures(study.loads[0]!.id);
    const holdsTo = figures.holdsTo()!.size;
    const { said } = await compare(opened.bracket!, study, live, holdsTo * 0.999);
    expect(said).toMatchObject({ state: "holds", leftOut: ["corner"] });
    expect((await compare(opened.bracket!, study, live, holdsTo * 1.001)).answer.kind).toBe("no");
    close(figures.at(holdsTo).safetyFactor!.value, goalOf(study).safetyFactor!);
  });

  test("keep the factorization and the unit loads for another direction and size", async () => {
    const { study } = opened.cantilever!;
    const kept = solver();
    const first = await solveLive(kept, opened.cantilever!, study);
    expect(first.solved).toBe(3);
    const turned = withLoad(study, () => ({ direction: [0.6, -0.8, 0], directionMode: "custom" }));
    const again = await solveLive(kept, opened.cantilever!, turned, first.fields);
    expect(again.solved).toBe(0);
    await compare(opened.cantilever!, turned, again, 321);
  });

  test("judge the worst of several cases, with a second load and its factor", async () => {
    const { study } = opened.cantilever!;
    const [load] = study.loads;
    const weight = { ...load!, id: "side", parameters: { ...load!.parameters, value: 80, direction: [0, 0, 1], directionMode: "custom" } } as Load;
    const both = {
      ...study, loads: [load!, weight],
      loadCases: [{ id: "a", name: "A", enabled: true, loadIds: [load!.id] }, { id: "b", name: "B", enabled: true, loadIds: ["side"] }],
      loadCombinations: [{ id: "c", name: "Both", enabled: true, factors: [{ caseId: "a", factor: 1.35 }, { caseId: "b", factor: 1.5 }] }]
    } as StaticStudy;
    const live = await solveLive(solver(), opened.cantilever!, both);
    const { said } = await compare(opened.cantilever!, both, live, 400);
    expect(said.safetyFactor!.caseName).toBe("Both");
    // One that the pulled load is not in does not change with it.
    const figures = live.figures(load!.id);
    expect(figures.holdsTo()!.size).toBeGreaterThan(400);
  });

  test("count the own weight, a temperature and a support that moves", async () => {
    const { study } = opened.cantilever!;
    const [load] = study.loads;
    const { selectionRef } = study.materialAssignments[0]!;
    const weight = { ...load!, id: "weight", type: "volume_force", selectionRef, selectionRefs: undefined, parameters: { value: 26_500, units: "N/m^3", direction: [0, 0.6, -0.8], directionMode: "custom" } } as unknown as Load;
    const warm = { ...load!, id: "warm", type: "temperature", selectionRef, selectionRefs: undefined, parameters: { value: 45, referenceTemperature: 20, units: "°C" } } as unknown as Load;
    const [held] = study.constraints;
    const moved = ["x", "y", "z"].map((component, index) => ({ ...held!, id: `moved-${component}`, type: "prescribed_displacement", parameters: { component, value: [0, 0.2, 0][index] } }));
    const full = inOneCase({ ...study, constraints: moved, loads: [load!, weight, warm] } as unknown as StaticStudy);
    const live = await solveLive(solver(), opened.cantilever!, full);
    expect(live.fields.base).toBeDefined();
    expect(live.solved).toBe(3 + 3 + 1);
    for (const size of [250, 900]) await compare(opened.cantilever!, full, live, size);
  });

  test.each(["x", "z"] as const)("take a part printed along %s to be as strong as its own loads find it", async (layerOrientation) => {
    const { study, project, displayModel } = opened.bracket!;
    const printed = withLoad({
      ...study,
      materialAssignments: study.materialAssignments.map((item) => ({ ...item, materialId: "mat-petg", parameters: { manufacturingProcessId: "fdm", infillDensity: 60, wallCount: 3, layerOrientation } }))
    } as StaticStudy, () => ({ direction: [0, 1, 0], directionMode: "custom" }));
    const live = await solveLive(solver(), opened.bracket!, printed);
    await compare(opened.bracket!, printed, live, 100);
    // Turning the load changes the material, so nothing that was solved is right any more.
    const turned = withLoad(printed, () => ({ direction: [1, 0, 0] }));
    const keys = [printed, turned].map((item) => liveNeedsOf(project, item, displayModel)!.stiffnessKey);
    expect(keys[0]).not.toBe(keys[1]);
  });

  test("know at which size another load decides across which layers a printed part is loaded", () => {
    const { study, project, displayModel } = opened.bracket!;
    const [load] = study.loads;
    const parameters = { manufacturingProcessId: "fdm", infillDensity: 60, wallCount: 3, layerOrientation: "x" };
    const across = { ...load!, id: "across", parameters: { ...load!.parameters, value: 100, direction: [0, 1, 0], directionMode: "custom" } } as Load;
    const along = { ...load!, parameters: { ...load!.parameters, value: 10, direction: [1, 0, 0], directionMode: "custom" } } as Load;
    const of = (materialId: string) => inOneCase({ ...study, loads: [along, across], materialAssignments: study.materialAssignments.map((item) => ({ ...item, materialId, parameters: materialId === "mat-petg" ? parameters : {} })) } as StaticStudy);
    expect([10, 20, 10_000].map((size) => hasSameMaterialAt(project, of("mat-petg"), displayModel, along.id, size))).toEqual([true, true, false]);
    expect(hasSameMaterialAt(project, of("mat-aluminum-7075"), displayModel, along.id, 10_000)).toBe(true);
  });

  test("say nothing while loads cancel, and what a larger one does", async () => {
    const { study } = opened.cantilever!;
    const [load] = study.loads;
    const against = { ...load!, id: "against", parameters: { ...load!.parameters, value: 2000, direction: (load!.parameters.direction as number[]).map((value) => -value), directionMode: "custom" } } as Load;
    const opposed = inOneCase({ ...study, loads: [load!, against] } as StaticStudy);
    const figures = (await solveLive(solver(), opened.cantilever!, opposed)).figures(load!.id);
    for (const size of [2000, 2000 * (1 + 1e-12)]) expect(figures.at(size)).toMatchObject({ state: "open", movementMm: { value: 0 }, safetyFactor: { value: Infinity } });
    expect(figures.at(100).state).toBe("misses");
    expect(figures.holdsTo()!.size).toBeGreaterThan(2000);
    // The edge of the held face counts while it holds, and is left out where it alone would miss.
    const alone = (await solveLive(solver(), opened.cantilever!, study)).figures(load!.id);
    expect(alone.at(100).leftOut).toEqual([]);
    expect(alone.holdsTo()!.leftOut).toEqual(["held_edge"]);
  });

  test("judge the stress from the distance the study chose", async () => {
    const { study } = opened.bracket!;
    const live = await solveLive(solver(), opened.bracket!, study);
    const usual = live.fields.part.distances.corner!.usualMm;
    for (const mm of [0, usual / 2, usual * 1.5]) await compare(opened.bracket!, { ...study, judgedFromMm: { corner: mm } }, { ...live, figures: (id?: string) => {
      const chosen = { ...study, judgedFromMm: { corner: mm } };
      return createLiveFigures(liveSetupOf(opened.bracket!.project, chosen, opened.bracket!.displayModel, liveNeedsOf(opened.bracket!.project, chosen, opened.bracket!.displayModel)!, live.fields, id));
    } }, 500);
  });

  test("color the part as a run of the pulled load does, in the units on screen", async () => {
    const { displayModel, study } = opened.bracket!;
    const solve = async (size: number) => {
      const outcome = await solveRecorded({ study: withLoad(study, () => ({ value: size })), displayModel, runId: "run" }, {});
      if (!outcome.ok) throw new Error(outcome.reason);
      const { summary, fields, surfaceMesh } = outcome.result as Pick<ResultData, "summary" | "fields" | "surfaceMesh">;
      return { summary, fields, surfaceMesh, variants: [], variantRefs: [], activeVariantId: "", solverMeshSummary: null } as ResultData;
    };
    const [shown, wanted, live] = [await solve(1000), await solve(1700), await solveLive(solver(), opened.bracket!, study)];
    const pictureOf = (data: ResultData, unitSystem: "SI" | "US") => livePictureFor({ data, fields: data.fields, study, live: live.fields, figures: live.figures(study.loads[0]!.id), unitSystem });
    for (const unitSystem of ["SI", "US"] as const) {
      const picture = pictureOf(shown, unitSystem)!;
      picture.draw(1700);
      for (const type of ["stress", "displacement"] as const) {
        const field = resultFieldForUnits(wanted.fields.find((item) => item.type === type && item.location === "node" && item.surfaceMeshRef === wanted.surfaceMesh!.id && (item.component ?? "von_mises") === (type === "stress" ? "von_mises" : item.component ?? "von_mises"))!, unitSystem);
        const slot = packedPreparedPlaybackFieldSlot(picture.cache, 0, type, "node", type === "stress" ? "von_mises" : undefined, wanted.surfaceMesh!.id)!;
        expect(slot.length).toBe(field.values.length);
        expect(slot.descriptor.units).toBe(field.units);
        const largest = Math.max(...field.values.map(Math.abs));
        // The colors are single precision.
        expect(Math.max(...field.values.map((value, node) => Math.abs(value - slot.values[slot.offset + node]!))) / largest).toBeLessThan(1e-5);
        if (type === "displacement") expect(Math.max(...field.vectors!.flatMap((vector, node) => vector.map((value, axis) => Math.abs(value - slot.vectors[(slot.vectorOffset + node) * 3 + axis]!)))) / largest).toBeLessThan(1e-5);
      }
    }
    const other = { ...shown, surfaceMesh: { ...shown.surfaceMesh!, nodeMap: shown.surfaceMesh!.nodeMap!.slice(1) } };
    expect(pictureOf(other, "SI")).toBeNull();
    expect(pictureOf({ ...shown, variantRefs: [{ id: "all", name: "All", kind: "envelope" }], activeVariantId: "all" } as unknown as ResultData, "SI")).toBeNull();
  });

  test("hold a movement limit, and stop at yield", async () => {
    const { study } = opened.cantilever!;
    const asking = (goal: StaticStudy["goal"]) => ({ ...study, goal }) as StaticStudy;
    const live = async (goal: StaticStudy["goal"]) => (await solveLive(solver(), opened.cantilever!, asking(goal))).figures(study.loads[0]!.id);
    const stiff = await live({ maxDisplacementMm: 0.05 });
    close(stiff.at(stiff.holdsTo()!.size).movementMm.value, 0.05);
    expect((await live({ maxDisplacementMm: 1000 })).holdsTo()).toBeUndefined();
    expect((await live({ safetyFactor: 0.5 })).holdsTo()).toBeUndefined();
    expect((await live({})).at(100).state).toBe("open");
  });
});
