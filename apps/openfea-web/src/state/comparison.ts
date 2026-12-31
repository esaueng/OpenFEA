import { classifyResultProvenance, isStructuralResultSummary } from "@openfea/schema";
import { matchesMedia, ONE_COLUMN_QUERY } from "../hooks/useMediaQuery";
import { resultTierChip } from "../resultProvenance";
import { comparableStudies, runName, runRecordsOf } from "../runHistory";
import type { ResultMode } from "../workspaceViewTypes";
import { caseVerdicts, type CaseVerdict } from "./answerRule";
import type { WorkspaceCommand } from "./commands";
import { IN_SHEET } from "./openEdits";
import type { createComparisonReader, ShownComparison } from "./readComparison";
import { REPORT_CAPTURE_BUSY_TITLE } from "./resultView";
import { errorMessage, say, type WorkspaceRuntime } from "./runtime";
import { watch } from "./store";
import type { Workspace } from "./workspace";
import { patchSlice, sessionOf, studyOf, withMessage, withNews, withoutComparison, type SheetTab, type WorkspaceState } from "./workspaceState";
import { loadModule } from "../lib/loadModule";

export type ComparedSideId = "left" | "right";

export interface ComparedChoice {
  studyId: string;
  runId: string;
  /** What was asked for. Without it, or where the run does not have it, `shown` has the case that both have, or else the envelope. */
  caseId?: string;
}

export interface ComparedPair {
  left: ComparedChoice;
  right: ComparedChoice;
}

export interface ComparisonState extends ComparedPair {
  /** The side that has the whole view, or null for both. */
  alone: ComparedSideId | null;
  shown: ShownComparison;
  /** What Close brings back beside the result. */
  before: { tab: SheetTab | null } & Pick<WorkspaceState["viewer"], "showDeformed" | "showElementEdges">;
}

type OfferedPair = ComparedPair & { otherName: string };

/** What Compare sets side by side while nothing is chosen, or why there is nothing. `judged` has the load cases of the answer. */
export function offeredPair(state: WorkspaceState, judged?: readonly CaseVerdict[]): OfferedPair | { unavailable: string } {
  const { project } = state.document;
  const study = studyOf(state);
  const session = sessionOf(state);
  if (!project || !study || !session?.data?.fields.length) return { unavailable: "There is no result to compare yet" };
  if (state.exports.capturing) return { unavailable: REPORT_CAPTURE_BUSY_TITLE };
  const { runId, data } = session;
  if (!["production_fea", "imported_file"].includes(classifyResultProvenance(data.summary.provenance))) {
    return { unavailable: `Only computed results can be compared, and this one is marked “${resultTierChip(data.summary.provenance).label}”` };
  }
  const shown = { studyId: study.id, runId, caseId: data.activeVariantId };
  const records = runRecordsOf(project, study.id);
  const place = records.findIndex((record) => record.runId === runId);
  const isLast = place !== 0;
  const other = place < 0 ? records.at(-1) : records[place - 1] ?? records[1];
  if (other) {
    const choice = { studyId: study.id, runId: other.runId };
    return { ...(isLast ? { left: choice, right: shown } : { left: shown, right: choice }), otherName: runName(project, choice, study.id) };
  }
  const cases = offeredCases(state, judged);
  if (cases) return cases;
  const [latest] = comparableStudies(project, study).flatMap(({ id }) => runRecordsOf(project, id).at(-1)!).sort((one, next) => next.finishedAt.localeCompare(one.finishedAt));
  if (latest) return { left: latest, right: shown, otherName: runName(project, latest, study.id) };
  return { unavailable: "There is nothing to compare with yet. Change something and run again" };
}

/** The shown load case and the worst other one of the same run, or null where there is no other. */
export function offeredCases(state: WorkspaceState, judged: readonly CaseVerdict[] = []): OfferedPair | null {
  const session = sessionOf(state);
  if (!session?.data) return null;
  const { variantRefs, variants, activeVariantId } = session.data;
  const others = variantRefs.filter(({ id, kind }) => kind !== "envelope" && id !== activeVariantId);
  const factors = new Map(judged.map(({ variantId, safetyFactor }) => [variantId, safetyFactor]));
  // Without a factor for each, the highest stress of the whole part has to tell.
  const isJudged = others.every(({ id }) => factors.get(id) !== undefined);
  const stressOf = (id: string) => {
    const summary = variants.find((variant) => variant.id === id)?.summary;
    return summary && isStructuralResultSummary(summary) ? summary.maxStress : 0;
  };
  // The one the answer hangs on need not have the lowest factor.
  const badness = ({ id }: { id: string }) => (judged.some(({ decides, variantId }) => decides && variantId === id) ? Infinity : isJudged ? 1 / factors.get(id)! : stressOf(id));
  const [worst] = others.sort((one, next) => badness(next) - badness(one));
  const shown = { studyId: state.document.activeStudyId!, runId: session.runId };
  return worst ? { left: { ...shown, caseId: activeVariantId }, right: { ...shown, caseId: worst.id }, otherName: worst.name } : null;
}

/** Reading that takes longer than this is said. */
const SLOW_MS = 300;
const READING = "Reading what is compared…";

export type ComparisonActions = ReturnType<typeof createComparisonActions>;

export function createComparisonActions(runtime: WorkspaceRuntime) {
  const { store, select, edits } = runtime;
  let latest = 0;
  /** What was asked for last, for as long as it is read. */
  let wanted: { pair: ComparedPair; mode: ResultMode; asked: WorkspaceState } | null = null;
  let reader: ReturnType<typeof createComparisonReader> | null = null;

  /** Shows it once all of it is there, so that what is on screen stays until then. `asked` is the state in which it was asked for. */
  async function show(pair: ComparedPair, mode: ResultMode, asked = store.getState()): Promise<void> {
    const request = ++latest;
    const from = store.getState();
    wanted = { pair, mode, asked };
    const slow = asked.comparison ? undefined : window.setTimeout(() => { if (request === latest) say(runtime, READING); }, SLOW_MS);
    try {
      const [{ createComparisonReader }] = await Promise.all([loadModule(() => import("./readComparison")), loadCompareParts()]);
      reader ??= createComparisonReader();
      const read = await reader.read(from, pair, mode);
      if (request !== latest) return;
      wanted = null;
      const now = store.getState();
      if (now.navigation !== asked.navigation || now.document.activeStudyId !== asked.document.activeStudyId || now.run.active !== asked.run.active) return now.messages.status === READING ? say(runtime, "Nothing is compared.") : undefined;
      if ("impossible" in read) return store.update((state) => withNews(withoutComparison(state), read.impossible));
      if (now.comparison) return store.update((state) => ({ ...withNames(state, read.shown), comparison: { ...state.comparison!, ...read } }));
      edits.leave(() => store.update((state) => enter(state, read)), IN_SHEET);
      focusIfLost(".answer-strip.comparing button");
    } catch (error) {
      if (request !== latest) return;
      wanted = null;
      say(runtime, errorMessage(error, "The two could not be compared."));
    } finally {
      window.clearTimeout(slow);
      store.update((state) => (state.messages.news?.message === READING ? patchSlice(state, "messages", { news: null }) : state));
    }
  }

  /** Two changes can come faster than one is read. */
  const change = (patch: Partial<ComparedPair>, mode?: ResultMode) => {
    const { comparison } = store.getState();
    if (comparison) void show({ left: comparison.left, right: comparison.right, ...wanted?.pair, ...patch }, mode ?? wanted?.mode ?? comparison.shown.mode);
  };

  /** Also drops what is still read. */
  function forget(): void {
    latest += 1;
    [reader, wanted] = [null, null];
  }

  /** Stops reading what was asked for but is not shown yet. Returns whether there was something. */
  function cancel(): boolean {
    if (!wanted || store.getState().comparison) return false;
    forget();
    say(runtime, "Nothing is compared.");
    return true;
  }

  function close(): void {
    if (cancel() || !store.getState().comparison) return;
    edits.leave(() => store.update((state) => withMessage(withoutComparison(state), "The comparison is closed.")), IN_SHEET);
    focusIfLost(".result-bar [aria-keyshortcuts='C'], .shown-button");
  }

  return {
    /** Without a pair, the shown run and the one before it. */
    open(pair?: ComparedPair): void {
      const state = store.getState();
      if (!pair && cancel()) return;
      const offered = pair ?? offeredPair(state, caseVerdicts(select.answer(state)));
      if ("unavailable" in offered) say(runtime, `${offered.unavailable}.`);
      else void show({ left: offered.left, right: offered.right }, state.comparison?.shown.mode ?? state.viewer.resultMode);
    },

    close,
    cancel,

    choose: (side: ComparedSideId, choice: ComparedChoice) => change({ [side]: choice }),

    /** One case for both. */
    chooseCase({ left: leftCase, right: rightCase }: Record<ComparedSideId, string>): void {
      const { comparison } = store.getState();
      if (comparison) change({ left: { ...comparison.left, caseId: leftCase }, right: { ...comparison.right, caseId: rightCase } });
    },

    showQuantity: (mode: ResultMode) => change({}, mode),

    /** One side alone, each time the other one, or null for both. */
    showAlone(alone: ComparedSideId | null): void {
      store.update((state) => (state.comparison ? { ...state, comparison: { ...state.comparison, alone } } : state));
    },

    /** Reads the two again when the project they are judged by changes or a run has left its copies, and lets go of them when the comparison ends by itself. */
    start(): () => void {
      let project = store.getState().document.project;
      const stopReading = watch(store, (state) => state.document.project, (current) => {
        if (current !== project) change({});
        project = current;
      });
      const stopKeeping = watch(store, (state) => state.comparison !== null, (isOpen) => { if (!isOpen) forget(); });
      const stopWaiting = watch(store, (state) => state.copiesWritten, () => {
        reader = null;
        if (wanted) void show(wanted.pair, wanted.mode, wanted.asked);
        else change({});
      });
      return () => {
        stopWaiting();
        stopReading();
        stopKeeping();
      };
    }
  };
}

/** Says which two it is, where they are not the ones that were there, and why the load case is another one than was asked for. */
function withNames(state: WorkspaceState, { left, right, otherCase }: ShownComparison): WorkspaceState {
  const before = state.comparison?.shown;
  const isSame = before?.left.name === left.name && before.right.name === right.name && before.otherCase === otherCase;
  return isSame ? state : withMessage(state, [`Comparing ${left.name} and ${right.name}.`, otherCase].filter(Boolean).join(" "));
}

function enter(state: WorkspaceState, read: ComparedPair & { shown: ShownComparison }): WorkspaceState {
  const { sheet: { tab }, viewer: { showDeformed, showElementEdges } } = state;
  return {
    ...patchSlice(patchSlice(withNames(state, read.shown), "sheet", { tab: matchesMedia(ONE_COLUMN_QUERY) ? "comparison" : null, isFolded: false }), "playback", { playing: false }),
    comparison: { ...read, alone: null, before: { tab, showDeformed, showElementEdges } }
  };
}

/** A control that was pressed can go with what it changed. The page may by then have put the focus on the one that took its place. */
function focusIfLost(selector: string): void {
  const pressed = document.activeElement;
  requestAnimationFrame(() => {
    const isLost = !pressed?.isConnected || [document.body, document.getElementById("workspace-main")].includes(document.activeElement as HTMLElement);
    if (isLost) document.querySelector<HTMLElement>(selector)?.focus();
  });
}

type CompareParts = typeof import("../components/compare/CompareParts");
let parts: CompareParts | null = null;
async function loadCompareParts(): Promise<void> {
  parts ??= await loadModule(() => import("../components/compare/CompareParts"));
}
/** There while something is compared. */
export const compareParts = (): CompareParts => parts!;

/** From side by side, and on a phone from the left one, the next to see is the right one. */
export const otherSide = (side: ComparedSideId | null): ComparedSideId => (side === "right" ? "left" : "right");

/** What can be done to a comparison, in the place of the commands of a result. */
export function comparisonCommands({ comparison: actions, viewer, exports }: Pick<Workspace, "comparison" | "viewer" | "exports">, { comparison, viewer: { showDeformed, showElementEdges } }: WorkspaceState): WorkspaceCommand[] {
  if (!comparison) return [];
  const { shown, alone } = comparison;
  const command = (item: Omit<WorkspaceCommand, "group">): WorkspaceCommand => ({ group: "Results", ...item });
  const place = shown.cases.findIndex((pair) => pair.left === shown.left.caseId);
  const caseBeside = (id: string, label: string, shortcut: string, step: number) => {
    const target = shown.cases[place + step];
    return command({ id, label, shortcut, unavailable: target ? undefined : "There is no other load case that both have", run: () => { if (target) actions.chooseCase(target); } });
  };
  return [
    ...shown.pictured.map(({ mode, label }) => command({ id: `show:${mode}`, label: `Show ${label.charAt(0).toLowerCase()}${label.slice(1)}`, shortcut: { stress: "1", displacement: "2" }[mode as string], run: () => actions.showQuantity(mode) })),
    ...(shown.cases.length > 1 ? [caseBeside("previous-case", "Previous load case", ",", -1), caseBeside("next-case", "Next load case", ".", 1)] : []),
    command({ id: "flip", label: `Show ${shown[otherSide(alone)].name} alone`, keywords: "flip one at a time", shortcut: "X", run: () => actions.showAlone(otherSide(alone)) }),
    ...(alone ? [command({ id: "side-by-side", label: "Show both side by side", run: () => actions.showAlone(null) })] : []),
    command({ id: "deformed", label: showDeformed ? "Hide the bent shape" : "Show the bent shape", keywords: "deformed deformation displacement", shortcut: "B", run: viewer.toggleDeformed }),
    command({ id: "result-mesh", label: showElementEdges ? "Hide the mesh on the result" : "Show the mesh on the result", keywords: "element edges wireframe", shortcut: "E", run: viewer.toggleElementEdges }),
    command({ id: "export-png", label: "Export picture of both (PNG)", keywords: "image screenshot", run: () => void exports.exportPng() }),
    command({ id: "compare", label: "Close the comparison", shortcut: "C", run: actions.close })
  ];
}
