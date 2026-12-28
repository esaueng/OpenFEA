import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type SyntheticEvent } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, X } from "lucide-react";
import { formatDeformationFactor } from "../../resultDeformation";
import { PREVIEW_GEOMETRY_WARNING } from "../../resultProvenance";
import { caseVerdicts } from "../../state/answerRule";
import { compareParts, offeredCases, offeredPair } from "../../state/comparison";
import { REPORT_CAPTURE_BUSY_TITLE, type ResultCase, type ResultShape } from "../../state/resultView";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import { studyOf, type WorkspaceState } from "../../state/workspaceState";
import { MenuButton, type PopupMenuItem } from "../ui/PopupMenu";
import { BentScale } from "./BentScale";
import { viewItems } from "./viewItems";
import "../../styles/results.css";

/** The bar over the part. It says what the view shows: before a run the part or its mesh, then what the colors show, for which load case and how. */
export function ResultBar() {
  const { select } = useWorkspace();
  const hasResult = useWorkspaceState((state) => select.resultFields(state).length > 0);
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  if (!isComparing) return hasResult ? <ResultControls /> : <PartControls />;
  const { CompareBar } = compareParts();
  return <CompareBar />;
}

function PartControls() {
  const workspace = useWorkspace();
  const { select, viewer } = workspace;
  const showsMesh = useWorkspaceState((state) => select.viewMode(state) === "mesh");
  const noMesh = useWorkspaceState((state) => whyNoMesh(state, select));
  return (
    <div className="result-bar" role="group" aria-label="What the part shows">
      <div className="result-bar-cases">
        <button type="button" aria-pressed={!showsMesh} onClick={() => viewer.setPlainView(null)}>Part</button>
        <button type="button" aria-pressed={showsMesh} aria-disabled={noMesh ? true : undefined} title={noMesh} onClick={() => { if (!noMesh) viewer.setPlainView("mesh"); }}>Mesh</button>
      </div>
      <div className="result-bar-end">
        <ViewMenu items={() => viewItems(workspace)} />
      </div>
    </div>
  );
}

/** Why the mesh cannot be drawn before a run. */
export function whyNoMesh(state: WorkspaceState, select: Workspace["select"]): string | undefined {
  if (select.meshPreviewSurface(state)) return undefined;
  return studyOf(state)?.meshSettings.summary?.source === "core_solver" ? "This mesh is drawn once the study has run" : "There is no mesh yet. Mesh in the outline makes one";
}

function ViewMenu({ items, disabled }: { items: () => readonly PopupMenuItem[]; disabled?: boolean }) {
  return (
    <MenuButton className="result-bar-menu" label="View" title="Camera, section and how the part is drawn" items={items} disabled={disabled}>
      <span className="whole">View</span>
      <ChevronDown size={14} aria-hidden="true" />
    </MenuButton>
  );
}

/** What gives way in a narrow bar, one step after the other. From the last one on, each step takes a load case out of the bar, and at the end the words beside a name go. Of shapes the third step leaves the number, the fourth makes one menu. */
const SHORT_NAMES = 1;
const SCALE_IN_MENU = 2;
const TWO_FIGURES = 3;
const NO_FIGURES = 4;
const VIEW_MENU = 5;
/** More shapes than these are always in the menu. */
const SHAPES_IN_BAR = 6;

function ResultControls() {
  const workspace = useWorkspace();
  const { runs, viewer, comparison } = workspace;
  const { quantities, cases, activeCaseId, unsolvedCase, shapes, modeIndex, bentShape, drawnBent, drawnFactor, resultMode, stressComponent, showElementEdges, viewMode, frequency, busy, singleKeys, compareWith, cannotCompare } = useWorkspaceState(useMemo(() => barData(workspace), [workspace]), shallowEqual);
  const [scaleOpen, setScaleOpen] = useState(false);

  const quantity = quantities.find((item) => item.resultMode === resultMode && (item.stressComponent ?? stressComponent) === stressComponent) ?? quantities[0];
  const colored = viewMode === "results";
  const shown = colored && quantity ? quantity.label : viewMode === "mesh" ? "Mesh" : "Part";
  const activeCase = unsolvedCase === undefined ? cases.find(({ id }) => id === activeCaseId) ?? cases[0] : undefined;
  const activeShape = shapes.find((shape) => shape.modeIndex === modeIndex) ?? shapes[0];
  const bent = bentShape === "available" && drawnBent;
  const { scaleLabel, scaleName } = scaleWords(Boolean(activeShape), drawnFactor);
  const lastStep = VIEW_MENU + Math.max(1, cases.length);
  const { ref, step, keepFocus } = useFittingStep(lastStep, JSON.stringify([shown, cases, activeCaseId, unsolvedCase, shapes, modeIndex, bent && scaleLabel, compareWith]));
  const isTight = step === lastStep;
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
  const figures = (item: ResultCase) => [step < TWO_FIGURES || (step < NO_FIGURES && (item === activeCase || item.worst)) ? item.found ?? item.safetyFactor : null, item.worst ? "worst" : null].filter(Boolean).join(" ");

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
  const otherCaseItem = (): PopupMenuItem[] => (colored && !cannotCompare ? compareCaseItem(workspace) : []);
  const scaleItem = (): PopupMenuItem[] => (bent && step >= SCALE_IN_MENU ? [{ id: "scale", label: scaleName, detail: scaleLabel, run: () => setScaleOpen(true) }] : []);
  const foldedItems = (): PopupMenuItem[] => [
    ...(bentShape && !activeShape ? [{ id: "bent", label: "Bent shape", role: "menuitemcheckbox", checked: bent, shortcut: key("B"), unavailable: bentShape === "blocked" ? PREVIEW_GEOMETRY_WARNING : undefined, run: viewer.toggleDeformed } as const] : []),
    ...scaleItem(),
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
        {note && !isTight ? <small>{note}</small> : null}
        <ChevronDown size={14} aria-hidden="true" />
      </MenuButton>
    );
  };

  return (
    <>
      <div className={["result-bar", step >= SHORT_NAMES ? "short" : "", isTight ? "tight" : ""].filter(Boolean).join(" ")} ref={ref} role="group" aria-label="What the part shows" aria-busy={busy || undefined} title={busy ? REPORT_CAPTURE_BUSY_TITLE : undefined} onFocus={keepFocus.remember} onClickCapture={keepFocus.remember} onBlur={keepFocus.forget}>
        <MenuButton className="result-bar-menu" label={`Colors show: ${shown}`} menuLabel="Colors show" items={shownItems} disabled={busy}>
          <span className={nameSize(shown)}>{shown}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </MenuButton>
        {colored && frequency && step < SHORT_NAMES ? <span className="result-bar-note">{frequency}</span> : null}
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
        {activeShape ? <Shapes shapes={shapes} active={activeShape} inMenu={shapes.length > SHAPES_IN_BAR || step >= NO_FIGURES} short={step >= TWO_FIGURES} tight={isTight} disabled={busy} /> : null}
        <div className="result-bar-end" role="group" aria-label="How the part is drawn">
          {colored && step < VIEW_MENU ? (
            <>
              {/* Room for the scale, so that Bent does not fold the switches away when it is pressed. */}
              {bentShape === "available" && !bent && step < SCALE_IN_MENU ? <span className="result-bar-room" /> : null}
              {bentShape && !activeShape ? <button type="button" aria-pressed={bent} aria-keyshortcuts={key("B")} title={bentShape === "blocked" ? PREVIEW_GEOMETRY_WARNING : titled("Draw the part as it moves", "B")} disabled={busy || bentShape === "blocked"} onClick={viewer.toggleDeformed}>Bent</button> : null}
              {bent && step < SCALE_IN_MENU ? (
                <button type="button" className="result-bar-menu" aria-label={`${scaleName}: ${scaleLabel}`} aria-haspopup="dialog" aria-expanded={scaleOpen} title={scaleName} disabled={busy} onClick={() => setScaleOpen(true)}>
                  <span>{scaleLabel}</span>
                  <ChevronDown size={14} aria-hidden="true" />
                </button>
              ) : null}
              <button type="button" aria-pressed={showElementEdges} aria-keyshortcuts={key("E")} title={titled("Draw the edges of the elements over the colors", "E")} disabled={busy} onClick={viewer.toggleElementEdges}>Mesh</button>
              <button type="button" aria-disabled={cannotCompare ? true : undefined} aria-keyshortcuts={key("C")} title={cannotCompare ?? titled("Two runs or load cases side by side", "C")} disabled={busy} onClick={() => comparison.open()}>{compareWith && step < SHORT_NAMES ? `Compare with ${compareWith}` : "Compare"}</button>
            </>
          ) : null}
          <ViewMenu items={() => [...(!colored ? [] : step >= VIEW_MENU ? foldedItems() : scaleItem()), ...viewItems(workspace)]} disabled={busy} />
        </div>
      </div>
      {scaleOpen && bent ? <BentScale onClose={() => setScaleOpen(false)} /> : null}
    </>
  );
}

export function scaleWords(isShape: boolean, drawnFactor: number | null): { scaleLabel: string; scaleName: string } {
  return {
    scaleLabel: `${isShape ? "Drawn " : ""}${drawnFactor === null ? "Scale" : `× ${formatDeformationFactor(drawnFactor)}`}`,
    scaleName: isShape ? "How far the shape is drawn" : "Scale of the bent shape"
  };
}

/** The shown load case beside the one most worth comparing it with. */
export function compareCaseItem({ store, select, comparison }: Workspace): PopupMenuItem[] {
  const state = store.getState();
  const pair = offeredCases(state, caseVerdicts(select.answer(state)));
  return pair ? [{ id: "compare", label: `Compare with ${pair.otherName}`, detail: "Both side by side", run: () => comparison.open(pair) }] : [];
}

/** What a vibrating or buckling part can be drawn in, each with its frequency or load factor. */
function Shapes({ shapes, active, inMenu, short, tight, disabled }: { shapes: readonly ResultShape[]; active: ResultShape; inMenu: boolean; short: boolean; tight: boolean; disabled: boolean }) {
  const { viewer } = useWorkspace();
  const words = ({ number, figure, missed }: ResultShape) => `Shape ${number}, ${figure}${missed ? ", misses the goal" : ""}`;
  const items = () => shapes.map((shape): PopupMenuItem => ({
    id: `${shape.modeIndex}`,
    label: `Shape ${shape.number}`,
    detail: `${shape.figure}${shape.missed ? ", misses the goal" : ""}`,
    role: "menuitemradio",
    checked: shape === active,
    run: () => viewer.selectMode(shape.modeIndex)
  }));
  const cross = (shape: ResultShape) => (shape.missed ? <X className="missed" size={13} aria-hidden="true" /> : null);
  return (
    <div className="result-bar-cases" role="group" aria-label="Shape">
      {inMenu ? (
        <MenuButton className="result-bar-menu" label={`${words(active)}, ${shapes.length} in all`} menuLabel="Shape" items={items} disabled={disabled}>
          {cross(active)}
          <span className="whole">Shape {active.number} of {shapes.length}</span>
          {tight ? null : <small>{active.figure}</small>}
          <ChevronDown size={14} aria-hidden="true" />
        </MenuButton>
      ) : shapes.map((shape) => (
        <button key={shape.modeIndex} className={shape.missed ? "missed" : undefined} type="button" aria-pressed={shape === active} aria-label={words(shape)} title={words(shape)} disabled={disabled} onClick={() => viewer.selectMode(shape.modeIndex)}>
          {cross(shape)}
          <span>{shape.number}</span>
          {short && shape !== active ? null : <small>{shape.figure}</small>}
        </button>
      ))}
    </div>
  );
}

export function barData({ select }: Workspace) {
  return (state: WorkspaceState) => ({
    ...compareOffer(state, select),
    quantities: select.quantities(state),
    cases: select.cases(state),
    activeCaseId: select.resultData(state)?.activeVariantId,
    /** Its loads stand on the plain part, since the last run has no result for it. */
    unsolvedCase: state.viewer.shownCaseId === null ? undefined : select.shownCase(state)?.name,
    shapes: select.shapes(state),
    modeIndex: state.viewer.modeIndex,
    bentShape: select.bentShape(state),
    viewMode: select.viewMode(state),
    frequency: select.shownState(state).frequency,
    busy: state.exports.capturing,
    singleKeys: state.preferences.singleKeyShortcuts,
    drawnFactor: drawnFactorOf(state, select),
    resultMode: state.viewer.resultMode,
    stressComponent: state.viewer.stressComponent,
    drawnBent: select.drawnBent(state),
    showElementEdges: state.viewer.showElementEdges
  });
}

function compareOffer(state: WorkspaceState, select: Workspace["select"]): { compareWith?: string; cannotCompare?: string } {
  const offered = offeredPair(state, caseVerdicts(select.answer(state)));
  return "otherName" in offered ? { compareWith: offered.otherName } : { cannotCompare: offered.unavailable };
}

/** What the bent shape is multiplied by; null while it is not known. */
function drawnFactorOf(state: WorkspaceState, select: Workspace["select"]): number | null {
  const { deformationScaleMode: mode, stressExaggeration } = state.viewer;
  if (select.showsModes(state)) return stressExaggeration;
  if (mode === "fit") return select.automaticDeformationFactor(state);
  return mode === "true_scale" ? 1 : mode.factor;
}

export function caseWords({ safetyFactor, found, worst, missed }: ResultCase): string {
  return [found, safetyFactor && `Safety factor ${safetyFactor}`, worst && "the worst", missed && "misses the goal"].filter(Boolean).join(", ");
}

export function worstNote(cases: readonly ResultCase[], { worst }: ResultCase): string | null {
  if (worst) return "the worst";
  return cases.some((item) => item.worst) ? "not the worst" : null;
}

/** Cut down to a few letters a short name says nothing. */
export const nameSize = (name: string) => (name.length > 8 ? undefined : "whole");

/** Names of cases often differ only at their end, so what does not fit is left out before it. A short one shows its start. */
export function CaseName({ name }: { name: string }) {
  const end = name.length > 12 ? name.match(/\s.{1,12}$/)?.[0] ?? name.slice(-6) : "";
  return <span className={["result-bar-case", nameSize(name)].filter(Boolean).join(" ")}><span>{name.slice(0, name.length - end.length)}</span><span>{end}</span></span>;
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
