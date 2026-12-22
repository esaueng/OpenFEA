import type { Study, SupportedStudyType } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";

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
