import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { X } from "lucide-react";
import type { Study } from "@openfea/schema";
import { loadColumns } from "@openfea/study-core";
import { runRecordsOf } from "../../runHistory";
import { liveStatusMessage, solveOutcomeAnnouncement, statusForDisplay } from "../../state/statusText";
import { COMPARISON_TAB, openTable, sheetTabsFor } from "../../state/sheetTabs";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import { isSolverRunning, type SheetTab, type WorkspaceState } from "../../state/workspaceState";
import { OpenEditsContext } from "../panels/useOpenEdit";
import { SheetEdge } from "./SheetEdge";
import "../../styles/sheet.css";

const SheetContents = lazy(() => import("../sheet/SheetContents").then((module) => ({ default: module.SheetContents })));

const MIN_HEIGHT = 180;
const STARTING_HEIGHT = 320;
/** What the part keeps of the window, less on a very low one. Matches sheet.css. */
const viewHeight = () => Math.min(300, Math.max(120, window.innerHeight - 440));

type Count = { value: number; of: string } | null;

/** Shown behind the name of a tab. */
const COUNTS: Record<Exclude<SheetTab, "comparison">, (state: WorkspaceState, select: Workspace["select"]) => Count> = {
  loads_and_cases: (state, select) => {
    const study = select.study(state);
    const count = study ? loadColumns(study).length : 0;
    return count > 1 ? counted(count, "load case", "load cases") : null;
  },
  mesh_check: (state, select) => counted(select.meshCheck(state)?.record?.rungs.filter(({ status }) => status === "complete").length, "mesh", "meshes"),
  runs: ({ document: { project, activeStudyId } }) => counted(project && activeStudyId ? runRecordsOf(project, activeStudyId).length : 0, "run", "runs"),
  element_shapes: (state, select) => counted(select.study(state)?.meshSettings.summary?.qualityMetrics?.flagged.any, "poor element", "poor elements"),
  log: ({ messages }) => counted(messages.logs.length, "line", "lines")
};

function counted(value: number | undefined, one: string, many: string): Count {
  return value ? { value, of: value === 1 ? one : many } : null;
}

/** The row at the bottom: the tabs of the sheet, and what the workspace is doing. */
export function SheetRow({ study }: { study: Study | null }) {
  const workspace = useWorkspace();
  const openTab = useWorkspaceState((state) => state.sheet.tab);
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  return (
    <footer className="sheet-row" onKeyDown={(event) => closeOnEscape(event, openTab, workspace)}>
      <SheetTabs tabs={sheetTabsFor(study, isComparing)} openTab={openTab} />
      <WorkspaceStatus />
    </footer>
  );
}

function SheetTabs({ tabs, openTab, staysOpen = false }: { tabs: ReturnType<typeof sheetTabsFor>; openTab: SheetTab | null; staysOpen?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // On a phone not all of them fit.
  useEffect(() => {
    if (staysOpen) ref.current!.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [openTab, staysOpen]);
  return (
    <div ref={ref} className="sheet-tabs" role="group" aria-label="Tables">
      {tabs.map(({ id, label }) => <SheetTabButton key={id} id={id} label={label} open={openTab === id} staysOpen={staysOpen} />)}
    </div>
  );
}

function SheetTabButton({ id, label, open, staysOpen }: { id: SheetTab; label: string; open: boolean; staysOpen: boolean }) {
  const { openSheet, select } = useWorkspace();
  const shown = useWorkspaceState((state) => (id === "comparison" ? null : COUNTS[id](state, select)), shallowEqual);
  return (
    <button type="button" data-sheet-tab={id} {...(staysOpen ? { "aria-pressed": open } : { "aria-expanded": open, "aria-controls": open ? "table-sheet" : undefined })} title={shown ? `${label}: ${shown.value.toLocaleString()} ${shown.of}` : undefined} onClick={() => openSheet(open && !staysOpen ? null : id)}>
      {label}
      {shown ? <span className="count-pill">{shown.value.toLocaleString()}<span className="visually-hidden"> {shown.of}</span></span> : null}
    </button>
  );
}

/** Escape closes the sheet last, also from within it. On a phone it covers what is open in the panel, and goes first. A comparison is over whatever is open in it. */
function closeOnEscape(event: KeyboardEvent, tab: SheetTab | null, { store, comparison, selection, openSheet }: Workspace, onPhone = false): void {
  // An open help text closes first.
  if (event.key !== "Escape" || !tab || event.defaultPrevented || (event.target as Element).matches(".tooltip-trigger[aria-describedby]")) return;
  event.stopPropagation();
  if (store.getState().comparison) comparison.close();
  else if (onPhone || !selection.escape()) close(tab, openSheet);
}

/** The keyboard goes back to the tab, or to the bar of a phone, which has the tabs in the sheet. */
function close(tab: SheetTab, openSheet: Workspace["openSheet"]): void {
  document.querySelector<HTMLElement>(`.phone-bar [data-place="tables"], .sheet-row [data-sheet-tab="${tab}"]`)?.focus();
  openSheet(null);
}

/** One table over the row. It takes its height from the part, which stays in view. On a phone it stands in the place of the panel, under its tabs. */
export function TableSheet({ study, onPhone = false }: { study: Study | null; onPhone?: boolean }) {
  const workspace = useWorkspace();
  const { edits, openSheet } = workspace;
  const open = useWorkspaceState((state) => openTable(state, study));
  // An upright tablet can have made it lower than this frame allows.
  const height = Math.max(MIN_HEIGHT, useWorkspaceState((state) => state.sheet.height) ?? STARTING_HEIGHT);
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  // A comparison leaves the panel nothing to show there.
  const tab = open ?? (onPhone && isComparing ? COMPARISON_TAB : undefined);
  const ref = useRef<HTMLElement>(null);
  // Opened from anywhere but its own tab, the keyboard goes on in it.
  useEffect(() => {
    if (tab && !document.activeElement?.closest(".sheet-tabs, .sheet, .phone-bar")) ref.current?.focus();
  }, [tab]);
  const sheetEdits = useMemo((): typeof edits => ({ ...edits, register: (edit) => edits.register({ ...edit, inSheet: true }) }), [edits]);
  if (!tab) return null;
  return (
    <section ref={ref} className="sheet" id="table-sheet" aria-label={tab.label} tabIndex={-1} style={onPhone ? undefined : { "--sheet-h": `${height}px` } as CSSProperties} onKeyDown={(event) => closeOnEscape(event, tab.id, workspace, onPhone)}>
      {!onPhone ? (
        <>
          <WideSheetEdge sheet={ref} wanted={height} />
          <button className="icon-button sheet-close" type="button" aria-label={`Close ${tab.label.toLowerCase()}`} title="Close (Esc)" onClick={() => close(tab.id, openSheet)}><X size={16} aria-hidden="true" /></button>
        </>
      ) : tab === COMPARISON_TAB ? null : <SheetTabs tabs={sheetTabsFor(study, false)} openTab={tab.id} staysOpen />}
      <div className="sheet-body">
        <OpenEditsContext value={sheetEdits}>
          <Suspense fallback={null}><SheetContents tab={tab.id} study={study} /></Suspense>
        </OpenEditsContext>
      </div>
    </section>
  );
}

/** How high the sheet can be: what the answer and the part leave of the workspace. */
function useMaxHeight(sheet: RefObject<HTMLElement | null>): number {
  const [maxHeight, setMaxHeight] = useState(Infinity);
  useEffect(() => {
    const workspace = sheet.current!.parentElement!;
    const strip = workspace.querySelector(".answer-strip");
    const measure = () => setMaxHeight(Math.max(MIN_HEIGHT, workspace.clientHeight - (strip?.clientHeight ?? 0) - viewHeight()));
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [workspace, strip]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [sheet]);
  return maxHeight;
}

function WideSheetEdge({ sheet, wanted }: { sheet: RefObject<HTMLElement | null>; wanted: number }) {
  const max = useMaxHeight(sheet);
  return <SheetEdge height={Math.min(wanted, max)} min={MIN_HEIGHT} max={max} label="Height of the table" />;
}

export function WorkspaceStatus() {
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
