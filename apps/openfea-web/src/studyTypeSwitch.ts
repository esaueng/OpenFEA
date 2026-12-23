import type { LoadCase, LoadCombination, Study, SupportedStudyType } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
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
  const { loadCases: cases = [], loadCombinations: combinations = [] } = source;
  const usable = loadsFor(source, target);
  const combined = new Set(combinations.filter(({ enabled }) => enabled).flatMap(({ factors }) => factors.map(({ caseId }) => caseId)));
  const isSolved = ({ id, enabled }: LoadCase) => enabled || combined.has(id);
  // Without load cases every load acts, so those of a case that is switched off would join in.
  const switchedOff = usesLoadCases ? [] : cases.filter((loadCase) => !isSolved(loadCase) && usable.some(({ id }) => loadCase.loadIds.includes(id)));
  const loads = usable.filter(({ id }) => !switchedOff.some(({ loadIds }) => loadIds.includes(id)));
  const keepsCombinations = usesLoadCombinations && loads.length === source.loads.length;
  const lost: LoadCombination[] = !keepsCombinations && loads.length ? combinations : [];
  const used = cases.flatMap((loadCase): LoadCase[] => {
    const loadIds = loadCase.loadIds.filter((loadId) => loads.some(({ id }) => id === loadId));
    if (loadCase.loadIds.length && !loadIds.length) return [];
    // What only a combination solved is solved by itself without it.
    return [{ ...loadCase, loadIds, enabled: keepsCombinations ? loadCase.enabled : isSolved(loadCase) }];
  });
  const together = used.filter(({ loadIds }) => loadIds.length).length;
  const loadCases = used.length ? used : [{ id: "case-default", name: "Default", enabled: true, loadIds: loads.map(({ id }) => id) }];
  const dropped = notCopied(source, target);
  return {
    boundaries: { constraints: supportsFor(source, target), loads, ...(usesLoadCases ? { loadCases, loadCombinations: keepsCombinations ? combinations : [] } : {}) },
    notes: [
      ...(dropped ? [`${capitalize(dropped)} were not copied because they do not apply to this analysis.`] : []),
      ...switchedOff.map(({ name }) => `The loads of ${name} were not copied because that load case is switched off.`),
      ...(!usesLoadCases && together > 1 ? [`The ${together} load cases act together here.`] : []),
      ...(lost.length ? [`${joinWords(lost.map(({ name }) => name))} ${lost.length > 1 ? "were" : "was"} not copied because this analysis has no combinations.`] : [])
    ]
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
