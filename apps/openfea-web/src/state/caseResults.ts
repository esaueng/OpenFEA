import { classifyResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, RunVariantRef, StructuralResultSummary, Study } from "@openfea/schema";
import { columnOfResult, loadColumns, solvedColumns } from "@openfea/study-core";
import { yieldsAnywhere } from "../resultAssessment";
import { isMovementRelative, structuralHeadlineLabels } from "../resultHeadlineLabels";
import { resultTierChip } from "../resultProvenance";
import { formatDisplayNumber, formatResultNumber, formatStress, forceForUnits, lengthForUnits, stressForUnits } from "../unitDisplay";
import { answerFor, factorText, goalResult, judgedPlaceText, movementMm, type AnswerPlace, type GoalResult } from "./answer";
import { isAnalysisAnswer, judgedByRule, staticAnswerOf, type StudyAnswer } from "./answerRule";
import type { GoalKey } from "./goals";
import { caseSummaries, type ResultData } from "./resultSession";
import type { ResultCase, ResultQuantity } from "./resultView";

/** A figure of one load case. */
export interface CaseFigure {
  /** Absent where the run does not tell. */
  text?: string;
  isMissed: boolean;
  /** Where the part shows it. A reaction is no place on the part. */
  place?: AnswerPlace;
}

export interface CaseResultRow {
  id: "safety_factor" | "stress" | "movement" | "reaction";
  label: string;
  unit?: string;
  /** Its unit, where it is judged and what is asked. */
  note: string;
  /** What the part shows for it. */
  quantity?: Pick<ResultQuantity, "resultMode" | "stressComponent">;
  /** By the id of the load case. */
  figures: ReadonlyMap<string, CaseFigure>;
}

/** What the last run found, for each load case it solved that the study still has. */
export interface CaseResults {
  rows: CaseResultRow[];
  worstId?: string;
  isOutdated: boolean;
  /** What to know before the figures are read, with the word for it first. */
  notes: Array<{ word: string; text: string }>;
}

interface CaseResultsInput {
  project: Project;
  study: Study;
  displayModel: DisplayModel;
  data: ResultData;
  outdatedBy: string | null;
  /** Of these results; null where there is none. */
  answer: StudyAnswer | null;
  basisFactor: number;
  cases: readonly ResultCase[];
}

/** What is left of loads that cancel, in proportion to the forces of the study, comes from rounding in the solver. */
const ROUNDING = 1e-6;

const GOAL_KEYS: Record<GoalResult["quantity"], GoalKey> = { safety_factor: "safetyFactor", movement: "maxDisplacementMm" };

export function caseResultsFor({ project, study, displayModel, data, outdatedBy, answer, basisFactor, cases }: CaseResultsInput): CaseResults | null {
  const analysis = answer && isAnalysisAnswer(answer) ? answer : null;
  // Figures of a state the part cannot be in stand nowhere else either.
  if (analysis?.figuresAreUnreal) return null;
  const { unitSystem } = project;
  const columns = loadColumns(study);
  // A case that is not in memory can still have what it gave.
  const known = caseSummaries(data).flatMap(({ summary, ...reference }) => (summary && reference.kind !== "envelope" ? [{ ...reference, summary }] : []));
  const variants = known.length ? known : data.variants.filter(({ kind }) => kind !== "envelope");
  const solved = (variants.length ? variants : [{ summary: data.summary }]).flatMap((variant) => {
    const reference: RunVariantRef | undefined = "id" in variant ? variant : undefined;
    // A run of one load case may not name it. One that is named and gone has no column.
    const isNamed = data.variantRefs.length > 1 || reference?.caseId !== undefined || reference?.combinationId !== undefined;
    const column = (reference && columnOfResult(columns, reference)) ?? (isNamed ? undefined : solvedColumns(study)[0] ?? columns[0]);
    return column && isStructuralResultSummary(variant.summary) ? [{ columnId: column.id, variantId: reference?.id, summary: variant.summary }] : [];
  });
  const [first] = solved;
  if (!first) return null;

  // An outdated answer no longer says where the stress was judged.
  const said = judgedByRule(study, { data }) ? null : outdatedBy ? answerFor({ project, study, displayModel, result: { ...data, outdatedBy: null } }) : staticAnswerOf(answer);
  const asked = (said ?? analysis)?.goal ?? {};
  const isSeveral = variants.length > 1;
  const judgedOf = ({ variantId }: { variantId?: string }) => said?.cases.find((item) => !isSeveral || item.variantId === variantId);
  const isMissedBy = (item: (typeof solved)[number], quantity: GoalResult["quantity"]) => {
    const goal = analysis?.goals.find(({ key }) => key === GOAL_KEYS[quantity]);
    return (goal ? (goal.cases.find(({ variantId }) => variantId === item.variantId) ?? goal).state : judgedOf(item)?.goals[quantity]) === "missed";
  };
  const lengthText = (mm: number) => formatDisplayNumber(lengthForUnits(mm, "mm", unitSystem).value);
  const goalText = (quantity: GoalResult["quantity"], value: number) => {
    const limit = asked[GOAL_KEYS[quantity]];
    const textOf = quantity === "safety_factor" ? factorText : lengthText;
    return limit === undefined ? textOf(value) : goalResult(quantity, value, limit as number, textOf, {}).found;
  };
  const figures = (of: (item: (typeof solved)[number]) => { text: string | undefined; goal?: GoalResult["quantity"]; place?: AnswerPlace }) => new Map(solved.map((item): [string, CaseFigure] => {
    const { text, goal, place } = of(item);
    const isMissed = !outdatedBy && goal !== undefined && isMissedBy(item, goal);
    return [item.columnId, { text, isMissed, ...(text !== undefined && place ? { place: { ...place, variantId: item.variantId } } : {}) }];
  }));

  const { maxStressUnits, reactionForceUnits } = first.summary;
  const stressUnit = stressForUnits(0, maxStressUnits, unitSystem).units;
  const headlines = structuralHeadlineLabels(first.summary);
  const labels = first.summary.transient
    ? { safety_factor: headlines.safetyFactor, stress: headlines.stress, movement: headlines.displacement, reaction: headlines.reactionForce }
    : { safety_factor: "Safety factor", stress: said?.cases.length ? "Highest judged stress" : headlines.stress, movement: "Largest movement", reaction: "Force at the supports" };
  const away = said ? judgedPlaceText(said.openPoints) : "";
  const { safetyFactor: askedFactor, maxDisplacementMm } = asked;
  const note = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(", ");
  const largestForce = Math.max(...solved.map(({ summary: { reactionForce, loadSummary } }) => Math.max(reactionForce, loadSummary?.appliedLoadMagnitude ?? 0)));
  // Against yield it says nothing once the material yields.
  const factorOf = (summary: StructuralResultSummary) => (summary.safetyFactor > 0 && !yieldsAnywhere(summary) ? summary.safetyFactor * basisFactor : undefined);
  const rows: CaseResultRow[] = [
    {
      id: "safety_factor",
      label: labels.safety_factor,
      note: note(askedFactor !== undefined && `goal ${formatResultNumber(askedFactor)} or more`),
      quantity: { resultMode: "safety_factor" },
      figures: figures((item) => {
        const judged = judgedOf(item);
        const factor = judged ? judged.safetyFactor : factorOf(item.summary);
        return { text: factor === undefined ? undefined : goalText("safety_factor", factor), goal: "safety_factor", place: judged?.place ?? {} };
      })
    },
    {
      id: "stress",
      label: labels.stress,
      unit: stressUnit,
      note: note(stressUnit, away),
      quantity: { resultMode: "stress", stressComponent: "von_mises" },
      figures: figures((item) => {
        const judged = judgedOf(item);
        const text = judged ? judged.stress : formatStress(item.summary.maxStress, item.summary.maxStressUnits, unitSystem);
        return { text: text?.replace(` ${stressUnit}`, ""), place: judged?.place ?? {} };
      })
    },
    {
      id: "movement",
      label: labels.movement,
      note: note(lengthForUnits(0, "mm", unitSystem).units, solved.some(({ summary }) => isMovementRelative(summary)) && "relative only", maxDisplacementMm !== undefined && `goal ${lengthText(maxDisplacementMm)} or less`),
      quantity: { resultMode: "displacement" },
      figures: figures(({ summary }) => ({ text: goalText("movement", movementMm(summary)), goal: "movement", place: {} }))
    },
    {
      id: "reaction",
      label: labels.reaction,
      note: forceForUnits(0, reactionForceUnits, unitSystem).units,
      figures: figures(({ summary: { reactionForce, reactionForceUnits: units } }) => ({ text: formatDisplayNumber(forceForUnits(reactionForce > ROUNDING * largestForce ? reactionForce : 0, units, unitSystem).value) }))
    }
  ];
  const chip = resultTierChip(first.summary.provenance);
  const worst = cases.find((item) => item.worst);
  const worstId = worst && solved.find(({ variantId }) => variantId === worst.id)?.columnId;
  return {
    rows,
    ...(worstId ? { worstId } : {}),
    isOutdated: outdatedBy !== null,
    notes: [
      ...(outdatedBy ? [{ word: "Outdated", text: `${outdatedBy} These are the values of the last run.` }] : []),
      ...(chip.tone === "computed" ? [] : [{ word: chip.label, text: classifyResultProvenance(first.summary.provenance) === "imported_file" ? "Run again to confirm." : chip.description }])
    ]
  };
}
