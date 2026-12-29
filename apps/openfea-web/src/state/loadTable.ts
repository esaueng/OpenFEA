import { MAX_LOAD_CASES, MAX_RESULT_VARIANTS, type Load, type Study } from "@openfea/schema";
import { loadColumns, loadsInNoColumn, storedColumns, STUDY_TYPES, type LoadColumn } from "@openfea/study-core";
import { loadDisplayLabels } from "../supportLabels";
import { joinWords } from "../textCase";
import { formatDisplayNumber, temperatureForUnits, type UnitSystem } from "../unitDisplay";
import { patchedStudy, type Edit, type StudyEdit } from "./studyEdit";

/* The loads of a study by its load cases, each cell a factor. How that is stored is in loadColumns of study-core. */

export interface LoadTableRules {
  /** Without load cases all loads act together, and there is no table. */
  hasColumns: boolean;
  /** Whether a load can have a factor and be in several load cases. Else it is in one, in full. */
  takesFactors: boolean;
}

export function loadTableRules({ type }: Pick<Study, "type">): LoadTableRules {
  const { usesLoadCases, usesLoadCombinations } = STUDY_TYPES[type];
  return { hasColumns: usesLoadCases, takesFactors: usesLoadCombinations };
}

/** The envelope of all load cases is one more result, and a project keeps so many of a run. */
const MAX_COLUMNS = MAX_RESULT_VARIANTS - 1;

/** Far beyond it the stresses squared are no numbers any more, and the solver blames the supports. */
const MAX_FACTOR = 1e9;

/** Zero takes the load out of the load case. Where a load is in one load case only, this moves it. */
export function setLoadFactor(study: Study, columnId: string, loadId: string, factor: number): Edit {
  const { takesFactors } = loadTableRules(study);
  const columns = loadColumns(study);
  const column = columns.find(({ id }) => id === columnId);
  const label = loadDisplayLabels(study.loads).get(loadId);
  if (!column || label === undefined || factor === (column.factors.get(loadId) ?? 0)) return null;
  if (!Number.isFinite(factor)) return { rejected: "A factor needs a number." };
  if (Math.abs(factor) > MAX_FACTOR) return { rejected: `A factor can be ${MAX_FACTOR.toLocaleString("en-US")} at most.` };
  if (!takesFactors && factor && factor !== 1) return { rejected: `${label} can only act in full here, because ${STUDY_TYPES[study.type].studyPhrase} takes no factors.` };
  const next = columns.map((item) => (item === column ? withFactor(item, loadId, factor) : takesFactors || !factor ? item : withFactor(item, loadId, 0)));
  return changed(study, next, factor ? `${factor === 1 ? "" : `${formatDisplayNumber(factor)} × `}${label} is in ${column.name}.` : `${label} taken out of ${column.name}.`);
}

/** An empty one. */
export function addLoadColumn(study: Study): Edit {
  const columns = loadColumns(study);
  return withColumnAdded(study, columns, freeName(columns, (number) => `Case ${number}`, columns.length + 1), new Map());
}

export function duplicateLoadColumn(study: Study, columnId: string): Edit {
  const columns = loadColumns(study);
  const column = columns.find(({ id }) => id === columnId);
  if (!column) return null;
  if (!loadTableRules(study).takesFactors) return { rejected: `In ${STUDY_TYPES[study.type].studyPhrase} a load is in one load case only, so a load case cannot be copied.` };
  return withColumnAdded(study, columns, freeName(columns, (number) => `${column.name.slice(0, 120)} copy${number > 1 ? ` ${number}` : ""}`, 1), column.factors);
}

/** Its loads stay in the study. */
export function removeLoadColumn(study: Study, columnId: string): Edit {
  const columns = loadColumns(study);
  const column = columns.find(({ id }) => id === columnId);
  if (!column) return null;
  if (columns.length === 1) return { rejected: "A study needs at least one load case." };
  const edit = changed(study, columns.filter((item) => item !== column), `${column.name} deleted.`);
  if ("rejected" in edit) return edit;
  const before = loadsInNoColumn(study);
  const left = loadsInNoColumn(edit.study).filter((load) => !before.includes(load));
  return left.length ? { ...edit, message: `${edit.message} ${inNoLoadCase(study, left)} now.`, tells: true } : edit;
}

export function renameLoadColumn(study: Study, columnId: string, name: string): Edit {
  const next = name.trim().slice(0, 128);
  if (!next) return { rejected: "A load case needs a name." };
  return patchedColumn(study, columnId, { name: next }, (before) => `${before} renamed to ${next}.`);
}

export function switchLoadColumn(study: Study, columnId: string, enabled: boolean): Edit {
  return patchedColumn(study, columnId, { enabled }, (name) => `${name} switched ${enabled ? "on" : "off"}.`);
}

/** Such as "L3 is in no load case". */
export function inNoLoadCase(study: Study, loads: readonly Load[]): string {
  const labels = loadDisplayLabels(study.loads);
  return `${joinWords(loads.map(({ id }) => labels.get(id)!))} ${loads.length > 1 ? "are" : "is"} in no load case`;
}

/** Whether there is nothing to say of load cases yet: all loads act together, each in full. */
export function isOnePlainCase(study: Study): boolean {
  const [first, second] = loadColumns(study);
  return !second && Boolean(first?.enabled) && study.loads.every(({ id }) => first!.factors.get(id) === 1);
}

export function withNewLoad(study: Study, load: Load, shownCaseId?: string): Study | { rejected: string } {
  const next = patchedStudy(study, { loads: [...study.loads, load] });
  if (!loadTableRules(study).hasColumns) return next;
  const target = columnForNewLoad(study, shownCaseId);
  const edit = changed(next, loadColumns(study).map((column) => (column.id === target.id ? withFactor(column, load.id, 1) : column)), "");
  return "rejected" in edit ? edit : edit.study;
}

/** The one that is shown. Without one, the first that waits for a load, or else the first that is on. */
export function columnForNewLoad(study: Study, shownCaseId?: string): LoadColumn {
  const columns = loadColumns(study);
  return columns.find(({ id }) => id === shownCaseId) ?? columns.find(({ enabled, factors }) => enabled && !factors.size) ?? columns.find(({ enabled }) => enabled) ?? columns[0]!;
}

export function withoutLoad(study: Study, loadId: string): Study {
  const loads = study.loads.filter(({ id }) => id !== loadId);
  return patchedStudy(study, { loads, ...(loadTableRules(study).hasColumns ? storedColumns(loads, loadColumns(study)) : {}) });
}

function freeName(columns: readonly LoadColumn[], nameOf: (number: number) => string, first: number): string {
  for (let number = first; ; number += 1) {
    if (!columns.some(({ name }) => name === nameOf(number))) return nameOf(number);
  }
}

const withFactor = (column: LoadColumn, loadId: string, factor: number): LoadColumn => ({ ...column, factors: new Map([...column.factors, [loadId, factor]]) });

function withColumnAdded(study: Study, columns: LoadColumn[], name: string, factors: LoadColumn["factors"]): Edit {
  if (columns.length >= MAX_COLUMNS) return { rejected: `A study can have ${MAX_COLUMNS} load cases.` };
  return changed(study, [...columns, { id: `case-${crypto.randomUUID()}`, name, enabled: true, factors }], `${name} added.`);
}

function patchedColumn(study: Study, columnId: string, patch: Partial<Pick<LoadColumn, "name" | "enabled">>, message: (name: string) => string): Edit {
  const columns = loadColumns(study);
  const column = columns.find(({ id }) => id === columnId);
  if (!column || Object.entries(patch).every(([key, value]) => column[key as keyof LoadColumn] === value)) return null;
  return changed(study, columns.map((item) => (item === column ? { ...item, ...patch } : item)), message(column.name));
}

function changed(study: Study, columns: readonly LoadColumn[], message: string): StudyEdit | { rejected: string } {
  const stored = storedColumns(study.loads, columns);
  if (stored.loadCases.length > MAX_LOAD_CASES) return { rejected: `Factors, and a load in several load cases, are possible with ${MAX_LOAD_CASES} loads at most.` };
  return { study: patchedStudy(study, stored), message };
}

/** What a factor makes of a temperature, which is not the factor times its number: 140 °C for × 2 of 80 °C over 20 °C. Null for other loads. */
export function temperatureTimes({ type, parameters }: Load, factor: number, unitSystem: UnitSystem): string | null {
  if (type !== "temperature" || factor === 0 || factor === 1) return null;
  const reference = Number(parameters.referenceTemperature);
  const text = (celsius: number) => {
    const { value, units } = temperatureForUnits(celsius, "°C", unitSystem);
    return `${formatDisplayNumber(value)} ${units}`;
  };
  const times = `${formatDisplayNumber(factor)} times the difference from ${text(reference)}`;
  return typeof parameters.sourceStudyId === "string" || typeof parameters.value !== "number" ? times : `${text(reference + factor * (parameters.value - reference))}, ${times}`;
}
