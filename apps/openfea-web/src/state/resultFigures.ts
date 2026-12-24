import { isBucklingResultSummary, isModalResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { DisplayModel, ResultField, ResultSummary, RunVariantRef, StructuralResultSummary, Study, ThermalResultSummary } from "@openfea/schema";
import { formatModalMass, massFreeToMove } from "../modalMassParticipation";
import { formatPercent } from "../meshConvergenceAnalysis";
import { AWAY_FROM_OPEN_PLACES, formatPlasticStrain, largestStrainLabel, loadMultiplier, reactionIsAppliedLoad, restBehindPeak, scaledLoads, supportForcesCancel, yieldsAnywhere } from "../resultAssessment";
import { headlineReaction, structuralHeadlineLabels } from "../resultHeadlineLabels";
import { YIELD_SAFETY_FACTOR_BASIS, safetyFactorLimitPhrase, type ResolvedSafetyFactorBasis } from "../safetyFactorBasis";
import { capitalize } from "../textCase";
import { formatResultMetric, formatResultNumber, hasResultUnit, type UnitSystem } from "../unitDisplay";
import { wholePartText, isAnalysisAnswer, staticAnswerOf, type StudyAnswer } from "./answerRule";
import { goalLinesOf } from "./answerWords";
import type { GoalKey } from "./goals";

export interface ResultFigure {
  label: string;
  value: string;
  /** The goal that is held against it, whose row can say it. */
  goal?: GoalKey;
  /** The first table or curve of the analysis has it. */
  isInTable?: boolean;
  /** The table of the load cases has it. */
  isInCases?: boolean;
  /** The highest in one element, where the colors can show averages. */
  isUnaveraged?: boolean;
}

export interface FigurePart {
  title: "Figures" | "Yielding" | "Heat balance";
  rows: ResultFigure[];
  note?: string;
}

interface FigureInput {
  /** In the units on screen, its safety factor on the basis of the study. */
  summary: ResultSummary;
  study: Study;
  answer: StudyAnswer | null;
  unitSystem: UnitSystem;
  safetyFactorBasis?: ResolvedSafetyFactorBasis;
  variantKind?: RunVariantRef["kind"];
}

/** Every figure of a result. The panel, the report and the offline viewer take theirs from here. */
export function resultFigures(input: FigureInput): FigurePart[] {
  const { summary, unitSystem } = input;
  if (isModalResultSummary(summary)) {
    const { modes, massParticipation: mass } = summary;
    return [{
      title: "Figures",
      rows: [
        ...(modes[0] ? [{ label: "Lowest natural frequency", value: formatResultMetric(modes[0].frequencyHz, "Hz"), isInTable: true }] : []),
        ...(modes.length > 1 ? [{ label: "Highest frequency found", value: formatResultMetric(modes.at(-1)!.frequencyHz, "Hz"), isInTable: true }] : []),
        ...(mass ? [
          { label: "Mass of the part", value: formatModalMass(mass.totalMass, mass.massUnits, unitSystem) },
          { label: "Free to move", value: massFreeToMove(mass, unitSystem), isInTable: true }
        ] : [])
      ]
    }];
  }
  if (isBucklingResultSummary(summary)) {
    const { modes: [first], reference: { yieldLoadFactor: yieldsAt, ...applied } } = summary;
    // Past yielding, stress no longer grows with the load.
    const isElastic = first && (yieldsAt === undefined || first.loadFactor <= yieldsAt);
    return [{
      title: "Figures",
      rows: [
        ...(first ? [{ label: "Buckles at", value: `${formatResultNumber(first.loadFactor)}×`, isInTable: true }] : []),
        ...(yieldsAt === undefined ? [] : [{ label: "Material yields at", value: `${formatResultNumber(yieldsAt)}×`, isInTable: true }]),
        { label: "Highest stress under the applied load", value: formatResultMetric(applied.maxStress, applied.maxStressUnits) },
        { label: "Largest movement under the applied load", value: formatResultMetric(applied.maxDisplacement, applied.maxDisplacementUnits) },
        ...(isElastic ? [{ label: "Highest stress when it buckles", value: formatResultMetric(applied.maxStress * first.loadFactor, applied.maxStressUnits) }] : [])
      ]
    }];
  }
  return isThermalResultSummary(summary) ? thermalFigures(summary, unitSystem) : structuralFigures(input, summary);
}

/** A flow smaller than this beside the largest one is what the solver rounds. */
const ROUNDING_SHARE = 1e-9;

function thermalFigures(summary: ThermalResultSummary, unitSystem: UnitSystem): FigurePart[] {
  const { appliedHeat, generatedHeat, reactionHeat, convectedHeat, heatRateUnits } = summary;
  const flows = { appliedHeat, generatedHeat, reactionHeat, gained: convectedHeat?.gained ?? 0, lost: convectedHeat?.lost ?? 0 };
  const largest = Math.max(...Object.values(flows).map(Math.abs));
  const known = (flow: keyof typeof flows) => (Math.abs(flows[flow]) < ROUNDING_SHARE * largest ? 0 : flows[flow]);
  const heat = (label: string, value: number) => ({ label, value: formatResultMetric(value, heatRateUnits) });
  return [
    {
      title: "Figures",
      rows: [
        { label: "Warmest place", value: formatResultMetric(summary.maxTemperature, summary.temperatureUnits), goal: "maxTemperatureC" },
        { label: "Coldest place", value: formatResultMetric(summary.minTemperature, summary.temperatureUnits), goal: "minTemperatureC" },
        { label: "Largest heat flux", value: formatResultMetric(summary.maxHeatFlux, summary.heatFluxUnits) }
      ]
    },
    {
      title: "Heat balance",
      rows: [
        heat("Applied surface heat", known("appliedHeat")),
        heat("Generated heat", known("generatedHeat")),
        // The solver counts heat that goes in, so a part that sheds heat has a negative value.
        heat(`Heat ${reactionHeat <= 0 ? "out" : "in"} at fixed temperatures`, Math.abs(known("reactionHeat"))),
        ...(convectedHeat && (known("lost") || !known("gained")) ? [heat("Heat out to the air", known("lost"))] : []),
        ...(known("gained") ? [heat("Heat in from the air", known("gained"))] : []),
        // A check has it where the run kept its record.
        ...(summary.solveRecord ? [] : [{ label: "Heat balance error", value: formatPercent(summary.energyBalanceRelativeError) }])
      ],
      ...(unitSystem === "US" ? { note: "Heat rates are shown in W." } : {})
    }
  ];
}

function structuralFigures({ study, answer, safetyFactorBasis = YIELD_SAFETY_FACTOR_BASIS, variantKind }: FigureInput, summary: StructuralResultSummary): FigurePart[] {
  const { transient, frequencyResponse, nonlinear } = summary;
  // The answer leaves some places out, the highest and lowest values do not.
  const wholePart = wholePartText(answer, summary);
  const labels = structuralHeadlineLabels(summary, safetyFactorBasis.shortLabel, variantKind);
  const supportsCancel = supportForcesCancel(study, summary, answer?.kind === "outdated");
  const parts: FigurePart[] = [{
    title: "Figures",
    rows: [
      { label: `${labels.stress}${wholePart}`, value: formatResultMetric(summary.maxStress, summary.maxStressUnits), isInCases: !wholePart, isUnaveraged: true },
      { label: labels.displacement, value: formatResultMetric(summary.maxDisplacement, summary.maxDisplacementUnits), goal: "maxDisplacementMm", isInCases: true },
      ...(transient ? [{ label: "Time of the largest movement", value: formatResultMetric(transient.peakDisplacementTimeSeconds, "s"), goal: "maxDisplacementMm" as const }] : []),
      ...(frequencyResponse ? [{ label: "Frequency of the largest movement", value: formatResultMetric(frequencyResponse.peakFrequencyHz, "Hz"), isInTable: true }] : []),
      ...(yieldsAnywhere(summary) ? [] : [{ label: `${labels.safetyFactor}${wholePart}`, value: formatResultNumber(summary.safetyFactor > 0 ? summary.safetyFactor : undefined), goal: "safetyFactor" as const, isInCases: !wholePart }]),
      ...(supportsCancel ? [] : [{ label: labels.reactionForce, value: formatResultMetric(headlineReaction(summary), summary.reactionForceUnits) }])
    ],
    ...(supportsCancel ? { note: "No force from outside acts on the part, so the forces at its supports cancel out and no sum of them is shown." } : {})
  }];
  if (nonlinear?.plasticity) {
    const { maxPlasticStrain, yieldedElements, elementCount } = nonlinear.plasticity;
    parts.push({
      title: "Yielding",
      rows: [
        { label: largestStrainLabel(summary), value: formatPlasticStrain(maxPlasticStrain), goal: "maxPlasticStrain" },
        { label: "Yielded elements", value: `${yieldedElements.toLocaleString()} of ${elementCount.toLocaleString()}` }
      ]
    });
  }
  return parts;
}

/** What is left where the table, the strip and the rows of the goals stand beside the figures. */
export function figuresBesides(parts: readonly FigurePart[], answer: StudyAnswer | null): FigurePart[] {
  const goals = answer ? goalLinesOf(answer) : [];
  const isSaid = ({ goal, value }: ResultFigure): boolean => {
    // With nothing asked the strip has the figures. A sentence about a goal also has the asked value.
    if (answer?.kind === "figures" && says(answer.sentence, value)) return true;
    const row = goal && goals.find(({ key }) => key === goal);
    // That of a plain static goal leaves out what has no settled value, and the open point has the other.
    return row !== undefined && (says(row.found, value) || says(row.where, value) || (goal === "safetyFactor" && !isAnalysisAnswer(answer!)));
  };
  return parts.map((part) => ({ ...part, rows: part.rows.filter((row) => !row.isInTable && !isSaid(row)) })).filter(({ rows }) => rows.length > 0);
}

/** Whether the text has the value as a whole: "1 mm" is neither in "11 mm" nor in "1 mm²". */
function says(text: string, value: string): boolean {
  const pattern = value.replace(/[^\w\s]/g, "\\$&");
  return new RegExp(`(^|[^\\d.,])${pattern}(?![\\w²³/]|[.,]\\d)`).test(text);
}

interface CapacityInput extends FigureInput {
  summary: StructuralResultSummary;
  displayModel: DisplayModel;
  fields: ResultField[];
  /** Load cases of the run. The goal is held against the worst, whose load is not always the shown one. */
  caseCount: number;
}

/** How much larger the loads may be, where stress is in proportion to them. */
export function loadCapacity({ summary, study, answer, displayModel, fields, caseCount, safetyFactorBasis = YIELD_SAFETY_FACTOR_BASIS }: CapacityInput): (ResultFigure & { note: string }) | null {
  if (hasMissingUnits(summary, fields)) return null;
  const multiplier = loadMultiplier({ summary, basisFactor: safetyFactorBasis.factor, displayModel, fields, study, answer: staticAnswerOf(answer) });
  if (multiplier === null) return null;
  const isStatic = study.type === "static_stress";
  const load = reactionIsAppliedLoad(summary) && caseCount < 2 ? `, ${formatResultMetric(multiplier * summary.reactionForce, summary.reactionForceUnits)}` : "";
  const reaches = isStatic ? "meets the goal" : `reaches ${safetyFactorLimitPhrase(safetyFactorBasis.strength)}${restBehindPeak(summary) ? ` ${AWAY_FROM_OPEN_PLACES}` : ""}`;
  return {
    label: `Load multiplier to the ${isStatic ? "goal" : "limit"}`,
    value: `${formatResultNumber(multiplier)}×${load}`,
    note: `${capitalize(scaledLoads(study))} times this just ${reaches}. It is scaled from this result, so confirm it with a run.`
  };
}

export const hasMissingUnits = (summary: StructuralResultSummary, fields: readonly ResultField[]): boolean =>
  [summary.maxStressUnits, summary.maxDisplacementUnits, summary.reactionForceUnits, ...fields.map(({ units }) => units)].some((units) => !hasResultUnit(units));
