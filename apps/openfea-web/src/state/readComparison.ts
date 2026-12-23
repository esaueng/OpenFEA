import type { ResolvedResultColorScale } from "../resultColorScale";
import { runName, runRecordsOf } from "../runHistory";
import { describeRunSetup } from "../runSetup";
import type { ResultMode } from "../workspaceViewTypes";
import { goalOf } from "./answer";
import { compareRuns, sharedCases, sideNames, type ComparedQuantity, type ComparedRun, type Comparison } from "./compare";
import { readRun, type ReadRun } from "./comparedRuns";
import { comparePictures, type ComparedPicture } from "./comparePictures";
import type { ComparedChoice, ComparedPair, ComparedSideId } from "./comparison";
import { studyById } from "./projectDocument";
import { resultQuantityLabel } from "./resultView";
import type { ResultData } from "./resultSession";
import type { WorkspaceState } from "./workspaceState";

export interface ShownSide {
  /** As the sentences name it. */
  name: string;
  runName: string;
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
    /** Null where one of the runs is not there any more. */
    async read(state: WorkspaceState, choices: ComparedPair, wantedMode: ResultMode): Promise<(ComparedPair & { shown: ShownComparison }) | null> {
      const project = state.document.project!;
      const [left, right] = await Promise.all([runOf(state, choices.left), runOf(state, choices.right)]);
      if (!left || !right) return null;
      const [leftCase, rightCase] = casesFor(left.run, right.run, choices);
      const sides = [{ run: left.run, caseId: leftCase }, { run: right.run, caseId: rightCase }] as const;
      const comparison = compareRuns(...sides, project.unitSystem);
      const pictured = comparison.quantities.flatMap(({ mode }) => (mode ? [{ mode, label: resultQuantityLabel(mode, "von_mises") }] : []));
      const mode = (pictured.find((item) => item.mode === wantedMode) ?? pictured[0])?.mode ?? wantedMode;
      const [leftData, rightData] = await Promise.all([pictureOf(choices.left.runId, left, leftCase), pictureOf(choices.right.runId, right, rightCase)]);
      const drawn = comparePictures(mode, { ...sides[0], data: leftData }, { ...sides[1], data: rightData }, project.unitSystem);
      const names = sideNames(...sides);
      const side = (id: ComparedSideId, index: 0 | 1): ShownSide => {
        const { run } = sides[index];
        const picture = drawn[id]?.fields.some(({ type }) => type === mode) ? drawn[id] : null;
        return {
          name: names[index],
          runName: run.name,
          cases: run.cases,
          picture,
          ...(picture ? {} : withoutPicture(state, run, choices[id].studyId)),
          figures: [...comparison.quantities].sort((one, next) => HEAD_ORDER.lastIndexOf(next.id) - HEAD_ORDER.lastIndexOf(one.id)).map((quantity) => ({ id: quantity.id, text: figureText(quantity, id) })),
          ...underGoal(run, sides[index].caseId, comparison)
        };
      };
      runs = new Map([...runs].filter(([runId]) => runId === choices.left.runId || runId === choices.right.runId));
      pictures = new Map([...pictures].filter(([key]) => key === `${choices.left.runId} ${leftCase}` || key === `${choices.right.runId} ${rightCase}`));
      return {
        left: { ...choices.left, caseId: leftCase },
        right: { ...choices.right, caseId: rightCase },
        shown: { left: side("left", 0), right: side("right", 1), comparison, mode, pictured, cases: left.run.runId === right.run.runId ? [] : sharedCases(left.run, right.run), scale: drawn.scale, displacementPeak: drawn.displacementPeak }
      };
    }
  };
}

/** The chosen cases, or for a run that was just chosen the case that the other one has. */
function casesFor(left: ComparedRun, right: ComparedRun, choices: ComparedPair): [string, string] {
  const has = ({ cases }: ComparedRun, id: string | undefined): id is string => cases.some((item) => item.id === id);
  const [leftId, rightId] = [choices.left.caseId, choices.right.caseId];
  if (left.runId === right.runId) {
    const first = has(left, leftId) ? leftId : left.cases[0]!.id;
    return [first, has(right, rightId) && rightId !== first ? rightId : left.cases.find(({ id }) => id !== first)?.id ?? first];
  }
  if (has(left, leftId) && has(right, rightId)) return [leftId, rightId];
  const shared = sharedCases(left, right);
  const envelopeOf = ({ cases }: ComparedRun) => (cases.find(({ kind }) => kind === "envelope") ?? cases[0]!).id;
  const match = shared.find((pair) => pair.left === leftId || pair.right === rightId) ?? shared.find((pair) => pair.left === envelopeOf(left)) ?? shared[0];
  if (match) return [match.left, match.right];
  return [has(left, leftId) ? leftId : envelopeOf(left), has(right, rightId) ? rightId : envelopeOf(right)];
}

function withoutPicture({ document: { project, displayModel, activeStudyId } }: WorkspaceState, run: ComparedRun, studyId: string): Pick<ShownSide, "noPicture" | "canRunAgain"> {
  const study = studyById(project, studyId);
  const digest = runRecordsOf(project!, studyId).find(({ runId }) => runId === run.runId)?.setupDigest;
  return {
    noPicture: run.record?.importedFromFile
      ? `${run.name} came with a project file, which has the picture of the latest run only.`
      : `The picture of ${run.name} is no longer kept in this browser. Its figures are.`,
    canRunAgain: studyId === activeStudyId && digest !== undefined && digest === describeRunSetup({ project: project!, study: study!, displayModel: displayModel! }).setupDigest
  };
}

/** From the last on, before all others. */
const HEAD_ORDER: readonly string[] = ["displacement", "safety_factor"];

const FIGURE_WORDS: Partial<Record<ComparedQuantity["id"], string>> = { stress: "stress up to", safety_factor: "factor", displacement: "moves" };

const figureText = (quantity: ComparedQuantity, side: ComparedSideId) => `${FIGURE_WORDS[quantity.id] ?? quantity.label} ${quantity[side]}`;

/** Only where the factor is the one the answer judges. */
function underGoal(run: ComparedRun, caseId: string, { limits }: Comparison): Pick<ShownSide, "under"> {
  const goal = run.judging && goalOf(run.judging.study).safetyFactor;
  const factor = run.cases.find(({ id }) => id === caseId)?.figures.find(({ id }) => id === "safety_factor")?.value;
  return goal !== undefined && run.answer && factor !== undefined && factor < goal && !limits.some(({ id }) => id === "only_figures") ? { under: `under ${goal}` } : {};
}
