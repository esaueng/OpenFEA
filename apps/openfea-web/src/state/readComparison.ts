import type { ResolvedResultColorScale } from "../resultColorScale";
import { runName, runRecordsOf } from "../runHistory";
import { describeRunSetup } from "../runSetup";
import type { ResultMode } from "../workspaceViewTypes";
import { judgedPlaceText } from "./answer";
import { goalOf } from "./goals";
import { compareRuns, countsOpenPlaces, hasNoRealFigures, sharedCases, sideNames, type ComparedQuantity, type ComparedRun, type Comparison } from "./compare";
import { readRun, type ReadRun } from "./comparedRuns";
import { comparePictures, type ComparedPicture } from "./comparePictures";
import type { ComparedChoice, ComparedPair, ComparedSideId } from "./comparison";
import { studyById } from "./projectDocument";
import { resultQuantityLabel, shapeQuantityLabel } from "./resultView";
import type { ResultData } from "./resultSession";
import type { WorkspaceState } from "./workspaceState";

export interface ShownSide {
  /** As the sentences name it. */
  name: string;
  runName: string;
  caseId: string;
  /** Where the run has several and the name does not say which. */
  caseName?: string;
  /** What it was set up with in the first thing that differs: "Steel". */
  own?: string;
  fromFile: boolean;
  cases: ReadonlyArray<{ id: string; name: string }>;
  picture: ComparedPicture | null;
  /** Why there is no picture. */
  noPicture?: string;
  /** Its setup is the one the open study has, so another run makes the picture again. */
  canRunAgain?: boolean;
  /** "factor 4.45", which comes first. */
  figures: Array<{ id: ComparedQuantity["id"]; text: string }>;
  /** What it was asked for, where it stays below. */
  under?: string;
}

/** Everything a comparison shows. */
export interface ShownComparison extends Record<ComparedSideId, ShownSide> {
  comparison: Comparison;
  /** What the pictures show, and what they can. */
  mode: ResultMode;
  pictured: Array<{ mode: ResultMode; label: string }>;
  /** The load cases that both have. */
  cases: ReturnType<typeof sharedCases>;
  /** Why the load case is another one than was asked for. */
  otherCase?: string;
  scale: ResolvedResultColorScale;
  displacementPeak: number;
}

type Reading = { project: unknown; results: unknown; run: Promise<ReadRun | null> };

/** Reads two sides, and keeps what it read of them for the next change. */
export function createComparisonReader() {
  let runs = new Map<string, Reading>();
  let pictures = new Map<string, ResultData | null>();

  function runOf(state: WorkspaceState, { studyId, runId }: ComparedChoice): Promise<ReadRun | null> {
    const { document: { project, activeStudyId }, results } = state;
    const known = runs.get(runId);
    if (known && known.project === project && known.results === results[studyId]) return known.run;
    const run = readRun(state, { studyId, runId }, runName(project!, { studyId, runId }, activeStudyId));
    runs.set(runId, { project, results: results[studyId], run });
    return run;
  }

  /** A picture that was read stays the same object, so that the view keeps what it built of it. */
  async function pictureOf(runId: string, { pictureOf: read }: ReadRun, caseId: string): Promise<ResultData | null> {
    const key = `${runId} ${caseId}`;
    const picture = pictures.get(key) ?? await read(caseId);
    pictures.set(key, picture);
    return picture;
  }

  return {
    async read(state: WorkspaceState, choices: ComparedPair, wantedMode: ResultMode): Promise<(ComparedPair & { shown: ShownComparison }) | { impossible: string }> {
      const project = state.document.project!;
      const [left, right] = await Promise.all([runOf(state, choices.left), runOf(state, choices.right)]);
      if (!left || !right) return { impossible: "One of the two runs is no longer in the project." };
      const [leftCase, rightCase] = casesFor(left.run, right.run, choices);
      if (left.run.runId === right.run.runId && leftCase === rightCase) return { impossible: `The load cases of ${left.run.name} cannot be compared: what it was solved with is not known any more. Run again to compare them.` };
      const sides = [{ run: left.run, caseId: leftCase }, { run: right.run, caseId: rightCase }] as const;
      const comparison = compareRuns(...sides, project.unitSystem);
      const inCommon = comparison.quantities.flatMap(({ id, mode }) => (mode ? [{ mode, label: mode === "mode_shape" ? shapeQuantityLabel(id === "load_factor") : resultQuantityLabel(mode, "von_mises") }] : []));
      const mode = (inCommon.find((item) => item.mode === wantedMode) ?? inCommon[0])?.mode ?? wantedMode;
      const [isLeftUnreal, isRightUnreal] = sides.map(({ run, caseId }) => hasNoRealFigures(run, run.cases.find(({ id }) => id === caseId)!)) as [boolean, boolean];
      const [leftData, rightData] = await Promise.all([isLeftUnreal ? null : pictureOf(choices.left.runId, left, leftCase), isRightUnreal ? null : pictureOf(choices.right.runId, right, rightCase)]);
      const drawn = comparePictures(mode, { ...sides[0], data: leftData }, { ...sides[1], data: rightData }, project.unitSystem);
      const names = sideNames(...sides);
      const side = (id: ComparedSideId, index: 0 | 1): ShownSide => {
        const { run, caseId } = sides[index];
        const caseName = run.cases.length > 1 && names[index] === run.name ? run.cases.find((item) => item.id === caseId)?.name : undefined;
        const picture = drawn[id]?.fields.some(({ type }) => type === mode) ? drawn[id] : null;
        return {
          name: names[index],
          runName: run.name,
          caseId,
          ...(caseName ? { caseName } : {}),
          ...(comparison.own ? { own: comparison.own[id] } : {}),
          fromFile: comparison.limits.some((limit) => limit.id === "from_file") && Boolean(run.record?.importedFromFile),
          cases: run.cases,
          picture,
          ...(picture ? {} : [isLeftUnreal, isRightUnreal][index] ? { noPicture: `${run.name} gave way before the whole load, so its colors would mean nothing.`, canRunAgain: false } : withoutPicture(state, run, choices[id].studyId)),
          figures: [...comparison.quantities].sort((one, next) => HEAD_ORDER.lastIndexOf(next.id) - HEAD_ORDER.lastIndexOf(one.id)).map((quantity) => ({ id: quantity.id, text: figureText(quantity, id) + placeText(quantity.id, run, run.cases.find((item) => item.id === caseId)!, comparison) })),
          ...underGoal(run, caseId, comparison)
        };
      };
      runs = new Map([...runs].filter(([runId]) => runId === choices.left.runId || runId === choices.right.runId));
      pictures = new Map([...pictures].filter(([key]) => key === `${choices.left.runId} ${leftCase}` || key === `${choices.right.runId} ${rightCase}`));
      // What was asked for stays, so that it comes back with a run that has it.
      const asked = (own: ComparedChoice, ownCase: string, isOtherKept: boolean): ComparedChoice => ({ ...own, caseId: own.caseId ?? (isOtherKept ? ownCase : undefined) });
      const shownSides = { left: side("left", 0), right: side("right", 1) };
      // With a run that gave way there is no figure in common, and the picture of the other one still shows something.
      const pictured = inCommon.length || !(shownSides.left.picture ?? shownSides.right.picture) ? inCommon : [{ mode, label: resultQuantityLabel(mode, "von_mises") }];
      return {
        left: asked(choices.left, leftCase, rightCase === choices.right.caseId),
        right: asked(choices.right, rightCase, leftCase === choices.left.caseId),
        shown: { ...shownSides, comparison, mode, pictured, cases: left.run.runId === right.run.runId ? [] : sharedCases(left.run, right.run), scale: drawn.scale, displacementPeak: drawn.displacementPeak, ...otherCaseThan(choices, sides) }
      };
    }
  };
}

/** The chosen cases, or for a run that was just chosen the case that the other one has. */
function casesFor(left: ComparedRun, right: ComparedRun, choices: ComparedPair): [string, string] {
  const has = ({ cases }: ComparedRun, id: string | undefined): id is string => cases.some((item) => item.id === id);
  const envelopeOf = ({ cases }: ComparedRun) => (cases.find(({ kind }) => kind === "envelope") ?? cases[0]!).id;
  const [leftId, rightId] = [choices.left.caseId, choices.right.caseId];
  if (left.runId === right.runId) {
    const first = has(left, leftId) ? leftId : envelopeOf(left);
    return [first, has(right, rightId) && rightId !== first ? rightId : left.cases.find(({ id }) => id !== first)?.id ?? first];
  }
  if (has(left, leftId) && has(right, rightId)) return [leftId, rightId];
  const shared = sharedCases(left, right);
  const match = shared.find((pair) => pair.left === leftId || pair.right === rightId) ?? shared.find((pair) => pair.left === envelopeOf(left)) ?? shared[0];
  if (match) return [match.left, match.right];
  return [has(left, leftId) ? leftId : envelopeOf(left), has(right, rightId) ? rightId : envelopeOf(right)];
}

/** Said where a run does not have the case that was asked for. */
function otherCaseThan(choices: ComparedPair, [left, right]: readonly [{ run: ComparedRun; caseId: string }, { run: ComparedRun; caseId: string }]): Pick<ShownComparison, "otherCase"> {
  const nameIn = ({ cases }: ComparedRun, id: string | undefined) => cases.find((item) => item.id === id)?.name;
  const [side, without, asked] = left.caseId === choices.left.caseId || choices.left.caseId === undefined ? [right, left, choices.right.caseId] as const : [left, right, choices.left.caseId] as const;
  const shown = nameIn(side.run, side.caseId);
  // A load case goes by another prefix once a load in it has a factor.
  const columnOf = (id: string) => id.replace(/^(case|combination):/, "");
  if (asked === undefined || columnOf(asked) === columnOf(side.caseId) || !shown) return {};
  const name = nameIn(side.run, asked);
  return { otherCase: `The load case is ${shown}${name ? `, because ${without.run.name} has no ${name}` : ""}.` };
}

function withoutPicture({ document: { project, displayModel, activeStudyId } }: WorkspaceState, run: ComparedRun, studyId: string): Pick<ShownSide, "noPicture" | "canRunAgain"> {
  const study = studyById(project, studyId);
  const records = runRecordsOf(project!, studyId);
  const place = records.findIndex(({ runId }) => runId === run.runId);
  const digest = records[place]?.setupDigest;
  // The latest run of a file had its picture once.
  const cameWithout = run.record?.importedFromFile && records.slice(place + 1).some(({ importedFromFile }) => importedFromFile);
  return {
    noPicture: cameWithout
      ? `${run.name} came with a project file, which has the picture of the latest run only.`
      : `The picture of ${run.name} is no longer kept in this browser. Its figures are.`,
    canRunAgain: studyId === activeStudyId && digest !== undefined && digest === describeRunSetup({ project: project!, study: study!, displayModel: displayModel! }).setupDigest
  };
}

/** From the last on, before all others. */
const HEAD_ORDER: readonly string[] = ["displacement", "safety_factor"];

const FIGURE_WORDS: Partial<Record<ComparedQuantity["id"], string>> = { stress: "stress up to", safety_factor: "factor", displacement: "moves" };

const figureText = (quantity: ComparedQuantity, side: ComparedSideId) => `${FIGURE_WORDS[quantity.id] ?? quantity.label} ${quantity[side]}`;

/** Where the stress is the highest, and what a value counts that the answer leaves out. */
function placeText(quantity: ComparedQuantity["id"], run: ComparedRun, solved: ComparedRun["cases"][number], { limits }: Comparison): string {
  if (quantity !== "stress" && quantity !== "safety_factor") return "";
  if (quantity === "stress" && limits.some(({ id }) => id === "only_figures")) return " in the whole part";
  if (countsOpenPlaces(run, solved)) return " everywhere";
  return quantity === "stress" && run.answer?.openPoints.length ? ` ${judgedPlaceText(run.answer.openPoints)}` : "";
}

/** Only where the factor is the one the answer judges. */
function underGoal(run: ComparedRun, caseId: string, { limits }: Comparison): Pick<ShownSide, "under"> {
  const goal = run.judging && goalOf(run.judging.study).safetyFactor;
  const factor = run.cases.find(({ id }) => id === caseId)?.figures.find(({ id }) => id === "safety_factor")?.value;
  return goal !== undefined && run.answer && factor !== undefined && factor < goal && !limits.some(({ id }) => id === "only_figures") ? { under: `under ${goal}` } : {};
}
