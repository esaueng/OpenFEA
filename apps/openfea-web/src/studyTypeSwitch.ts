import type { Study, SupportedStudyType } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";

export interface StudyTypeSwitchConsequence {
  supports: number;
  loads: number;
  message: string;
}

/**
 * Whether a switch to `target` clears the supports and loads. They carry over
 * only within one physics; a modal study merely ignores its loads.
 */
export function studyTypeSwitchClearsSetup(from: Study["type"], target: Study["type"]): boolean {
  return STUDY_TYPES[from].physics !== STUDY_TYPES[target].physics;
}

/**
 * The study patch and status message for a switch to `target`. The solver backend
 * and simulation level survive; every other solver setting starts at the target
 * type's default. A study still named after its type takes the new type's name.
 */
export function studyTypeSwitch(study: Study, target: SupportedStudyType): { patch: Partial<Study>; message: string } {
  const definition = STUDY_TYPES[target];
  const clears = studyTypeSwitchClearsSetup(study.type, target);
  const { backend, fidelity } = study.solverSettings as { backend?: unknown; fidelity?: unknown };
  const isDefaultName = Object.values(STUDY_TYPES).some(({ fullLabel }) => fullLabel === study.name);
  const loadCases = clears
    ? { loadCases: definition.usesLoadCases ? [{ id: "case-default", name: "Default", enabled: true, loadIds: [] }] : [], loadCombinations: [] }
    : {};
  const { supports, loads } = STUDY_TYPES[study.type].terms;
  const consequence = clears
    ? ` ${supports.charAt(0).toUpperCase()}${supports.slice(1)} and ${loads} were cleared.`
    : definition.usesLoads || !study.loads.length ? "" : ` Saved ${loads} are not used by this analysis.`;
  return {
    patch: {
      type: target,
      ...(isDefaultName ? { name: definition.fullLabel } : {}),
      ...(clears ? { constraints: [], loads: [] } : {}),
      ...loadCases,
      ...(study.type === "unsupported" ? { unsupportedType: undefined, unsupportedFields: undefined } : {}),
      solverSettings: { ...definition.defaultSettings(), ...(backend ? { backend } : {}), ...(fidelity ? { fidelity } : {}) }
    } as Partial<Study>,
    message: `Study switched to ${definition.fullLabel.toLowerCase()}.${consequence}`
  };
}

/**
 * What a switch to `target` discards. Returns null when nothing is lost, so
 * callers can switch without ceremony.
 */
export function studyTypeSwitchConsequence(
  study: Pick<Study, "type" | "constraints" | "loads">,
  target: Study["type"]
): StudyTypeSwitchConsequence | null {
  if (study.type === target || !studyTypeSwitchClearsSetup(study.type, target)) return null;
  const supports = study.constraints.length;
  const loads = study.loads.length;
  if (study.type === "unsupported") {
    return { supports, loads, message: `Switching to ${STUDY_TYPES[target].label} discards this study's setup, which this version cannot read.` };
  }
  if (supports + loads === 0) return null;
  const { terms } = STUDY_TYPES[study.type];
  const parts: string[] = [];
  if (supports) parts.push(`${supports} ${supports === 1 ? terms.support : terms.supports}`);
  if (loads) parts.push(`${loads} ${loads === 1 ? terms.load : terms.loads}`);
  return { supports, loads, message: `Switching to ${STUDY_TYPES[target].label} clears ${parts.join(" and ")}.` };
}
