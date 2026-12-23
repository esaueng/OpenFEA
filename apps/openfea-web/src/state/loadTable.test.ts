import { ProjectSchema, STUDY_ANALYSIS_TYPES, type Study } from "@openfea/schema";
import { loadColumns } from "@openfea/study-core";
import { describe, expect, test } from "vitest";
import { studyDiagnostics } from "../runReadiness";
import { createDocumentActions } from "./documentActions";
import { addLoadColumn, duplicateLoadColumn, isOnePlainCase, loadTableRules, removeLoadColumn, renameLoadColumn, setLoadFactor, switchLoadColumn, withNewLoad, withoutLoad } from "./loadTable";
import { runInputsSignature } from "./runInputs";
import { deriveStudyForType } from "./studyCommands";
import type { Edit } from "./studyEdit";
import { activeStudyOf, logOf, runtimeFor, sampleProject, sampleWorkspace } from "./testSupport";

const { project, study: sample } = await sampleProject();
const load = (id: string) => ({ ...sample.loads[0]!, id, parameters: { ...sample.loads[0]!.parameters, label: id } });
const study = {
  ...sample, loads: ["L1", "L2", "L3"].map(load), loadCombinations: [],
  loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: ["L1", "L2"] }, { id: "side", name: "Side", enabled: true, loadIds: ["L3"] }]
} as Study;
const dynamic = deriveStudyForType(study, "dynamic_structural", { id: "dynamic", name: "Dynamic" });

function done(edit: Edit): { study: Study; message: string } {
  if (!edit || "rejected" in edit) throw new Error(JSON.stringify(edit));
  expect(ProjectSchema.safeParse({ ...project, studies: [edit.study] }).error?.issues ?? []).toEqual([]);
  return edit;
}
/** The names and factors of a study's columns. */
const table = (of: Study) => Object.fromEntries(loadColumns(of).map(({ name, factors }) => [name, Object.fromEntries(factors)]));
const stored = ({ loadCases, loadCombinations }: Study) => ({ loadCases, loadCombinations });

describe("what a table may do", () => {
  test.each(STUDY_ANALYSIS_TYPES)("%s", (type) => {
    expect(loadTableRules({ type })).toEqual({ hasColumns: ["static_stress", "dynamic_structural"].includes(type), takesFactors: type === "static_stress" });
  });

  test("a load over time moves a load instead of sharing it, and takes no factor", () => {
    const moved = done(setLoadFactor(dynamic, "side", "L1", 1));
    expect(table(moved.study)).toEqual({ Down: { L2: 1 }, Side: { L1: 1, L3: 1 } });
    expect(moved.study.loadCombinations).toEqual([]);
    expect(setLoadFactor(dynamic, "side", "L1", 2)).toEqual({ rejected: "L1 can only act in full here, because a load over time study takes no factors." });
    expect(duplicateLoadColumn(dynamic, "down")).toEqual({ rejected: "In a load over time study a load is in one load case only, so a load case cannot be copied." });
    expect(done(setLoadFactor(dynamic, "down", "L1", 0)).study.loadCombinations).toEqual([]);
  });
});

describe("a change of the table", () => {
  test("keeps plain cases while each load is in one, in full", () => {
    const { study: moved } = done(setLoadFactor(done(setLoadFactor(study, "down", "L2", 0)).study, "side", "L2", 1));
    expect(stored(moved)).toEqual({ loadCases: [{ ...study.loadCases![0]!, loadIds: ["L1"] }, { ...study.loadCases![1]!, loadIds: ["L2", "L3"] }], loadCombinations: [] });
  });

  test("a factor makes a combination under the same id, and taking it back leaves the file as it was", () => {
    const { study: factored, message } = done(setLoadFactor(study, "side", "L3", 1.5));
    expect(message).toBe("1.5 × L3 is in Side.");
    expect(table(factored)).toEqual({ Down: { L1: 1, L2: 1 }, Side: { L3: 1.5 } });
    expect(factored.loadCombinations).toEqual([{ id: "side", name: "Side", enabled: true, factors: [{ caseId: "load:L3", factor: 1.5 }] }]);
    expect(stored(done(setLoadFactor(factored, "side", "L3", 1)).study)).toEqual(stored(study));
  });

  test("a new load case starts empty with the next free name, and a copy has the same factors", () => {
    const { study: three } = done(addLoadColumn(study));
    expect(table(three)).toEqual({ Down: { L1: 1, L2: 1 }, Side: { L3: 1 }, "Case 3": {} });
    const named = done(renameLoadColumn(study, "side", " Case 3 ")).study;
    expect(Object.keys(table(done(addLoadColumn(named)).study))).toEqual(["Down", "Case 3", "Case 4"]);
    const copied = done(duplicateLoadColumn(done(setLoadFactor(study, "side", "L1", -2)).study, "side")).study;
    expect(table(copied)).toMatchObject({ Side: { L1: -2, L3: 1 }, "Side copy": { L1: -2, L3: 1 } });
    expect(new Set(loadColumns(copied).map(({ id }) => id)).size).toBe(3);
    expect(Object.keys(table(done(duplicateLoadColumn(copied, "side")).study))).toEqual(["Down", "Side", "Side copy", "Side copy 2"]);
  });

  test("deleting a load case leaves its loads, names those in none, and stops at the last one", () => {
    const { study: left, message } = done(removeLoadColumn(study, "down"));
    expect(message).toBe("Down deleted. L1 and L2 are in no load case now.");
    expect(left.loads).toEqual(study.loads);
    expect(table(left)).toEqual({ Side: { L3: 1 } });
    expect(studyDiagnostics(left).filter(({ id }) => id.includes("load-case"))).toEqual([]);
    expect(removeLoadColumn(left, "side")).toEqual({ rejected: "A study needs at least one load case." });
  });

  test("switches and renames one load case, and nothing where nothing changes", () => {
    expect(loadColumns(done(switchLoadColumn(study, "side", false)).study).map(({ enabled }) => enabled)).toEqual([true, false]);
    expect(renameLoadColumn(study, "side", "  ")).toEqual({ rejected: "A load case needs a name." });
    expect(setLoadFactor(study, "side", "L3", Number.NaN)).toEqual({ rejected: "A factor needs a number." });
    expect(setLoadFactor(study, "side", "L3", -1e10)).toEqual({ rejected: "A factor can be 1,000,000,000 at most." });
    for (const nothing of [setLoadFactor(study, "side", "L3", 1), setLoadFactor(study, "side", "L1", 0), renameLoadColumn(study, "side", "Side"), switchLoadColumn(study, "side", true), removeLoadColumn(study, "gone")]) expect(nothing).toBeNull();
  });

  test("what the format cannot hold is refused in words", () => {
    let full: Study = study;
    for (let count = 2; count < 63; count += 1) full = done(addLoadColumn(full)).study;
    expect(addLoadColumn(full)).toEqual({ rejected: "A study can have 63 load cases." });
    const many = { ...study, loads: Array.from({ length: 65 }, (_, index) => load(`L${index}`)), loadCases: [{ id: "all", name: "All", enabled: true, loadIds: Array.from({ length: 65 }, (_, index) => `L${index}`) }] } as Study;
    expect(setLoadFactor(many, "all", "L1", 2)).toEqual({ rejected: "Factors, and a load in several load cases, are possible with 64 loads at most." });
  });
});

describe("loads come and go", () => {
  test("a removed load takes its row and its hidden case along", () => {
    const factored = done(setLoadFactor(done(setLoadFactor(study, "side", "L3", 1.5)).study, "side", "L1", 2)).study;
    const left = withoutLoad(factored, "L3");
    expect(table(left)).toEqual({ Down: { L1: 1, L2: 1 }, Side: { L1: 2 } });
    expect(left.loadCases!.some(({ id }) => id === "load:L3")).toBe(false);
    const none = ["L1", "L2"].reduce(withoutLoad, left);
    expect(table(none)).toEqual({ Down: {}, Side: {} });
    expect(ProjectSchema.safeParse({ ...project, studies: [none] }).success).toBe(true);
  });

  test("without the load that needed a factor the load cases are plain again, as a change of the table would store them", () => {
    const factored = done(setLoadFactor(study, "side", "L1", 2)).study;
    expect(stored(withoutLoad(factored, "L1"))).toEqual({ loadCases: [{ ...study.loadCases![0]!, loadIds: ["L2"] }, study.loadCases![1]], loadCombinations: [] });
  });

  test("a new load joins a load case with factors as well as a plain one", () => {
    const factored = done(setLoadFactor(study, "down", "L1", 2)).study;
    expect(table(withNewLoad(factored, load("L4")) as Study)).toEqual({ Down: { L1: 2, L2: 1, L4: 1 }, Side: { L3: 1 } });
    expect(table(withNewLoad(done(addLoadColumn(factored)).study, load("L4")) as Study)).toMatchObject({ Down: { L1: 2, L2: 1 }, "Case 3": { L4: 1 } });
  });

  test("a new load stays out of a load case that combines the one it goes into", () => {
    const combined = { ...study, loadCombinations: [{ id: "both", name: "Both", enabled: true, factors: [{ caseId: "down", factor: 1.35 }, { caseId: "side", factor: 1.5 }] }] } as Study;
    const next = { ...combined, ...withNewLoad(combined, load("L4"), "side") } as Study;
    expect(table(next)).toEqual({ Down: { L1: 1, L2: 1 }, Side: { L3: 1, L4: 1 }, Both: { L1: 1.35, L2: 1.35, L3: 1.5 } });
    expect(ProjectSchema.safeParse({ ...project, studies: [next] }).success).toBe(true);
  });

  test("the only load case has its head while it is off, so that it can be switched on", () => {
    const one = { ...study, loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: ["L1", "L2", "L3"] }] } as Study;
    expect(isOnePlainCase(one)).toBe(true);
    expect(isOnePlainCase(done(switchLoadColumn(one, "down", false)).study)).toBe(false);
  });

  test("a new load does not go to a load case that is off while another one is on", () => {
    const off = done(switchLoadColumn(study, "down", false)).study;
    expect(table(withNewLoad(off, load("L4")) as Study)).toEqual({ Down: { L1: 1, L2: 1 }, Side: { L3: 1, L4: 1 } });
    expect(table(withNewLoad(done(switchLoadColumn(off, "side", false)).study, load("L4")) as Study)).toMatchObject({ Down: { L4: 1 } });
  });

  test("a load case an earlier version made of a hidden one stays when it loses a load", () => {
    const factored = done(setLoadFactor(study, "side", "L3", 1.5)).study;
    const shared = { ...factored, loadCases: factored.loadCases!.map((loadCase) => (loadCase.id === "load:L3" ? { ...loadCase, name: "Wind", loadIds: ["L3", "L1"] } : loadCase)) } as Study;
    expect(table(withoutLoad(shared, "L1"))).toEqual({ Down: { L2: 1 }, Wind: { L3: 1 }, Side: { L3: 1.5 } });
  });
});

test("any row of changes gives what a plain table of numbers gives, in a file the schema takes", () => {
  let seed = 7;
  const next = (below: number) => { seed = (seed * 16807) % 2147483647; return seed % below; };
  let current = study;
  const expected = new Map(loadColumns(study).map(({ id, name, enabled, factors }) => [id, { name, enabled, factors: new Map(factors) }]));
  for (let step = 0; step < 400; step += 1) {
    const ids = [...expected.keys()];
    const id = ids[next(ids.length)]!;
    const column = expected.get(id)!;
    const kind = next(8);
    if (kind === 0 && ids.length < 6) {
      current = done(next(2) ? addLoadColumn(current) : duplicateLoadColumn(current, id)).study;
      const { id: added, name, enabled, factors } = loadColumns(current).at(-1)!;
      expected.set(added, { name, enabled, factors: new Map(factors.size ? column.factors : []) });
    } else if (kind === 1 && ids.length > 1) {
      current = done(removeLoadColumn(current, id)).study;
      expected.delete(id);
    } else if (kind === 2) {
      current = done(switchLoadColumn(current, id, !column.enabled)).study;
      column.enabled = !column.enabled;
    } else {
      const loadId = `L${next(3) + 1}`;
      const factor = [0, 1, 1, 1.5, -2, 0.1][next(6)]!;
      const edit = setLoadFactor(current, id, loadId, factor);
      if (edit) current = done(edit).study;
      column.factors.delete(loadId);
      if (factor) column.factors.set(loadId, factor);
    }
    const byLoad = (factors: ReadonlyMap<string, number>) => [...factors].sort(([left], [right]) => left.localeCompare(right));
    expect(loadColumns(current).map(({ factors, ...rest }) => ({ ...rest, factors: byLoad(factors) }))).toEqual([...expected].map(([columnId, { factors, ...rest }]) => ({ id: columnId, ...rest, factors: byLoad(factors) })));
  }
});

test("the name of a load that has a hidden case is no input of a run", () => {
  const renamed = (of: Study) => ({ ...of, loads: of.loads.map((item) => (item.id === "L3" ? { ...item, parameters: { ...item.parameters, label: "Wind" } } : item)) }) as Study;
  const factored = done(setLoadFactor(study, "side", "L3", 1.5)).study;
  const written = done(setLoadFactor(done(setLoadFactor(renamed(factored), "side", "L3", 2)).study, "side", "L3", 1.5)).study;
  expect(written.loadCases!.at(-1)!.name).toBe("Wind");
  expect(runInputsSignature(project, written)).toBe(runInputsSignature(project, factored));
});

test("each change is one undo step, a refused one is none, and undo makes the results current again", async () => {
  const runtime = runtimeFor(await sampleWorkspace());
  const documents = createDocumentActions(runtime);
  const before = activeStudyOf(runtime);
  const { id: loadId } = before.loads[0]!;
  const columnId = loadColumns(before)[0]!.id;
  const signature = () => runInputsSignature(runtime.store.getState().document.project!, activeStudyOf(runtime));
  const solved = signature();
  expect(documents.loadTable.setFactor(columnId, loadId, 1.5)).toBeNull();
  expect(signature()).not.toBe(solved);
  documents.loadTable.add();
  documents.loadTable.duplicate(columnId);
  documents.loadTable.setEnabled(columnId, false);
  documents.loadTable.rename(columnId, "Lift");
  expect(documents.loadTable.setFactor(columnId, loadId, Infinity)).toBe("A factor needs a number.");
  documents.loadTable.remove(columnId);
  expect(logOf(runtime)[0]).toBe("Lift deleted.");
  for (let step = 0; step < 6; step += 1) documents.undo();
  expect(activeStudyOf(runtime)).toBe(before);
  expect(signature()).toBe(solved);
});
