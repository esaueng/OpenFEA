import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { X } from "lucide-react";
import { isModeShapeResultSummary, isStructuralResultSummary, isThermalResultSummary, type Study } from "@openfea/schema";
import { loadColumns } from "@openfea/study-core";
import { ONE_COLUMN_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { realLoadSteps } from "../../resultAssessment";
import { runRecordsOf } from "../../runHistory";
import { liveStatusMessage, solveOutcomeAnnouncement, statusForDisplay } from "../../state/statusText";
import { analysisTabsOf, sheetTabsFor } from "../../state/sheetTabs";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import { isSolverRunning, type SheetTab, type WorkspaceState } from "../../state/workspaceState";
import { OpenEditsContext } from "../panels/useOpenEdit";
import "../../styles/sheet.css";

const SheetContents = lazy(() => import("../sheet/SheetContents").then((module) => ({ default: module.SheetContents })));

const MIN_HEIGHT = 180;
/** What the part keeps of the window, less on a very low one. Matches sheet.css. */
const viewHeight = () => Math.min(300, Math.max(120, window.innerHeight - 400));

type Count = { value: number; of: string } | null;

/** Shown behind the name of a tab. */
const COUNTS: Record<Exclude<SheetTab, "comparison">, (state: WorkspaceState, select: Workspace["select"]) => Count> = {
  analysis: (state, select) => {
    const summary = select.figuresAreUnreal(state) ? null : select.resultData(state)?.summary;
    if (!summary || isThermalResultSummary(summary)) return null;
    if (isModeShapeResultSummary(summary)) return counted(summary.modes.length, "shape", "shapes");
    if (summary.frequencyResponse) return counted(summary.frequencyResponse.modeFrequenciesHz.length, "natural frequency", "natural frequencies");
    const positions = select.resultPositions(state);
    return positions ? counted(positions.frameIndexes.length, "moment", "moments") : summary.nonlinear?.contacts ? counted(summary.nonlinear.contacts.length, "contact", "contacts") : null;
  },
  load_steps: (state, select) => {
    const summary = select.resultData(state)?.summary;
    return counted(summary && isStructuralResultSummary(summary) ? realLoadSteps(summary).length : 0, "load step", "load steps");
  },
  loads_and_cases: (state, select) => {
    const study = select.study(state);
    const count = study ? loadColumns(study).length : 0;
    return count > 1 ? counted(count, "load case", "load cases") : null;
  },
  mesh_check: (state, select) => counted(select.comparesTwoMeshes(state) ? 0 : select.meshCheck(state)?.record?.rungs.filter(({ status }) => status === "complete").length, "mesh", "meshes"),
  runs: ({ document: { project, activeStudyId } }) => counted(project && activeStudyId ? runRecordsOf(project, activeStudyId).length : 0, "run", "runs"),
  element_shapes: (state, select) => counted(select.study(state)?.meshSettings.summary?.qualityMetrics?.flagged.any, "poor element", "poor elements"),
  log: ({ messages }) => counted(messages.logs.length, "line", "lines")
};

function counted(value: number | undefined, one: string, many: string): Count {
  return value ? { value, of: value === 1 ? one : many } : null;
}

/** The open table. That of an analysis goes over to the next study that has one. One that opened by itself waits for the first result there. */
const openTableOf = (select: Workspace["select"]) => (state: WorkspaceState): SheetTab | null => {
  const { tab, isChosen } = state.sheet;
  if (tab !== "analysis" && tab !== "load_steps") return tab;
  if (!isChosen && !select.resultData(state)) return null;
  const study = select.study(state);
  const own = study ? analysisTabsOf(study) : [];
  return (own.find(({ id }) => id === tab) ?? own[0])?.id ?? null;
};

/** The row at the bottom: the tabs of the sheet, and what the workspace is doing. */
export function SheetRow({ study }: { study: Study | null }) {
  const workspace = useWorkspace();
  const openTab = useWorkspaceState(openTableOf(workspace.select));
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  return (
    <footer className="sheet-row" onKeyDown={(event) => closeOnEscape(event, openTab, workspace)}>
      <div className="sheet-tabs" role="group" aria-label="Tables">
        {sheetTabsFor(study, isComparing).map(({ id, label }) => <SheetTabButton key={id} id={id} label={label} open={openTab === id} />)}
      </div>
      <WorkspaceStatus />
    </footer>
  );
}

function SheetTabButton({ id, label, open }: { id: SheetTab; label: string; open: boolean }) {
  const { openSheet, select } = useWorkspace();
  const shown = useWorkspaceState((state) => (id === "comparison" ? null : COUNTS[id](state, select)), shallowEqual);
  return (
    <button type="button" data-sheet-tab={id} aria-expanded={open} aria-controls={open ? "table-sheet" : undefined} title={shown ? `${label}: ${shown.value.toLocaleString()} ${shown.of}` : undefined} onClick={() => openSheet(open ? null : id)}>
      {label}
      {shown ? <span className="count-pill">{shown.value.toLocaleString()}<span className="visually-hidden"> {shown.of}</span></span> : null}
    </button>
  );
}

/** Escape closes the sheet last, also from within it. A comparison is over whatever is open in it. */
function closeOnEscape(event: KeyboardEvent, tab: SheetTab | null, { store, comparison, selection, openSheet }: Workspace): void {
  // An open help text closes first.
  if (event.key !== "Escape" || !tab || event.defaultPrevented || (event.target as Element).matches(".tooltip-trigger[aria-describedby]")) return;
  event.stopPropagation();
  if (store.getState().comparison) comparison.close();
  else if (!selection.escape()) close(tab, openSheet);
}

/** The keyboard goes back to the tab. */
function close(tab: SheetTab, openSheet: Workspace["openSheet"]): void {
  document.querySelector<HTMLElement>(`[data-sheet-tab="${tab}"]`)?.focus();
  openSheet(null);
}

/** One table over the row. It takes its height from the part, which stays in view. */
export function TableSheet({ study }: { study: Study | null }) {
  const workspace = useWorkspace();
  const { edits, openSheet } = workspace;
  const openTab = useWorkspaceState(openTableOf(workspace.select));
  const { height, isChosen } = useWorkspaceState((state) => state.sheet);
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  const tab = sheetTabsFor(study, isComparing).find(({ id }) => id === openTab);
  const openId = tab?.id;
  useCloseForPanel();
  const ref = useRef<HTMLElement>(null);
  // Opened from anywhere but its own tab, the keyboard goes on in it. One that opened by itself takes no keyboard.
  useEffect(() => {
    if (openId && isChosen && !document.activeElement?.closest(".sheet-tabs, .sheet")) ref.current?.focus();
  }, [openId, isChosen]);
  const sheetEdits = useMemo((): typeof edits => ({ ...edits, register: (edit) => edits.register({ ...edit, inSheet: true }) }), [edits]);
  if (!tab) return null;
  return (
    <section ref={ref} className="sheet" id="table-sheet" data-fits={!isChosen || undefined} aria-label={tab.label} tabIndex={-1} style={{ "--sheet-h": `${height}px` } as CSSProperties} onKeyDown={(event) => closeOnEscape(event, tab.id, workspace)}>
      <SheetEdge sheet={ref} height={isChosen ? height : null} />
      <button className="icon-button sheet-close" type="button" aria-label={`Close ${tab.label.toLowerCase()}`} title="Close (Esc)" onClick={() => close(tab.id, openSheet)}><X size={16} aria-hidden="true" /></button>
      <div className="sheet-body">
        <OpenEditsContext value={sheetEdits}>
          <Suspense fallback={null}><SheetContents tab={tab.id} study={study} /></Suspense>
        </OpenEditsContext>
      </div>
    </section>
  );
}

/** Where the sheet is in the place of the panel, whatever opens in the panel takes that place back. */
function useCloseForPanel(): void {
  const { openSheet } = useWorkspace();
  const oneColumn = useMediaQuery(ONE_COLUMN_QUERY);
  const place = useWorkspaceState(({ navigation: { activeStep, openEntry } }) => `${activeStep} ${openEntry?.id ?? ""}`);
  const placeBefore = useRef(place);
  useEffect(() => {
    if (placeBefore.current === place) return;
    placeBefore.current = place;
    if (oneColumn) openSheet(null);
  }, [oneColumn, openSheet, place]);
}

/** How high the sheet is, and can be: what the answer and the part leave of the workspace. */
function useHeights(sheet: RefObject<HTMLElement | null>): { own: number; most: number } {
  const [heights, setHeights] = useState({ own: 0, most: Infinity });
  useEffect(() => {
    const workspace = sheet.current!.parentElement!;
    const strip = workspace.querySelector(".answer-strip");
    const measure = () => setHeights({ own: sheet.current!.offsetHeight, most: Math.max(MIN_HEIGHT, workspace.clientHeight - (strip?.clientHeight ?? 0) - viewHeight()) });
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [workspace, strip, sheet.current]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [sheet]);
  return heights;
}

/** `height` is null while the sheet is as high as what is in it. */
function SheetEdge({ sheet, height: wanted }: { sheet: RefObject<HTMLElement | null>; height: number | null }) {
  const { resizeSheet } = useWorkspace();
  const drag = useRef<{ y: number; height: number } | null>(null);
  const { own, most: maxHeight } = useHeights(sheet);
  const height = Math.min(wanted ?? own, maxHeight);
  const resize = (next: number) => resizeSheet(Math.min(maxHeight, Math.max(MIN_HEIGHT, next)));

  function resizeByKey(event: KeyboardEvent): void {
    const next = { ArrowUp: height + 24, ArrowDown: height - 24, Home: MIN_HEIGHT, End: maxHeight }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    resize(next);
  }

  function stop(event: PointerEvent): void {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return (
    <div
      className="sheet-edge"
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-label="Height of the table"
      aria-valuenow={height}
      aria-valuemin={MIN_HEIGHT}
      aria-valuemax={Number.isFinite(maxHeight) ? maxHeight : undefined}
      title="Drag, or use the arrow keys"
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.focus();
        drag.current = { y: event.clientY, height };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={({ clientY }) => { if (drag.current) resize(drag.current.height + drag.current.y - clientY); }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={resizeByKey}
    />
  );
}

function WorkspaceStatus() {
  const { select } = useWorkspace();
  const status = useWorkspaceState((state) => state.messages.status);
  const solverStatus = useWorkspaceState((state) => solverStatusOf(state, select));
  const word = statusForDisplay(status, solverStatus);
  // The outcome of a run is put before the message that was current when it ended,
  // until a newer one replaces it. Derived while rendering, so that the bare message
  // is never announced first.
  const [trackedSolverStatus, setTrackedSolverStatus] = useState(solverStatus);
  const [solveOutcome, setSolveOutcome] = useState<{ text: string; status: string } | null>(null);
  if (trackedSolverStatus !== solverStatus) {
    setTrackedSolverStatus(solverStatus);
    const text = solveOutcomeAnnouncement(trackedSolverStatus, solverStatus);
    setSolveOutcome(text ? { text, status } : null);
  }
  const message = liveStatusMessage(status, solverStatus, solveOutcome);
  return (
    <div className="sheet-status" role="group" aria-label="Status">
      <span className={`status-state ${toneOf(word, solverStatus)}`}><i /><span className="status-state-label">{word}</span></span>
      {/* A polite live region. During a solve it holds one line instead of reading every tick. */}
      <span className="status-message" role="status" aria-live="polite" aria-atomic="true" title={message || undefined}>{message}</span>
    </div>
  );
}

function toneOf(word: string, solverStatus: string): string {
  if (solverStatus === "Running" || solverStatus === "Meshing") return "running";
  if (word === "Solve failed") return "error";
  return word === "Needs attention" || word === "Results outdated" ? "warning" : "ready";
}

function solverStatusOf(state: WorkspaceState, select: Workspace["select"]): string {
  if (isSolverRunning(state)) return "Running";
  if (state.mesh.active) return "Meshing";
  if (select.runError(state)) return "Error";
  if (select.resultsOutdatedBy(state)) return "Outdated";
  return select.resultDisplayEligible(state) ? "Complete" : "Idle";
}
