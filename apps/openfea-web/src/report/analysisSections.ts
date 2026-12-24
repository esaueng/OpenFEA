// The curves and tables that an analysis has of its own, with the words and numbers of its table under the part.
import { isBucklingResultSummary, isModalResultSummary, isStructuralResultSummary } from "@openfea/schema";
import type { BucklingResultSummary, FrequencyResponseSummary, ModalResultSummary, NonlinearSummary, ResultField, ResultSummary, StructuralResultSummary, Study, StudyGoal } from "@openfea/schema";
import { MODAL_DIRECTIONS, PROJECTED_PARTICIPATION_NOTE, formatModalMass, massFreeToMove, massRows } from "../modalMassParticipation";
import type { SolverSurfaceMesh } from "../projectFile";
import { AWAY_FROM_OPEN_PLACES } from "../resultAssessment";
import { awayFromBand } from "../state/analysisDefinitions";
import { PRESSURE_NOTE, bucklingRows, contactColumns, contactName, loadStepsOf, twiceMeans, type TableColumn } from "../state/analysisTables";
import { forCase } from "../state/answer";
import { isAnalysisAnswer, type StudyAnswer } from "../state/answerRule";
import { GOAL_STATE_WORDS } from "../state/answerWords";
import { valueText } from "../state/goals";
import { axisLabel, curveOverTime, overTime, wordsOverTime } from "../state/overTime";
import { positionsOf } from "../state/positions";
import { formatDisplayNumber, formatResultMetric, formatResultNumber, lengthForUnits, type UnitSystem } from "../unitDisplay";
import { responseAtModes, responseCurve } from "../valueCurve";
import type { ResultMode } from "../workspaceViewTypes";
import type { ReportAnalysisTable, ReportChart } from "./reportTypes";

interface SectionInput {
  study: Study;
  /** In the units of the report, as `fields` are. */
  summary: ResultSummary;
  fields: ResultField[];
  surfaceMesh?: SolverSurfaceMesh;
  /** Null once it is not about the study as it is. */
  answer: StudyAnswer | null;
  unitSystem: UnitSystem;
  /** Where the run has several. */
  caseName?: string;
}

export interface AnalysisSections {
  charts: ReportChart[];
  analysisTables: ReportAnalysisTable[];
}

/** Of a run that stopped short of the load only its steps are real. */
export function analysisSections(input: SectionInput, isUnreal: boolean): AnalysisSections {
  const { summary } = input;
  if (isBucklingResultSummary(summary)) return { charts: [], analysisTables: [bucklingTable(input, summary)] };
  if (isModalResultSummary(summary)) return { charts: [], analysisTables: [frequencyTable(input, summary)] };
  if (!isStructuralResultSummary(summary)) return { charts: [], analysisTables: [] };
  const { frequencyResponse, nonlinear } = summary;
  if (frequencyResponse) return responseSections(input, frequencyResponse);
  if (summary.transient) return { charts: chartsOverTime(input, summary), analysisTables: [] };
  const steps = loadStepSections(input, summary);
  return { ...steps, analysisTables: [...(nonlinear?.contacts?.length && !isUnreal ? [contactTable(input, nonlinear.contacts)] : []), ...steps.analysisTables] };
}

const headOf = ({ name, units }: Pick<TableColumn<never>, "name" | "units">) => (units ? `${name} (${units})` : name);

const goalIn = ({ answer }: SectionInput): StudyGoal => answer?.goal ?? {};

function bucklingTable({ study, answer, unitSystem }: SectionInput, summary: BucklingResultSummary): ReportAnalysisTable {
  const goal = answer && isAnalysisAnswer(answer) ? answer.goals.find(({ key }) => key === "minLoadFactor") : undefined;
  const { rows, loadHead } = bucklingRows(study, summary, unitSystem);
  const headers = ["Shape", "Buckles at", ...(goal ? [`Asked ${goal.asked}`] : []), ...(loadHead ? [loadHead] : []), "What it means"];
  return {
    title: "Buckling shapes",
    table: {
      headers,
      rows: rows.map(({ name, factor, isJudged, load, meaning }) => [name, `${formatResultNumber(factor)}×`, ...(goal ? [isJudged ? GOAL_STATE_WORDS[goal.state] : "–"] : []), ...(load ? [load] : []), meaning]),
      emptyMessage: "No shape was found.",
      footnote: `${twiceMeans(study)} Only the shape is known, not how far the part moves in it.`
    },
    wide: { column: headers.length - 1, share: 0.36 },
    ...(goal ? { stateColumn: 2 } : {})
  };
}

function frequencyTable(input: SectionInput, { modes, massParticipation: mass }: ModalResultSummary): ReportAnalysisTable {
  const { clearBandHz: band } = goalIn(input);
  const masses = mass && massRows(mass);
  return {
    title: "Natural frequencies",
    table: {
      headers: ["Shape", "Frequency (Hz)", ...(band ? ["Distance to the range to keep free (Hz)"] : []), ...(mass ? ["How it moves", ...MODAL_DIRECTIONS.map((direction) => `Mass along ${direction}`)] : [])],
      rows: [
        ...modes.map(({ frequencyHz }, index) => [
          `Shape ${index + 1}`,
          formatDisplayNumber(frequencyHz),
          ...(band ? [awayFromBand(frequencyHz, band)] : []),
          ...(masses ? [masses.shapes[index]?.moves ?? "–", ...MODAL_DIRECTIONS.map((_, direction) => masses.shapes[index]?.along[direction] ?? "–")] : [])
        ]),
        ...(masses && modes.length ? [["Together", "", ...(band ? [""] : []), "", ...masses.together]] : [])
      ],
      emptyMessage: "No natural frequency was found.",
      ...(mass ? {
        footnote: [
          `Shares of the mass that is free to move, ${massFreeToMove(mass, input.unitSystem)} of the ${formatModalMass(mass.totalMass, mass.massUnits, input.unitSystem)} of the part.`,
          "Shaking along an axis stirs the shapes that move much of the mass along it.",
          mass.computedOnProjectedModel ? PROJECTED_PARTICIPATION_NOTE : ""
        ].filter(Boolean).join(" ")
      } : {})
    },
    ...(mass ? { wide: { column: band ? 3 : 2, share: 0.25 } } : {})
  };
}

function responseSections(input: SectionInput, response: FrequencyResponseSummary): AnalysisSections {
  const { frequenciesHz, displacementAmplitudes: amplitudes, displacementUnits: units, modeFrequenciesHz } = response;
  const limit = goalIn(input).maxDisplacementMm;
  const curve = responseCurve(response, limit === undefined ? undefined : lengthForUnits(limit, "mm", input.unitSystem).value);
  return {
    charts: [{
      title: `Largest movement of the part${forCase(input.caseName)}`,
      curve,
      xLabel: "Frequency, Hz",
      yLabel: `Movement, ${units}${curve.logarithmic ? ", logarithmic scale" : ""}`,
      point: { index: curve.peak, label: `${formatResultMetric(amplitudes[curve.peak]!, units)} at ${formatResultMetric(frequenciesHz[curve.peak]!, "Hz")}` },
      asked: limit === undefined ? undefined : `at most ${valueText(limit, "length", input.unitSystem)}`,
      caption: "Every load swings as a sine wave at the same frequency."
    }],
    analysisTables: modeFrequenciesHz.length ? [{
      title: "Movement at the natural frequencies",
      table: {
        headers: ["Natural frequency (Hz)", `Movement there (${units})`],
        rows: responseAtModes(response).map(({ frequencyHz, amplitude }) => [formatResultNumber(frequencyHz), amplitude === undefined ? "Outside the range" : formatResultNumber(amplitude)]),
        footnote: "Stress from steady loads, and fatigue, are not included."
      }
    }] : []
  };
}

/** The movement at every saved moment, then what the strength is judged by. */
function chartsOverTime(input: SectionInput, summary: StructuralResultSummary): ReportChart[] {
  const { fields, surfaceMesh, unitSystem, caseName } = input;
  const positions = positionsOf(summary, fields);
  if (positions?.kind !== "moments") return [];
  const { seconds, frameIndexes } = positions;
  const goal = goalIn(input);
  return (["displacement", goal.safetyFactor === undefined ? "stress" : "safety_factor"] satisfies ResultMode[]).flatMap((resultMode): ReportChart[] => {
    const quantity = { resultMode, stressComponent: "von_mises" } as const;
    const read = overTime(fields, frameIndexes, quantity, surfaceMesh);
    if (!read) return [];
    const { values, units } = read;
    const { title, note } = wordsOverTime(read, quantity, summary, input.answer);
    const { curve, asked } = curveOverTime(seconds, values, resultMode, goal, unitSystem);
    const worst = resultMode === "safety_factor" ? values.indexOf(Math.min(...values)) : curve.peak;
    const textOf = (value: number, time: number) => `${units ? formatResultMetric(value, units) : formatResultNumber(value)} at ${formatResultMetric(time, "s")}`;
    const label = textOf(values[worst]!, seconds[worst]!);
    // The solver follows every step, of which only some are saved. Earlier versions kept only the movement of the others.
    const { peakDisplacementTimeSeconds, peakStressTimeSeconds } = summary.transient!;
    const [peak, peakTime] = resultMode === "displacement" ? [summary.maxDisplacement, peakDisplacementTimeSeconds]
      : resultMode === "stress" ? [summary.maxStress, peakStressTimeSeconds]
        : [summary.safetyFactor, peakStressTimeSeconds === undefined ? undefined : summary.solveRecord?.stress?.worstMomentSeconds];
    const ofAll = peakTime === undefined ? undefined : textOf(peak, peakTime);
    return [{
      title: `${title}${forCase(caseName)}`,
      curve,
      xLabel: "Time, s",
      yLabel: [axisLabel(read), curve.cutAbove !== undefined && `higher than ${formatResultNumber(curve.cutAbove)} is not drawn`].filter(Boolean).join(", "),
      point: { index: worst, label },
      asked,
      hasDots: true,
      caption: [
        `${resultMode === "safety_factor" ? "The lowest" : "The highest"} value of the part at each of the ${seconds.length} saved moments.`,
        ofAll === undefined ? "What it was between them is not kept." : ofAll === label ? "" : `Between them it reaches ${ofAll}.`,
        note
      ].filter(Boolean).join(" ")
    }];
  });
}

function contactTable({ study, unitSystem }: SectionInput, contacts: NonNullable<NonlinearSummary["contacts"]>): ReportAnalysisTable {
  const columns = contactColumns(contacts, unitSystem);
  return {
    title: "Contacts",
    table: { headers: ["Contact", ...columns.map(headOf)], rows: contacts.map((contact) => [contactName(study, contact), ...columns.map(({ cell }) => cell(contact))]), footnote: PRESSURE_NOTE },
    wide: { column: 0, share: 0.3 }
  };
}

function loadStepSections(input: SectionInput, summary: StructuralResultSummary): AnalysisSections {
  const goal = goalIn(input);
  const read = loadStepsOf(summary, goal, input.unitSystem, goal.maxPlasticStrain !== undefined && goal.maxDisplacementMm === undefined);
  if (!read?.steps.length) return { charts: [], analysisTables: [] };
  const { curve, xLabel, asked, steps, columns } = read;
  // Before anything yields each step only adds its share of the movement.
  const firstRow = Math.max(0, steps.findIndex(({ maxPlasticStrain }) => maxPlasticStrain! > 0) - 1);
  return {
    charts: [{
      title: `Load against ${read.name}${forCase(input.caseName)}`,
      curve,
      xLabel,
      yLabel: "Load, %",
      point: { index: steps.length, label: read.reading(steps.length) },
      asked,
      hasDots: true,
      caption: [read.reached, read.passes, read.leftOut].filter(Boolean).join(" ") || "Each point is one load step."
    }],
    analysisTables: [{
      title: "Load steps",
      table: {
        headers: ["Load (%)", ...columns.map(headOf)],
        rows: steps.slice(firstRow).map((step) => [formatResultNumber(100 * step.loadFraction), ...columns.map(({ cell }) => cell(step))]),
        footnote: [firstRow ? `Up to ${formatResultNumber(100 * steps[firstRow]!.loadFraction)}% of the load nothing yields.` : "", read.hasRest ? `The rest is the part ${AWAY_FROM_OPEN_PLACES}.` : "", read.tooFar].filter(Boolean).join(" ") || undefined
      }
    }]
  };
}
