import type { Load, LoadCase, LoadCombination, RunVariantRef, Study } from "@openfea/schema";
import { boundaryEntryName } from "./boundaryDefinition";

/**
 * A load case as the app shows it: loads that act together, each times a
 * factor. The format keeps a load in one stored case, so a column that needs a
 * factor, or a load that another column has too, is stored as a combination.
 */
export interface LoadColumn {
  /** Of the stored case or combination. It stays when a column changes from one to the other. */
  id: string;
  name: string;
  enabled: boolean;
  /** By load id. A load that is not in it, and one with factor zero, is absent. */
  factors: ReadonlyMap<string, number>;
}

type StudyLoads = Pick<Study, "loads" | "loadCases" | "loadCombinations">;

/** Names the stored case that only holds a load for combinations, or for no column at all. */
const holderId = (loadId: string) => `load:${loadId}`;

/** A stored case that is no column: switched off, with one load and named after it. */
export function holdsOneLoad({ id, enabled, loadIds }: LoadCase): boolean {
  return !enabled && loadIds.length === 1 && id === holderId(loadIds[0]!);
}

/** The load cases of a study as stored. One without any has all its loads in one. */
export function storedLoadCases({ loads, loadCases }: StudyLoads): LoadCase[] {
  return loadCases?.length ? loadCases : [{ id: "case-default", name: "Default", enabled: true, loadIds: loads.map(({ id }) => id) }];
}

export function loadColumns(study: StudyLoads): LoadColumn[] {
  const cases = storedLoadCases(study);
  const own = cases.filter((loadCase) => !holdsOneLoad(loadCase));
  const combinations = study.loadCombinations ?? [];
  const holders = study.loads.map(({ id }) => holderId(id));
  const caseIds = new Set([...holders, ...own.map(({ id }) => id)]);
  const taken = new Set([...caseIds, ...combinations.map(({ id }) => id)]);
  // An earlier version may have switched a hidden case on, or added loads to it, and may use an id for a case and a combination.
  const free = (kind: string, id: string): string => {
    const next = `${kind}:${id}`;
    if (taken.has(next)) return free(kind, next);
    taken.add(next);
    return next;
  };
  return [
    ...own.map(({ loadIds, ...loadCase }): LoadColumn => ({ ...loadCase, id: holders.includes(loadCase.id) ? free("case", loadCase.id) : loadCase.id, factors: new Map(loadIds.map((id) => [id, 1])) })),
    ...combinations.map(({ id, factors, ...combination }): LoadColumn => {
      const byLoad = new Map<string, number>();
      for (const { caseId, factor } of factors) {
        for (const loadId of cases.find((loadCase) => loadCase.id === caseId)?.loadIds ?? []) byLoad.set(loadId, (byLoad.get(loadId) ?? 0) + factor);
      }
      return { ...combination, id: caseIds.has(id) ? free("combination", id) : id, factors: new Map([...byLoad].filter(([, factor]) => factor !== 0)) };
    })
  ];
}

/** The columns a run solves. */
export const solvedColumns = (study: StudyLoads): LoadColumn[] => loadColumns(study).filter(({ enabled, factors }) => enabled && factors.size > 0);

/** A person may leave a load out of every column. No run solves it then. */
export function loadsInNoColumn(study: StudyLoads): Load[] {
  const columns = loadColumns(study);
  return study.loads.filter(({ id }) => !columns.some(({ factors }) => factors.has(id)));
}

/** The column that a result answers for, by the case or combination it was solved as. The envelope has none. */
export const columnOfResult = (columns: readonly LoadColumn[], { id, caseId, combinationId }: Pick<RunVariantRef, "id" | "caseId" | "combinationId">): LoadColumn | undefined =>
  columns.find((column) => column.id === id) ?? columns.find((column) => column.id === (caseId ?? combinationId));

/**
 * Columns as the format stores them, without what they say of other loads. The first ones stay cases while each load
 * is in one of them, in full, and later columns take it times one factor with
 * the rest of its case. All others are combinations, which are read after the
 * cases, of cases that hold one load each.
 */
export function storedColumns(loads: readonly Pick<Load, "id" | "parameters">[], table: readonly LoadColumn[]): { loadCases: LoadCase[]; loadCombinations: LoadCombination[] } {
  const columns = table.map(({ factors, ...column }): LoadColumn => ({ ...column, factors: new Map(loads.flatMap(({ id }) => (factors.get(id) ? [[id, factors.get(id)!]] : []))) }));
  const count = plainColumns(columns);
  const cases = columns.slice(0, count).map(({ factors, ...column }): LoadCase => ({ ...column, loadIds: [...factors.keys()] }));
  const placed = new Set(cases.flatMap(({ loadIds }) => loadIds));
  // Earlier versions show these by name.
  const holders = loads.flatMap((load, index): LoadCase[] => (placed.has(load.id) ? [] : [{ id: holderId(load.id), name: boundaryEntryName({ ...load, id: `L${index + 1}` }).slice(0, 128), enabled: false, loadIds: [load.id] }]));
  const loadCases = [...cases, ...holders];
  return {
    loadCases,
    loadCombinations: columns.slice(count).map(({ factors, ...column }): LoadCombination => {
      const parts = loadCases.flatMap(({ id, loadIds }) => {
        const factor = factors.get(loadIds[0]!);
        return factor === undefined ? [] : [{ caseId: id, factor }];
      });
      // The format has no combination of nothing.
      return { ...column, factors: parts.length ? parts : [{ caseId: loadCases[0]!.id, factor: 0 }] };
    })
  };
}

/** How many of the first columns can be stored as plain cases. */
function plainColumns(columns: readonly LoadColumn[]): number {
  const taken = new Set<string>();
  const count = firstWhere(columns, ({ factors }) => {
    const isPlain = [...factors].every(([loadId, factor]) => factor === 1 && !taken.has(loadId));
    for (const loadId of factors.keys()) taken.add(loadId);
    return !isPlain;
  });
  const others = columns.slice(count);
  return firstWhere(columns.slice(0, count), ({ factors }) => others.some((other) => new Set([...factors.keys()].map((loadId) => other.factors.get(loadId))).size > 1));
}

function firstWhere<Item>(items: readonly Item[], found: (item: Item) => boolean): number {
  const index = items.findIndex(found);
  return index < 0 ? items.length : index;
}
