import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type SyntheticEvent } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, X } from "lucide-react";
import type { NumberLimits } from "@openfea/study-core";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { formatDeformationFactor, isDeformationFactor, type DeformationScaleMode } from "../../resultDeformation";
import { PREVIEW_GEOMETRY_WARNING } from "../../resultProvenance";
import { compareParts, offeredCases, offeredPair } from "../../state/comparison";
import { REPORT_CAPTURE_BUSY_TITLE, type ResultCase } from "../../state/resultView";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import type { WorkspaceState } from "../../state/workspaceState";
import { rangeProgressPercent } from "../panels/results/ResultPanelParts";
import { SettingNumberField } from "../panels/solver/SettingNumberField";
import { MenuButton, type PopupMenuItem } from "../ui/PopupMenu";
import "../../styles/results.css";

/** The bar over the part of a study with a result. It says what the colors show, for which load case and how. */
export function ResultBar() {
  const { select } = useWorkspace();
  const hasResult = useWorkspaceState((state) => select.resultFields(state).length > 0);
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  if (!isComparing) return hasResult ? <ResultControls /> : null;
  const { CompareBar } = compareParts();
  return <CompareBar />;
}

/** What gives way in a narrow bar, one step after the other. From the last one on, each step takes a load case out of the bar. */
const SHORT_NAMES = 1;
const TWO_FIGURES = 2;
const NO_FIGURES = 3;
const VIEW_MENU = 4;

function ResultControls() {
  const workspace = useWorkspace();
  const { runs, viewer, comparison } = workspace;
  const { quantities, cases, activeCaseId, unsolvedCase, bentShape, drawnFactor, resultMode, stressComponent, showDeformed, showElementEdges, viewMode, busy, singleKeys, compareWith, cannotCompare } = useWorkspaceState(useMemo(() => barData(workspace), [workspace]), shallowEqual);
  const [scaleOpen, setScaleOpen] = useState(false);

  const quantity = quantities.find((item) => item.resultMode === resultMode && (item.stressComponent ?? stressComponent) === stressComponent) ?? quantities[0];
  const colored = viewMode === "results";
  const shown = colored && quantity ? quantity.label : viewMode === "mesh" ? "Mesh" : "Part";
  const activeCase = unsolvedCase === undefined ? cases.find(({ id }) => id === activeCaseId) ?? cases[0] : undefined;
  const bent = bentShape === "available" && showDeformed;
  const scaleLabel = drawnFactor === null ? "Scale" : `× ${formatDeformationFactor(drawnFactor)}`;
  const lastStep = VIEW_MENU + Math.max(0, cases.length - 1);
  const { ref, step, keepFocus } = useFittingStep(lastStep, JSON.stringify([shown, cases, activeCaseId, unsolvedCase, bent && scaleLabel, compareWith]));
  const { inBar, inMenu } = placedCases(cases, activeCase, cases.length - Math.max(0, step - VIEW_MENU));
  // The scale of the bent shape can outlast the button that opened it.
  useEffect(() => { if (!scaleOpen) keepFocus.restore(); }, [keepFocus, scaleOpen]);

  const compareCase = (id: string) => {
    const { document: { activeStudyId: studyId }, results } = workspace.store.getState();
    const { runId } = results[studyId!]!;
    comparison.open({ left: { studyId: studyId!, runId, caseId: activeCaseId }, right: { studyId: studyId!, runId, caseId: id } });
  };
  const showCase = (id: string) => {
    viewer.setPlainView(null);
    void runs.showVariant(id);
  };
  const key = (letter: string) => (singleKeys ? letter : undefined);
  const titled = (title: string, letter: string) => (singleKeys ? `${title} (${letter})` : title);
  const figures = (item: ResultCase) => [step < TWO_FIGURES || (step < NO_FIGURES && (item === activeCase || item.worst)) ? item.safetyFactor : null, item.worst ? "worst" : null].filter(Boolean).join(" ");

  const shownItems = (): PopupMenuItem[] => [
    ...quantities.map((item): PopupMenuItem => ({
      id: item.id,
      label: item.label,
      detail: item.detail,
      role: "menuitemradio",
      checked: colored && item === quantity,
      shortcut: item.shortcut && key(item.shortcut),
      run: () => viewer.showQuantity(item)
    })),
    { id: "part", label: "Part", detail: "Without its result", role: "menuitemradio", checked: viewMode === "model", run: () => viewer.setPlainView("model") },
    { id: "mesh", label: "Mesh", detail: "Without its result", role: "menuitemradio", checked: viewMode === "mesh", run: () => viewer.setPlainView("mesh") }
  ];
  const caseItems = () => inMenu.map((item): PopupMenuItem => ({
    id: item.id,
    label: item.name,
    detail: caseWords(item) || undefined,
    role: "menuitemradio",
    checked: item === activeCase,
    run: () => showCase(item.id)
  })).concat(otherCaseItem());
  // A phone has no Ctrl-click, and in the menu there is no case to press long.
  const otherCaseItem = (): PopupMenuItem[] => {
    const state = workspace.store.getState();
    const pair = colored && !cannotCompare ? offeredCases(state, workspace.select.answer(state)?.cases) : null;
    return pair ? [{ id: "compare", label: `Compare with ${pair.otherName}`, detail: "Both side by side", run: () => comparison.open(pair) }] : [];
  };
  const viewItems = (): PopupMenuItem[] => [
    ...(bentShape ? [{ id: "bent", label: "Bent shape", role: "menuitemcheckbox", checked: bent, shortcut: key("B"), unavailable: bentShape === "blocked" ? PREVIEW_GEOMETRY_WARNING : undefined, run: viewer.toggleDeformed } as const] : []),
    ...(bent ? [{ id: "scale", label: "Scale of the bent shape", detail: scaleLabel, run: () => setScaleOpen(true) }] : []),
    { id: "mesh", label: "Mesh", role: "menuitemcheckbox", checked: showElementEdges, shortcut: key("E"), run: viewer.toggleElementEdges },
    { id: "compare", label: "Compare", detail: compareWith && `With ${compareWith}`, shortcut: key("C"), unavailable: cannotCompare, run: () => comparison.open() }
  ];
  const caseMenu = () => {
    // Without a tab beside it, the button stands for the shown case. With one, the worst has a tab too.
    const alone = !inBar.length;
    const note = !alone ? null : activeCase ? worstNote(cases, activeCase) : "not solved";
    const name = activeCase?.name ?? unsolvedCase!;
    const label = alone ? [`Load case: ${name}`, note, activeCase?.missed && "misses the goal"].filter(Boolean).join(", ") : `${inMenu.length} more load cases`;
    return (
      <MenuButton className="result-bar-menu" label={label} menuLabel="Load case" items={caseItems} disabled={busy}>
        {alone && activeCase?.missed ? <X className="missed" size={13} aria-hidden="true" /> : null}
        {alone ? <CaseName name={name} /> : <span>+{inMenu.length}</span>}
        {note ? <small>{note}</small> : null}
        <ChevronDown size={14} aria-hidden="true" />
      </MenuButton>
    );
  };

  return (
    <>
      <div className={["result-bar", step >= SHORT_NAMES ? "short" : "", step === lastStep ? "tight" : ""].filter(Boolean).join(" ")} ref={ref} role="group" aria-label="What the part shows" aria-busy={busy || undefined} title={busy ? REPORT_CAPTURE_BUSY_TITLE : undefined} onFocus={keepFocus.remember} onClickCapture={keepFocus.remember} onBlur={keepFocus.forget}>
        <MenuButton className="result-bar-menu" label={`Colors show: ${shown}`} menuLabel="Colors show" items={shownItems} disabled={busy}>
          <span>{shown}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </MenuButton>
        {cases.length ? (
          <div className="result-bar-cases" role="group" aria-label="Load case">
            {inBar.map((item) => {
              const words = [item.name, caseWords(item)].filter(Boolean).join(": ");
              return (
                <button key={item.id} className={item.missed ? "missed" : undefined} type="button" aria-pressed={item === activeCase} aria-label={words} title={item === activeCase ? words : `${words}. Ctrl-click compares it with the shown case`} disabled={busy} onClick={(event) => ((event.ctrlKey || event.metaKey) && item !== activeCase ? compareCase(item.id) : showCase(item.id))} onContextMenu={(event) => {
                  // A long press, and Ctrl-click on a Mac.
                  if (item === activeCase) return;
                  event.preventDefault();
                  compareCase(item.id);
                }}>
                  {item.missed ? <X size={13} aria-hidden="true" /> : null}
                  <CaseName name={item.name} />
                  {figures(item) ? <small>{figures(item)}</small> : null}
                </button>
              );
            })}
            {inMenu.length ? caseMenu() : null}
          </div>
        ) : null}
        {colored ? <div className="result-bar-end" role="group" aria-label="How the part is drawn">
          {step >= VIEW_MENU ? (
            <MenuButton className="result-bar-menu" label="View: bent shape, mesh, compare" menuLabel="View" items={viewItems} disabled={busy}>
              <span>View</span>
              <ChevronDown size={14} aria-hidden="true" />
            </MenuButton>
          ) : (
            <>
              {/* Room for the scale, so that Bent does not fold the switches away when it is pressed. */}
              {bentShape === "available" && !bent ? <span className="result-bar-room" /> : null}
              {bentShape ? <button type="button" aria-pressed={bent} aria-keyshortcuts={key("B")} title={bentShape === "blocked" ? PREVIEW_GEOMETRY_WARNING : titled("Draw the part as it moves", "B")} disabled={busy || bentShape === "blocked"} onClick={viewer.toggleDeformed}>Bent</button> : null}
              {bent ? (
                <button type="button" className="result-bar-menu" aria-label={`Scale of the bent shape: ${scaleLabel}`} aria-haspopup="dialog" aria-expanded={scaleOpen} title="Scale of the bent shape" disabled={busy} onClick={() => setScaleOpen(true)}>
                  <span>{scaleLabel}</span>
                  <ChevronDown size={14} aria-hidden="true" />
                </button>
              ) : null}
              <button type="button" aria-pressed={showElementEdges} aria-keyshortcuts={key("E")} title={titled("Draw the edges of the elements over the colors", "E")} disabled={busy} onClick={viewer.toggleElementEdges}>Mesh</button>
              <button type="button" aria-disabled={cannotCompare ? true : undefined} aria-keyshortcuts={key("C")} title={cannotCompare ?? titled("Two runs or load cases side by side", "C")} disabled={busy} onClick={() => comparison.open()}>{compareWith && step < SHORT_NAMES ? `Compare with ${compareWith}` : "Compare"}</button>
            </>
          )}
        </div> : null}
      </div>
      {scaleOpen && bent ? <BentScale onClose={() => setScaleOpen(false)} /> : null}
    </>
  );
}

function barData({ select }: Workspace) {
  return (state: WorkspaceState) => ({
    ...compareOffer(state, select),
    quantities: select.quantities(state),
    cases: select.cases(state),
    activeCaseId: select.resultData(state)?.activeVariantId,
    /** Its loads stand on the plain part, since the last run has no result for it. */
    unsolvedCase: state.viewer.shownCaseId === null ? undefined : select.shownCase(state)?.name,
    bentShape: select.bentShape(state),
    viewMode: select.viewMode(state),
    busy: state.exports.capturing,
    singleKeys: state.preferences.singleKeyShortcuts,
    drawnFactor: drawnFactorOf(state, select),
    resultMode: state.viewer.resultMode,
    stressComponent: state.viewer.stressComponent,
    showDeformed: state.viewer.showDeformed,
    showElementEdges: state.viewer.showElementEdges
  });
}

function compareOffer(state: WorkspaceState, select: Workspace["select"]): { compareWith?: string; cannotCompare?: string } {
  const offered = offeredPair(state, select.answer(state)?.cases);
  return "otherName" in offered ? { compareWith: offered.otherName } : { cannotCompare: offered.unavailable };
}

/** What the bent shape is multiplied by; null while it is not known. */
function drawnFactorOf(state: WorkspaceState, select: Workspace["select"]): number | null {
  const { deformationScaleMode: mode, stressExaggeration } = state.viewer;
  if (select.showsModes(state)) return stressExaggeration;
  if (mode === "fit") return select.automaticDeformationFactor(state);
  return mode === "true_scale" ? 1 : mode.factor;
}

function caseWords({ safetyFactor, worst, missed }: ResultCase): string {
  return [safetyFactor && `Safety factor ${safetyFactor}`, worst && "the worst", missed && "misses the goal"].filter(Boolean).join(", ");
}

function worstNote(cases: readonly ResultCase[], { worst }: ResultCase): string | null {
  if (worst) return "the worst";
  return cases.some((item) => item.worst) ? "not the worst" : null;
}

/** Names of cases often differ only at their end, so what does not fit is left out before it. */
function CaseName({ name }: { name: string }) {
  const end = name.match(/\s.{1,12}$/)?.[0] ?? name.slice(-6);
  return <span className="result-bar-case"><span>{name.slice(0, -end.length)}</span><span>{end}</span></span>;
}

/** The shown case and the worst one stand in the bar before the others. With room for one, all are in the menu. */
function placedCases(cases: readonly ResultCase[], active: ResultCase | undefined, room: number): { inBar: readonly ResultCase[]; inMenu: readonly ResultCase[] } {
  if (room >= cases.length) return { inBar: cases, inMenu: [] };
  if (room < 2) return { inBar: [], inMenu: cases };
  const rank = (item: ResultCase) => (item === active ? 0 : item.worst ? 1 : item.missed ? 2 : 3);
  const first = new Set([...cases].sort((left, right) => rank(left) - rank(right)).slice(0, room));
  return { inBar: cases.filter((item) => first.has(item)), inMenu: cases.filter((item) => !first.has(item)) };
}

/** How many steps the bar has to give way, found by trying one after the other before it is painted. */
export function useFittingStep(last: number, content: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ content, step: 0 });
  const [keepFocus] = useState(focusKeeper);
  const step = fit.content === content ? Math.min(fit.step, last) : 0;
  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => flushSync(() => setFit((current) => ({ ...current, step: 0 }))));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const bar = ref.current!;
    if (step < last && bar.scrollWidth > bar.clientWidth) setFit({ content, step: step + 1 });
    else keepFocus.restore();
  }, [fit, step, last, content, keepFocus]);
  return { ref, step, keepFocus };
}

/** Each fitting makes tabs and switches anew, or moves them into a menu. The focus then stays in the group it was in. */
function focusKeeper() {
  let place: { control: Element; group: HTMLElement | null } | null = null;
  return {
    /** Of a click too: not every browser focuses the button it presses. */
    remember({ currentTarget, target }: SyntheticEvent): void {
      // A menu is a child of its button for React, but not in the page.
      if (target instanceof Element && currentTarget.contains(target)) place = { control: target, group: target.closest<HTMLElement>(".result-bar-cases, .result-bar-end") };
    },
    forget({ currentTarget, target, relatedTarget }: FocusEvent): void {
      if (!relatedTarget && currentTarget.contains(target)) place = null;
    },
    restore(): void {
      if (!place || place.control.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
      const { group } = place;
      (group?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? group?.querySelector("button"))?.focus();
    }
  };
}

const FACTOR_LIMITS: NumberLimits = { lower: { value: 0, exclusive: true, because: "The view keeps the last valid factor." } };

/** Used until the run's own automatic factor is known. */
const STARTING_FACTOR = 10;

function BentScale({ onClose }: { onClose: () => void }) {
  const { select } = useWorkspace();
  const modeShape = useWorkspaceState(select.showsModes);
  const ref = useFocusTrap<HTMLDivElement>(true, onClose);
  return (
    <>
      <div className="popup-menu-backdrop" aria-hidden="true" onMouseDown={onClose} />
      <div ref={ref} className="bent-scale" role="dialog" aria-label="Scale of the bent shape">
        {modeShape ? <ModeShapeAmplitude /> : <DeformationScale />}
      </div>
    </>
  );
}

function ModeShapeAmplitude() {
  const { viewer } = useWorkspace();
  const amplitude = useWorkspaceState((state) => state.viewer.stressExaggeration);
  return (
    <>
      <label className="field range-field">
        <span className="range-label"><span>Visualization amplitude</span><strong>× {amplitude.toFixed(1)}</strong></span>
        <input type="range" min="0.5" max="4" step="0.1" value={amplitude} style={{ "--range-progress": `${rangeProgressPercent(amplitude, 0.5, 4)}%` } as CSSProperties} onChange={(event) => viewer.setViewer({ stressExaggeration: Number(event.currentTarget.value) })} />
      </label>
      <p className="panel-copy">Changes the picture only. A mode shape has no size of its own.</p>
    </>
  );
}

function DeformationScale() {
  const { select, viewer } = useWorkspace();
  const mode = useWorkspaceState((state) => state.viewer.deformationScaleMode);
  const automaticFactor = useWorkspaceState(select.automaticDeformationFactor);
  const choice = typeof mode === "object" ? "factor" : mode;
  const choose = (deformationScaleMode: DeformationScaleMode) => viewer.setViewer({ deformationScaleMode });
  const button = (label: string, active: boolean, next: () => DeformationScaleMode) => (
    <button type="button" className={active ? "active" : ""} aria-pressed={active} onClick={() => { if (!active) choose(next()); }}>{label}</button>
  );
  return (
    <>
      <div className="segmented">
        {button("Automatic", choice === "fit", () => "fit")}
        {button("True scale", choice === "true_scale", () => "true_scale")}
        {button("Factor", choice === "factor", () => ({ factor: isDeformationFactor(automaticFactor) ? Number(automaticFactor.toPrecision(2)) : STARTING_FACTOR }))}
      </div>
      {typeof mode === "object" && (
        <SettingNumberField label="Times the real movement" unit="×" viewOnly value={mode.factor} limits={FACTOR_LIMITS} step={1} onCommit={(factor = STARTING_FACTOR) => choose({ factor })} />
      )}
      {choice === "fit" && <p className="panel-copy">Enlarged until the shape is easy to see. The view shows by how much.</p>}
      {choice === "true_scale" && <p className="panel-copy">Drawn as far as it really moves, which is often too little to see.</p>}
    </>
  );
}
