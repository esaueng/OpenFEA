import type { RunVariantResult } from "@openfea/schema";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { beforeEach, expect, test, vi } from "vitest";
import { keptRuns, loadRunCopy, loadRunPicture } from "../lib/runCopyStore";
import type { LocalResultBundle } from "../projectFile";
import { keepRunCopy } from "./keepRunCopy";
import { computedResults, dynamicResults, sampleProject, staticResults } from "./testSupport";

beforeEach(() => vi.stubGlobal("indexedDB", new IDBFactory()));

const inputs = await sampleProject();
const noCaseToLoad = async () => { throw new Error("Nothing is stored separately."); };
const keep = (bundle: LocalResultBundle, loadCase: Parameters<typeof keepRunCopy>[2] = noCaseToLoad) => keepRunCopy({ ...inputs, runId: bundle.completedRunId!, bundle }, { project: inputs.project, undo: [], redo: [] }, loadCase);

const caseOf = (id: string, kind: RunVariantResult["kind"], stress: number): RunVariantResult => {
  const { summary, fields } = computedResults("run-1", stress);
  return { id, name: id, kind, ...(kind === "case" ? { caseId: id } : kind === "combination" ? { combinationId: id } : {}), summary, fields };
};

test("keeps every load case, combination and envelope with its figures and its picture", async () => {
  const variants = [caseOf("wind", "case", 10), caseOf("snow", "case", 30), caseOf("both", "combination", 20), caseOf("all", "envelope", 30)];
  await keep({ ...computedResults("run-1"), variants });
  const { copy, picturedCases } = (await loadRunCopy("run-1"))!;
  expect(copy.cases).toEqual(variants.map(({ fields: _fields, ...rest }) => rest));
  expect(picturedCases).toEqual(["wind", "snow", "both", "all"]);
  expect(Array.from((await loadRunPicture("run-1", "snow"))!.picture.fields[0]!.values!)).toEqual([1, 2, 30]);
});

test("a run without load cases has one with an empty id", async () => {
  await keep(computedResults("run-1"));
  expect(await loadRunCopy("run-1")).toMatchObject({ copy: { cases: [{ id: "", name: "" }] }, picturedCases: [""] });
});

test("reads the cases of a run over time that are stored one by one", async () => {
  const { provenance } = computedResults("run-1").summary;
  const bundle = dynamicResults("run-1");
  const summary = { ...bundle.summary, provenance } as LocalResultBundle["summary"];
  const loaded: string[] = [];
  await keep({
    ...bundle, summary, fields: [], variants: undefined,
    variantRefs: ["wind", "snow"].map((id) => ({ id, name: id, kind: "case", caseId: id, persistedSeparately: true }))
  } as LocalResultBundle, async (_runId, caseId) => {
    loaded.push(caseId);
    return { summary, fields: bundle.fields };
  });
  expect(loaded).toEqual(["wind", "snow"]);
  expect((await loadRunPicture("run-1", "snow"))!.picture.fields.map(({ type, timeSeconds }) => [type, timeSeconds])).toEqual([["stress", 0.015], ["displacement", 0.015]]);
});

test("keeps nothing of an estimate, and nothing once the project is closed", async () => {
  await keep(staticResults("run-1"));
  await keepRunCopy({ ...inputs, runId: "run-2", bundle: computedResults("run-2") }, { project: null, undo: [], redo: [] }, noCaseToLoad);
  expect((await keptRuns()).size).toBe(0);
});

test("results without a surface keep their figures", async () => {
  await keep({ ...computedResults("run-1"), surfaceMesh: undefined });
  expect(await loadRunCopy("run-1")).toMatchObject({ copy: { runId: "run-1" }, picturedCases: [] });
});
