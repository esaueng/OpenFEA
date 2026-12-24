// The rows of the tables that an analysis has of its own, for the sheet under the part and for the report.
import type { BucklingResultSummary, Load, NonlinearSummary, StructuralResultSummary, Study, StudyGoal } from "@openfea/schema";
import { drivenByImposedMotion } from "@openfea/study-core";
import { displayUnit, toDisplayUnit } from "@openfea/units";
import { formatPercent } from "../meshConvergenceAnalysis";
import { formatLoadReached, formatPlasticStrain, scaledLoads } from "../resultAssessment";
import { forceForUnits, formatResultNumber, lengthForUnits, stressForUnits, type UnitSystem } from "../unitDisplay";
import { valueCurve } from "../valueCurve";
import { LARGEST_FOLLOWED_STRAIN, judgedStrain, passesBetween } from "./analysisDefinitions";
import { entryName, quantityAtArrow, storedQuantity } from "./entryCommands";
import { valueText } from "./goals";
import { isOnePlainCase, temperatureTimes } from "./loadTable";

/* ---- Buckling ---- */

export interface BucklingRow {
  /** The index of the shape; null for the row in which the material yields. */
  modeIndex: number | null;
  name: string;
  factor: number;
  /** The one that is held against the goal. */
  isJudged: boolean;
  /** What the only load is then. */
  load?: string;
  meaning: string;
}

/** The shapes in the order in which more load would bring them, with where the material yields. `study` is null once it no longer is what was solved. */
export function bucklingRows(study: Study | null, { modes, reference: { yieldLoadFactor: yieldsAt } }: BucklingResultSummary, unitSystem: UnitSystem): { rows: BucklingRow[]; loadHead?: string } {
  const load = study && onlyLoad(study);
  const yieldsFirst = yieldsAt !== undefined && modes.every(({ loadFactor }) => yieldsAt < loadFactor);
  const row = (modeIndex: number | null, name: string, factor: number, isJudged: boolean, meaning: string): BucklingRow => ({ modeIndex, name, factor, isJudged, meaning, ...(load ? { load: timesLoad(load, factor, unitSystem) } : {}) });
  const shapes = modes.map(({ modeIndex, loadFactor }, index) => row(modeIndex, `Shape ${index + 1}`, loadFactor, index === 0 && !yieldsFirst,
    yieldsAt !== undefined && loadFactor > yieldsAt ? "After the material yields" : index ? "Only if shape 1 is held back" : loadFactor < 1 ? "Buckles under this load" : "Comes first, so it counts"));
  const material = yieldsAt === undefined ? [] : [row(null, "Material yields", yieldsAt, yieldsFirst, "Factors past this do not hold")];
  return {
    rows: [...shapes, ...material].sort((left, right) => left.factor - right.factor),
    ...(load ? { loadHead: `${entryName(study, { kind: "load", id: load.id })} is then` } : {})
  };
}

/** What a factor on the loads multiplies. */
export function twiceMeans(study: Study): string {
  const also = [study.loads.some(({ type }) => type === "gravity") && "the weight", study.loads.some(({ type }) => type === "bolt_preload") && "the bolt pull"].filter(Boolean).join(" and ");
  return `2× means ${scaledLoads(study)} twice as large at the same time${also ? `, ${also} too` : ""}.`;
}

/** The one load that a factor can be said of as a number. */
function onlyLoad(study: Study): Load | undefined {
  const [load, ...others] = study.loads;
  return load && !others.length && isOnePlainCase(study) && !drivenByImposedMotion(study) && storedQuantity(load, quantityAtArrow(load)?.key ?? "") !== undefined ? load : undefined;
}

function timesLoad(load: Load, factor: number, unitSystem: UnitSystem): string {
  const quantity = quantityAtArrow(load)!;
  return temperatureTimes(load, factor, unitSystem)?.split(",")[0] ?? valueText(Number((storedQuantity(load, quantity.key)! * factor).toPrecision(4)), quantity.kind, unitSystem);
}

/* ---- Contacts ---- */

type Contact = NonNullable<NonlinearSummary["contacts"]>[number];

/** In mm. What is left between faces that touch is rounding of the solver. */
const SMALLEST_GAP = 1e-5;

export const PRESSURE_NOTE = "The highest pressure is not judged: at the rim of a contact it grows with every finer mesh.";

export function contactName(study: Study, { source, target }: Contact): string {
  const nameOf = (id: string) => study.namedSelections.find((selection) => selection.id === id)?.name ?? id;
  return `${nameOf(source)} on ${nameOf(target)}`;
}

export interface TableColumn<Row> {
  name: string;
  /** Stands under the name in the sheet and behind it in the report. */
  units: string;
  cell: (row: Row) => string;
}

/** What each contact carries and how it touches. Forces are stored in N, pressures in MPa and gaps in mm. */
export function contactColumns(contacts: readonly Contact[], unitSystem: UnitSystem): Array<TableColumn<Contact>> {
  const size = (force: readonly number[]) => formatResultNumber(forceForUnits(Math.hypot(...force), "N", unitSystem).value);
  const [force, stress, length] = [forceForUnits(1, "N", unitSystem).units, stressForUnits(1, "MPa", unitSystem).units, lengthForUnits(1, "mm", unitSystem).units];
  // Results of an earlier version have the two parts of the force only as one.
  const isSplit = contacts.some(({ normalForce }) => normalForce);
  return [
    { name: isSplit ? "Pushes" : "Force", units: force, cell: ({ normalForce, force: whole }) => size(normalForce ?? whole) },
    ...(contacts.some(({ frictionForce }) => frictionForce) ? [{ name: "Sideways", units: force, cell: ({ frictionForce }: Contact) => (frictionForce ? size(frictionForce) : "–") }] : []),
    { name: "Touching", units: "", cell: ({ areaInContact, totalArea }) => (totalArea > 0 ? formatPercent(areaInContact / totalArea) : "–") },
    { name: "Highest pressure", units: `${stress}, not judged`, cell: ({ maximumPressure }) => formatResultNumber(stressForUnits(maximumPressure, "MPa", unitSystem).value) },
    { name: "Largest gap", units: length, cell: ({ maximumGap }) => (maximumGap < SMALLEST_GAP ? "none" : formatResultNumber(lengthForUnits(maximumGap, "mm", unitSystem).value)) },
    ...(contacts.some(({ slidingFraction }) => slidingFraction !== undefined) ? [{ name: "Sliding", units: "", cell: ({ slidingFraction }: Contact) => (slidingFraction === undefined ? "–" : formatPercent(slidingFraction)) }] : [])
  ];
}

/* ---- Load steps ---- */

const LIMIT_TEXT = formatPlasticStrain(LARGEST_FOLLOWED_STRAIN);

type LoadStep = NonNullable<NonlinearSummary["loadStepHistory"]>[number];

/** How far a part that can yield moves and stretches while the load comes on. Null for a result that did not keep it. */
export function loadStepsOf({ nonlinear, solveRecord, ...summary }: StructuralResultSummary, goal: StudyGoal, unitSystem: UnitSystem, prefersStrain: boolean) {
  if (!nonlinear?.loadStepHistory?.length || !nonlinear.plasticity) return null;
  const { loadStepHistory, loadFraction, plasticity: { maxPlasticStrain } } = nonlinear;
  const isWhole = loadFraction >= 1;
  const isStretched = maxPlasticStrain > LARGEST_FOLLOWED_STRAIN;
  // Of a part that gives way, steps past what the calculation can follow are no state it can be in.
  const steps = loadStepHistory.filter((step) => isWhole || step.maxPlasticStrain! <= LARGEST_FOLLOWED_STRAIN);
  const strain = judgedStrain({ summary: { ...summary, nonlinear, solveRecord }, goal });
  const isAgainstStrain = prefersStrain && strain.steps !== undefined && maxPlasticStrain > 0;
  const [kind, name, limit] = isAgainstStrain
    ? ["strain", `the permanent strain${strain.isRest ? " in the rest" : ""}`, goal.maxPlasticStrain] as const
    : ["length", "the largest movement", goal.maxDisplacementMm] as const;
  const values = isAgainstStrain ? strain.steps!.slice(0, steps.length) : steps.map(({ maxDisplacement }) => maxDisplacement);
  const shown = (value: number) => toDisplayUnit(value, kind, unitSystem);
  const units = displayUnit(kind, unitSystem).symbol;
  const xs = [0, ...values.map(shown)];
  const strainNumber = (value: number) => formatResultNumber(100 * value);
  // Where the largest strain sits at a corner or a support edge, that of the rest says more.
  const restSteps = strain.at && solveRecord?.plasticStrain?.restSteps;
  const columns: Array<TableColumn<LoadStep>> = [
    { name: "Movement", units: displayUnit("length", unitSystem).symbol, cell: ({ maxDisplacement }) => formatResultNumber(toDisplayUnit(maxDisplacement, "length", unitSystem)) },
    { name: "Permanent strain", units: "%", cell: ({ maxPlasticStrain: largest }) => strainNumber(largest!) },
    ...(restSteps ? [{ name: "In the rest", units: "%", cell: (step: LoadStep) => strainNumber(restSteps[loadStepHistory.indexOf(step)]!) }] : [])
  ];
  return {
    steps, columns, isWhole, isAgainstStrain, xs, name,
    hasRest: Boolean(restSteps),
    hasStrain: maxPlasticStrain > 0,
    curve: valueCurve(xs, [0, ...steps.map((step) => 100 * step.loadFraction)], { askedAlong: limit === undefined ? undefined : shown(limit), upTo: 100 }),
    xLabel: `${isAgainstStrain ? "Permanent strain" : "Largest movement"}, ${units}`,
    asked: limit === undefined ? undefined : `at most ${valueText(limit, kind, unitSystem)}`,
    reading: (index: number) => `${index ? formatPlasticStrain(steps[index - 1]!.loadFraction) : "None"} of the load: ${index ? valueText(values[index - 1]!, kind, unitSystem) : `0 ${units}`}`,
    reached: isWhole ? "" : isStretched ? `Gives way at ${formatLoadReached(loadFraction)} of the load at the latest.` : `Solved up to ${formatLoadReached(loadFraction)} of the load only.`,
    passes: limit === undefined ? "" : passesBetween(steps, values, limit, valueText(limit, kind, unitSystem)),
    leftOut: steps.length < loadStepHistory.length ? `Steps with more than ${LIMIT_TEXT} permanent strain are left out, because they are not real.` : "",
    tooFar: isWhole && isStretched ? `${passesBetween(steps, steps.map((step) => step.maxPlasticStrain!), LARGEST_FOLLOWED_STRAIN, LIMIT_TEXT)} Past that the part stretches more than this calculation can follow, so the numbers do not hold.` : ""
  };
}
