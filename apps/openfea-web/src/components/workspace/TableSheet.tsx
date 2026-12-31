import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { X } from "lucide-react";
import { isModeShapeResultSummary, isStructuralResultSummary, isThermalResultSummary, type Study } from "@openfea/schema";
import { loadColumns } from "@openfea/study-core";
import { realLoadSteps } from "../../resultAssessment";
import { runRecordsOf } from "../../runHistory";
import { liveStatus, solveOutcomeAnnouncement, statusForDisplay } from "../../state/statusText";
import { COMPARISON_TAB, openTable, sheetTabsFor } from "../../state/sheetTabs";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import { isSolverRunning, type SheetTab, type WorkspaceState } from "../../state/workspaceState";
import { lazyPart } from "../LazyPart";
import { OpenEditsContext } from "../panels/useOpenEdit";
import { SheetEdge, useTypedFieldInSight } from "./SheetEdge";
import { TABLE_ICONS } from "./tableIcons";
import "../../styles/sheet.css";
import { loadModule } from "../../lib/loadModule";

const loadSheetContents = () => loadModule(() => import("../sheet/SheetContents")).then((module) => module.SheetContents);
const SheetContents = lazyPart(loadSheetContents, (retry) => (
  <div className="sheet-empty" role="alert">
    <p>This table could not be loaded. The part and its results are still here.</p>
    <button className="secondary" type="button" onClick={retry}>Try again</button>
  </div>
));

const MIN_HEIGHT = 180;
const STARTING_HEIGHT = 320;
/** What the part keeps of the window, less on a very low one. Matches sheet.css. */
const viewHeight = () => Math.min(300, Math.max(120, window.innerHeight - 440));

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

/** How much a table has in it, in words. */
export function tableCount(tab: SheetTab, state: WorkspaceState, select: Workspace["select"]): string | undefined {
  const count = tab === "comparison" ? null : COUNTS[tab](state, select);
  return count ? `${count.value.toLocaleString()} ${count.of}` : undefined;
}

/** The row at the bottom of a project without a study: the tabs of the sheet, and what the workspace is doing. */
export function SheetRow({ study }: { study: Study | null }) {
  const workspace = useWorkspace();
  const openTab = useWorkspaceState((state) => openTable(state, study, workspace.select)?.id ?? null);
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
  const Icon = TABLE_ICONS[id];
  const shown = useWorkspaceState((state) => (id === "comparison" ? null : COUNTS[id](state, select)), shallowEqual);
  return (
    <button type="button" data-sheet-tab={id} {...(staysOpen ? { "aria-pressed": open } : { "aria-expanded": open, "aria-controls": open ? "table-sheet" : undefined })} title={shown ? `${label}: ${shown.value.toLocaleString()} ${shown.of}` : undefined} onClick={() => openSheet(open && !staysOpen ? null : id)}>
      <Icon size={15} aria-hidden="true" />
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

/** The keyboard goes back to the tab, or where the tabs are in the sheet to what led there. */
function close(tab: SheetTab, openSheet: Workspace["openSheet"]): void {
  const opener = document.querySelector<HTMLElement>(`.phone-bar [data-place="tables"], .sheet-row [data-sheet-tab="${tab}"], .settings-tables`);
  opener?.focus();
  openSheet(null);
  // The setup, which made room for the table, is only there again after it.
  if (!opener) requestAnimationFrame(() => (document.querySelector<HTMLElement>(".settings-tables") ?? document.querySelector<HTMLElement>(".settings-open"))?.focus());
}

/** One table under the part, or over the row of tabs. It takes its height from the part, which stays in view. On a phone it stands in the place of the panel. */
export function TableSheet({ study, onPhone = false, hasTabs = onPhone }: { study: Study | null; onPhone?: boolean; /** Where no row has them. */ hasTabs?: boolean }) {
  const workspace = useWorkspace();
  const { edits, openSheet } = workspace;
  const open = useWorkspaceState((state) => openTable(state, study, workspace.select));
  const { height, isChosen } = useWorkspaceState((state) => state.sheet);
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  // A comparison leaves the panel nothing to show there.
  const tab = open ?? (onPhone && isComparing ? COMPARISON_TAB : undefined);
  const openId = tab?.id;
  // An upright tablet can have made it lower than this frame allows.
  const wanted = Math.max(MIN_HEIGHT, height ?? STARTING_HEIGHT);
  const ref = useRef<HTMLElement>(null);
  // Opened from anywhere but its own tab, the keyboard goes on in it. One that opened by itself takes no keyboard.
  useEffect(() => {
    if (openId && isChosen && !document.activeElement?.closest(".sheet-tabs, .sheet, .phone-bar")) ref.current?.focus();
  }, [openId, isChosen]);
  // A run can open a table by itself, so its file is asked for ahead.
  const isRunning = useWorkspaceState(isSolverRunning);
  useEffect(() => { if (isRunning) void loadSheetContents().catch(() => undefined); }, [isRunning]);
  const sheetEdits = useMemo((): typeof edits => ({ ...edits, register: (edit) => edits.register({ ...edit, inSheet: true }) }), [edits]);
  if (!tab) return null;
  return (
    <section ref={ref} className="sheet" id="table-sheet" data-fits={!isChosen && !onPhone ? true : undefined} aria-label={tab.label} tabIndex={-1} style={onPhone ? undefined : { "--sheet-h": `${wanted}px` } as CSSProperties} onKeyDown={(event) => closeOnEscape(event, tab.id, workspace, onPhone)}>
      {!onPhone ? (
        <>
          <WideSheetEdge sheet={ref} wanted={isChosen ? wanted : null} />
          <button className="icon-button sheet-close" type="button" aria-label={`Close ${tab.label.toLowerCase()}`} title="Close (Esc)" onClick={() => close(tab.id, openSheet)}><X size={16} aria-hidden="true" /></button>
        </>
      ) : null}
      {!hasTabs || (onPhone && tab === COMPARISON_TAB) ? null : <SheetTabs tabs={sheetTabsFor(study, isComparing && !onPhone)} openTab={tab.id} staysOpen />}
      <div className="sheet-body">
        <OpenEditsContext value={sheetEdits}>
          <SheetContents key={tab.id} tab={tab.id} study={study} />
        </OpenEditsContext>
      </div>
    </section>
  );
}

/** How high the sheet is, and can be: what the part leaves of the workspace, and the answer where it does not lie over the part. */
function useHeights(sheet: RefObject<HTMLElement | null>): { own: number; most: number } {
  const [heights, setHeights] = useState({ own: 0, most: Infinity });
  useEffect(() => {
    const workspace = sheet.current!.parentElement!;
    const strip = workspace.querySelector(":scope > .answer-strip");
    const measure = () => setHeights({ own: sheet.current!.offsetHeight, most: Math.max(MIN_HEIGHT, workspace.clientHeight - (strip?.clientHeight ?? 0) - viewHeight()) });
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [workspace, strip, sheet.current]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [sheet]);
  return heights;
}

/** `wanted` is null while the sheet is as high as what is in it. */
function WideSheetEdge({ sheet, wanted }: { sheet: RefObject<HTMLElement | null>; wanted: number | null }) {
  const { own, most } = useHeights(sheet);
  useTypedFieldInSight();
  return <SheetEdge height={Math.min(wanted ?? own, most)} min={MIN_HEIGHT} max={most} label="Height of the table" />;
}

export function WorkspaceStatus() {
  const { select } = useWorkspace();
  const status = useWorkspaceState((state) => state.messages.status);
  const solverStatus = useWorkspaceState((state) => solverStatusOf(state, select));
  const word = statusForDisplay(status, solverStatus);
  // The outcome of a run is read out before the message that was current when it ended.
  // Derived while rendering, so that the bare message is never announced first.
  const [trackedSolverStatus, setTrackedSolverStatus] = useState(solverStatus);
  const [solveOutcome, setSolveOutcome] = useState<{ text: string; status: string } | null>(null);
  if (trackedSolverStatus !== solverStatus) {
    setTrackedSolverStatus(solverStatus);
    const text = solveOutcomeAnnouncement(trackedSolverStatus, solverStatus);
    setSolveOutcome(text ? { text, status } : null);
  }
  const { outcome, message } = liveStatus(status, solverStatus, solveOutcome);
  return (
    <div className="sheet-status" role="group" aria-label="Status">
      <span className={`status-state ${toneOf(word, solverStatus)}`}><i /><span className="status-state-label">{word}</span></span>
      {/* A polite live region. During a solve it holds one line instead of reading every tick. */}
      <span className="status-message" role="status" aria-live="polite" aria-atomic="true" title={message || undefined}>{outcome && <span className="visually-hidden">{outcome} </span>}{message}</span>
    </div>
  );
}

function toneOf(word: string, solverStatus: string): string {
  if (solverStatus === "Running" || solverStatus === "Meshing") return "running";
  if (word === "Run failed") return "error";
  return word === "Needs attention" || word === "Results outdated" ? "warning" : "ready";
}

function solverStatusOf(state: WorkspaceState, select: Workspace["select"]): string {
  if (isSolverRunning(state)) return "Running";
  if (state.mesh.active) return "Meshing";
  if (select.runError(state)) return "Error";
  if (select.resultsOutdatedBy(state)) return "Outdated";
  return select.resultDisplayEligible(state) ? "Complete" : "Idle";
}
