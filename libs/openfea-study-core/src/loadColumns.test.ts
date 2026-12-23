import { StudySchema, type Load, type Study } from "@openfea/schema";
import { describe, expect, it } from "vitest";
import { loadColumns, solvedColumns, storedColumns, type LoadColumn } from "./loadColumns";
import { createStudy } from "./studyTypes";

const load = (id: string): Load => ({ id, type: "force", selectionRef: "face", parameters: { value: 1, direction: [0, 0, -1], label: id }, status: "complete" });
const studyWith = (loads: Load[], stored: Pick<Study, "loadCases" | "loadCombinations"> = {}): Study => ({ ...createStudy("static_stress", { id: "s", projectId: "p" }), loads, ...stored }) as Study;
const column = (id: string, factors: Record<string, number>, enabled = true): LoadColumn => ({ id, name: id.toUpperCase(), enabled, factors: new Map(Object.entries(factors)) });
/** Columns as plain data, whatever the order the loads were put in. */
const table = (columns: readonly LoadColumn[]) => columns.map(({ factors, ...rest }) => ({ ...rest, factors: Object.fromEntries(factors) }));
const written = (loadIds: string[], columns: LoadColumn[]) => StudySchema.parse(studyWith(loadIds.map(load), storedColumns(loadIds.map(load), columns)));

describe("load columns", () => {
  it("reads cases and combinations as they are stored", () => {
    const study = studyWith(["a", "b", "c"].map(load), {
      loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: ["a", "b"] }, { id: "side", name: "Side", enabled: false, loadIds: ["c"] }],
      loadCombinations: [{ id: "storm", name: "Storm", enabled: true, factors: [{ caseId: "down", factor: 1.2 }, { caseId: "side", factor: 0 }] }]
    });
    expect(table(loadColumns(study))).toEqual([
      { id: "down", name: "Down", enabled: true, factors: { a: 1, b: 1 } },
      { id: "side", name: "Side", enabled: false, factors: { c: 1 } },
      { id: "storm", name: "Storm", enabled: true, factors: { a: 1.2, b: 1.2 } }
    ]);
    expect(solvedColumns(study).map(({ id }) => id)).toEqual(["down", "storm"]);
    expect(storedColumns(study.loads, loadColumns(study)).loadCases).toEqual(study.loadCases);
  });

  it("puts all loads of a study without load cases in one", () => {
    expect(table(loadColumns({ loads: [load("a"), load("b")] }))).toEqual([{ id: "case-default", name: "Default", enabled: true, factors: { a: 1, b: 1 } }]);
  });

  it("tells a case and a combination with one id apart", () => {
    const study = studyWith([load("a")], {
      loadCases: [{ id: "x", name: "Case", enabled: true, loadIds: ["a"] }],
      loadCombinations: [{ id: "x", name: "Combination", enabled: true, factors: [{ caseId: "x", factor: 2 }] }]
    });
    expect(loadColumns(study).map(({ id }) => id)).toEqual(["x", "combination:x"]);
  });

  it("shows a case with one load that a person switched off, but not one that only holds a load", () => {
    const loads = [load("a"), load("b")];
    const study = studyWith(loads, { loadCases: [{ id: "case-2", name: "Mine", enabled: false, loadIds: ["a"] }, { id: "load:b", name: "b", enabled: false, loadIds: ["b"] }] });
    expect(loadColumns(study).map(({ name }) => name)).toEqual(["Mine"]);
    // Switched on elsewhere, it is a load case.
    expect(loadColumns({ ...study, loadCases: study.loadCases!.map((loadCase) => ({ ...loadCase, enabled: true })) }).map(({ name }) => name)).toEqual(["Mine", "b"]);
  });

  it("keeps every id apart when an earlier version used the hidden cases as load cases", () => {
    const factored = written(["a", "b"], [column("one", { a: 2, b: 1 })]);
    const [first, second] = factored.loadCases!;
    let study: Study = { ...factored, loadCases: [{ ...first!, enabled: true }, { ...second!, loadIds: ["b", "a"] }] } as Study;
    const read = table(loadColumns(study));
    expect(read.map(({ id, factors }) => [id, factors])).toEqual([["case:load:a", { a: 1 }], ["case:load:b", { a: 1, b: 1 }], ["one", { a: 3, b: 1 }]]);
    for (let round = 0; round < 3; round += 1) {
      study = StudySchema.parse({ ...study, ...storedColumns(study.loads, loadColumns(study)) });
      expect(table(loadColumns(study))).toEqual(read);
    }
    const ids = [...study.loadCases!, ...study.loadCombinations!].map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps plain load cases until a load needs a factor or a second one", () => {
    const plain = written(["a", "b"], [column("one", { a: 1 }), column("two", { b: 1 }), column("three", {})]);
    expect(plain.loadCases!.map(({ id }) => id)).toEqual(["one", "two", "three"]);
    expect(plain.loadCombinations).toEqual([]);

    const factored = written(["a", "b"], [column("one", { a: 1 }), column("two", { b: 1.5 })]);
    expect(factored.loadCases).toEqual([
      { id: "one", name: "ONE", enabled: true, loadIds: ["a"] },
      { id: "load:b", name: "b", enabled: false, loadIds: ["b"] }
    ]);
    expect(factored.loadCombinations).toEqual([{ id: "two", name: "TWO", enabled: true, factors: [{ caseId: "load:b", factor: 1.5 }] }]);

    const shared = written(["a", "b"], [column("one", { a: 1, b: 1 }), column("two", { b: 1 })]);
    expect(shared.loadCases!.map(({ id }) => id)).toEqual(["load:a", "load:b"]);
    expect(shared.loadCombinations!.map(({ id }) => id)).toEqual(["one", "two"]);
  });

  it("keeps a load that is in no column, and a column of a combination that has no load", () => {
    const study = written(["a", "b"], [column("one", { a: 2 }), column("empty", {})]);
    expect(study.loadCases!.map(({ id, enabled }) => [id, enabled])).toEqual([["load:a", false], ["load:b", false]]);
    expect(table(loadColumns(study))).toEqual(table([column("one", { a: 2 }), column("empty", {})]));
    expect(table(loadColumns(written(["a"], [column("one", {})])))).toEqual(table([column("one", {})]));
  });

  it("gives back every table it stores, and the first storage when a change is undone by hand", () => {
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const factors = [0, 0, 1, 1, 1, 1.5, -1, 0.1, 1e-9, 1000];
    for (let round = 0; round < 500; round += 1) {
      const loadIds = Array.from({ length: random(6) }, (_, index) => `L${index}`);
      const columns = Array.from({ length: 1 + random(5) }, (_, index) => column(
        `c${index}`,
        Object.fromEntries(loadIds.flatMap((id) => { const factor = factors[random(round % 2 ? factors.length : 5)]!; return factor ? [[id, factor]] : []; })),
        random(3) > 0
      ));
      const study = written(loadIds, columns);
      expect(table(loadColumns(study))).toEqual(table(columns));
      const changed = columns.map((item, index) => (index ? item : { ...item, factors: new Map([...item.factors, ...(loadIds.length ? [["L0", 3] as const] : [])]) }));
      const back = storedColumns(study.loads, loadColumns(written(loadIds, changed)).map((item, index) => ({ ...item, factors: columns[index]!.factors })));
      expect(back).toEqual({ loadCases: study.loadCases, loadCombinations: study.loadCombinations });
    }
  });
});
