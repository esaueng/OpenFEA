import type { LoadCase, LoadCombination, Study, SupportedStudyType } from "@openfea/schema";
import { holdsOneLoad, loadColumns, loadsInNoColumn, STUDY_TYPES } from "@openfea/study-core";
import { loadDisplayLabels } from "./supportLabels";
import { capitalize, joinWords } from "./textCase";

/** Supports a study of `target` can use, including those it applies but does not offer. */
export function supportsFor(study: Pick<Study, "constraints">, target: SupportedStudyType): Study["constraints"] {
  const { constraintTypes, carriedConstraintTypes = [] } = STUDY_TYPES[target];
  const accepted = new Set<string>([...constraintTypes, ...carriedConstraintTypes]);
  return study.constraints.filter((constraint) => accepted.has(constraint.type));
}

export function loadsFor(study: Pick<Study, "loads">, target: SupportedStudyType): Study["loads"] {
  const accepted = new Set<string>(STUDY_TYPES[target].loadTypes);
  return study.loads.filter((load) => accepted.has(load.type));
}

type Boundaries = Pick<Study, "constraints" | "loads"> & Partial<Pick<Study, "loadCases" | "loadCombinations">>;

/** The supports, loads and load cases that a study of `target` gets from another one, and what to say of the rest. */
export function boundariesFor(source: Study, target: SupportedStudyType): { boundaries: Boundaries; notes: string[] } {
  const { usesLoadCases, usesLoadCombinations } = STUDY_TYPES[target];
  const usable = loadsFor(source, target);
  const keepsCombinations = usesLoadCombinations && usable.length === source.loads.length;
  const { cases, combinations, changed } = keepsCombinations ? { cases: source.loadCases ?? [], combinations: source.loadCombinations ?? [], changed: [] } : eachLoadOnce(source);
  const combined = new Set((source.loadCombinations ?? []).filter(({ enabled }) => enabled).flatMap(({ factors }) => factors.filter(({ factor }) => factor !== 0).map(({ caseId }) => caseId)));
  const isSolved = ({ id, enabled }: LoadCase) => enabled || combined.has(id);
  const unused = usesLoadCases ? [] : loadsInNoColumn(source);
  // Without load cases every load acts, so those of a case that is switched off would join in.
  const switchedOff = usesLoadCases ? [] : cases.filter((loadCase) => !holdsOneLoad(loadCase) && !isSolved(loadCase) && usable.some(({ id }) => loadCase.loadIds.includes(id)));
  const loads = usable.filter((load) => !unused.includes(load) && !switchedOff.some(({ loadIds }) => loadIds.includes(load.id)));
  const lost: LoadCombination[] = !keepsCombinations && loads.length ? combinations : [];
  const used = cases.flatMap((loadCase): LoadCase[] => {
    const loadIds = loadCase.loadIds.filter((loadId) => loads.some(({ id }) => id === loadId));
    if (loadCase.loadIds.length && !loadIds.length) return [];
    if (holdsOneLoad(loadCase)) return [loadCase];
    // What only a combination solved is solved by itself without it.
    return [{ ...loadCase, loadIds, enabled: keepsCombinations ? loadCase.enabled : isSolved(loadCase) }];
  });
  const names = loadDisplayLabels(source.loads);
  const together = used.filter(({ loadIds }) => loadIds.length).length;
  const loadCases = used.length ? used : [{ id: "case-default", name: "Default", enabled: true, loadIds: loads.map(({ id }) => id) }];
  const dropped = notCopied(source, target);
  return {
    boundaries: { constraints: supportsFor(source, target), loads, ...(usesLoadCases ? { loadCases, loadCombinations: keepsCombinations ? combinations : [] } : {}) },
    notes: [
      ...(dropped ? [`${capitalize(dropped)} were not copied because they do not apply to this analysis.`] : []),
      ...switchedOff.map(({ name }) => `The loads of ${name} were not copied because that load case is switched off.`),
      ...(unused.length ? [`${joinWords(unused.map(({ id }) => names.get(id)!))} ${unused.length > 1 ? "were" : "was"} not copied because no load case has ${unused.length > 1 ? "them" : "it"}.`] : []),
      ...(!usesLoadCases && together > 1 ? [`The ${together} load cases act together here.`] : []),
      ...(lost.length ? [`${joinWords(lost.map(({ name }) => name))} ${lost.length > 1 ? "were" : "was"} not copied because this analysis takes each load once and in full.`] : []),
      ...(changed.length ? [`${joinWords(changed)} ${changed.length > 1 ? "are" : "is"} not the same here, because this analysis takes each load once and in full.`] : [])
    ]
  };
}

/**
 * The load cases for an analysis without combinations. A load that only
 * combinations have goes to the first of them, rather to one that is switched
 * on. Those become load cases, and `changed` names the ones that were more.
 */
function eachLoadOnce(study: Study): { cases: LoadCase[]; combinations: LoadCombination[]; changed: string[] } {
  const { loadCases = [], loadCombinations = [] } = study;
  const held = new Set(loadCases.filter(holdsOneLoad).flatMap(({ loadIds }) => loadIds));
  const all = loadColumns(study);
  const columns = all.slice(all.length - loadCombinations.length);
  const homes = new Map<string, string>();
  for (const { id, factors } of [...columns].sort((left, right) => Number(right.enabled) - Number(left.enabled))) {
    for (const loadId of factors.keys()) if (held.has(loadId) && !homes.has(loadId)) homes.set(loadId, id);
  }
  const taken = columns.map(({ factors, ...column }) => ({ column, factors, loadIds: [...factors.keys()].filter((loadId) => homes.get(loadId) === column.id) })).filter(({ loadIds }) => loadIds.length);
  return {
    cases: [...loadCases.filter((loadCase) => !holdsOneLoad(loadCase) || !homes.has(loadCase.loadIds[0]!)), ...taken.map(({ column, loadIds }) => ({ ...column, loadIds }))],
    combinations: loadCombinations.filter((_combination, index) => !taken.some(({ column }) => column.id === columns[index]!.id)),
    changed: taken.filter(({ factors, loadIds }) => loadIds.length < factors.size || [...factors.values()].some((factor) => factor !== 1)).map(({ column }) => column.name)
  };
}

/** The words for the part of a study's setup that `target` has no use for, or null when it can use all of it. */
export function notCopied(study: Study, target: SupportedStudyType): string | null {
  const { terms } = STUDY_TYPES[study.type];
  const all = (kept: number, total: number, word: string) => (kept === total ? null : kept ? `some of the ${word}` : word);
  const parts = [
    all(supportsFor(study, target).length, study.constraints.length, terms.supports),
    all(loadsFor(study, target).length, study.loads.length, terms.loads)
  ].filter((part) => part !== null);
  return parts.length ? parts.join(" and ") : null;
}
