import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, Clock, Eye, EyeOff } from "lucide-react";
import type { NumberLimits } from "@openfea/study-core";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { formatDeformationFactor, isDeformationFactor, type DeformationScaleMode } from "../../resultDeformation";
import { PREVIEW_GEOMETRY_WARNING } from "../../resultProvenance";
import { REPORT_CAPTURE_BUSY_TITLE, type ResultCase } from "../../state/resultView";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import type { WorkspaceState } from "../../state/workspaceState";
import { rangeProgressPercent } from "../panels/results/ResultPanelParts";
import { SettingNumberField } from "../panels/solver/SettingNumberField";
import { PopupMenu, type PopupMenuItem } from "../ui/PopupMenu";
import "../../styles/results.css";

/** The bar over the part, while it can show a result. It says what the colors show, for which load case and how. */
export function ResultBar() {
  const { select } = useWorkspace();
  return useWorkspaceState(select.resultOnPart) ? <ResultControls /> : null;
}

type OpenMenu = "quantity" | "case" | "view";

function ResultControls() {
  const workspace = useWorkspace();
  const { runs, viewer } = workspace;
  const { quantities, cases, activeCaseId, bentShape, drawnFactor, resultMode, stressComponent, showDeformed, showElementEdges, hidden, busy, outdatedBy } = useWorkspaceState(useMemo(() => barData(workspace), [workspace]), shallowEqual);
  const [menu, setMenu] = useState<{ kind: OpenMenu; at: { x: number; y: number }; anchor: Element } | null>(null);
  const [scaleOpen, setScaleOpen] = useState(false);

  const shown = quantities.find((quantity) => quantity.resultMode === resultMode && (quantity.stressComponent ?? stressComponent) === stressComponent) ?? quantities[0];
  const activeCase = cases.find(({ id }) => id === activeCaseId) ?? cases[0];
  const bent = bentShape === "available" && showDeformed;
  const scaleLabel = drawnFactor === null ? "Scale" : `× ${formatDeformationFactor(drawnFactor)}`;
  const lastStep = 2 + Math.max(0, cases.length - 1);
  const { ref, step } = useFittingStep(lastStep, JSON.stringify([shown?.id, cases, activeCaseId, bent && scaleLabel, hidden, outdatedBy]));
  const { inBar, inMenu } = placedCases(cases, activeCase, cases.length - Math.max(0, step - 2));
  const switchesInMenu = step >= 2;

  const setHidden = (hide: boolean) => {
    flushSync(() => viewer.setViewer({ viewMode: hide ? "model" : "results" }));
    // The control used is gone. The one that undoes it stands last in the bar.
    ref.current?.querySelector<HTMLElement>(".result-bar-end > :last-child")?.focus();
  };
  const toggleMesh = () => viewer.setViewer({ showElementEdges: !showElementEdges });
  const caseItem = (item: ResultCase): PopupMenuItem => ({
    id: item.id,
    label: item.name,
    detail: caseWords(item),
    role: "menuitemradio",
    checked: item === activeCase,
    run: () => void runs.showVariant(item.id)
  });
  const items: Record<OpenMenu, () => PopupMenuItem[]> = {
    quantity: () => quantities.map((quantity) => ({
      id: quantity.id,
      label: quantity.label,
      detail: quantity.detail,
      role: "menuitemradio",
      checked: quantity === shown,
      shortcut: quantity.resultMode === "displacement" ? "2" : quantity.stressComponent === stressComponent ? "1" : undefined,
      run: () => viewer.showQuantity(quantity)
    })),
    case: () => inMenu.map(caseItem),
    view: () => [
      ...(bentShape ? [{ id: "bent", label: "Bent shape", role: "menuitemcheckbox", checked: bent, shortcut: "B", unavailable: bentShape === "blocked" ? PREVIEW_GEOMETRY_WARNING : undefined, run: viewer.toggleDeformed } as const] : []),
      ...(bent ? [{ id: "scale", label: "Scale of the bent shape", detail: scaleLabel, run: () => setScaleOpen(true) }] : []),
      { id: "mesh", label: "Mesh", role: "menuitemcheckbox", checked: showElementEdges, shortcut: "E", run: toggleMesh },
      { id: "hide", label: "Hide the result", run: () => setHidden(true) }
    ]
  };
  const menuButton = (kind: OpenMenu, label: string, content: ReactNode) => (
    <button
      type="button"
      className="result-bar-menu"
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={menu?.kind === kind}
      title={label}
      disabled={busy}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        const { left, bottom } = event.currentTarget.getBoundingClientRect();
        setMenu({ kind, at: { x: left, y: bottom }, anchor: event.currentTarget });
      }}
    >
      <span>{content}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </button>
  );

  return (
    <div className={step === lastStep ? "result-bar tight" : "result-bar"} ref={ref} role="group" aria-label="What the part shows" aria-busy={busy || undefined} title={busy ? REPORT_CAPTURE_BUSY_TITLE : undefined}>
      {hidden ? (
        <span className="result-bar-name">Result hidden</span>
      ) : (
        <>
          {quantities.length > 1 && shown ? menuButton("quantity", `Colors show: ${shown.label}`, shown.label) : <span className="result-bar-name">{shown?.label}</span>}
          {activeCase ? (
            <div className="result-bar-cases" role="group" aria-label="Load case">
              {inBar.map((item) => (
                <button key={item.id} type="button" aria-pressed={item === activeCase} title={[item.name, caseWords(item)].filter(Boolean).join(": ")} disabled={busy} onClick={() => void runs.showVariant(item.id)}>
                  <span>{item.name}</span>
                  {step < 1 && item.safetyFactor ? <small>{item.safetyFactor}</small> : null}
                  {item.worst ? <small className="result-bar-worst">worst</small> : null}
                </button>
              ))}
              {inMenu.length ? menuButton("case", inBar.length ? `${inMenu.length} more load cases` : `Load case: ${activeCase.name}`, inBar.length ? `+${inMenu.length}` : activeCase.name) : null}
            </div>
          ) : null}
          {outdatedBy ? <span className="result-bar-outdated" title={outdatedBy}><Clock size={14} aria-hidden="true" /><span>Outdated</span></span> : null}
        </>
      )}
      <div className="result-bar-end" role="group" aria-label="How the part is drawn">
        {!hidden && switchesInMenu ? menuButton("view", "View: bent shape, mesh, hide", "View") : (
          <>
            {hidden ? null : (
              <>
                {bentShape ? <button type="button" aria-pressed={bent} aria-keyshortcuts="B" title={bentShape === "blocked" ? PREVIEW_GEOMETRY_WARNING : "Draw the part as it moves (B)"} disabled={busy || bentShape === "blocked"} onClick={viewer.toggleDeformed}>Bent</button> : null}
                {bent ? (
                  <button type="button" className="result-bar-menu" aria-label={`Scale of the bent shape: ${scaleLabel}`} aria-haspopup="dialog" aria-expanded={scaleOpen} title="Scale of the bent shape" disabled={busy} onClick={() => setScaleOpen(true)}>
                    <span>{scaleLabel}</span>
                    <ChevronDown size={14} aria-hidden="true" />
                  </button>
                ) : null}
                <button type="button" aria-pressed={showElementEdges} aria-keyshortcuts="E" title="Draw the edges of the elements over the colors (E)" disabled={busy} onClick={toggleMesh}>Mesh</button>
              </>
            )}
            <button type="button" title={hidden ? undefined : "Show the part without its result"} disabled={busy} onClick={() => setHidden(!hidden)}>
              {hidden ? <><Eye size={14} aria-hidden="true" />Show the result</> : <><EyeOff size={14} aria-hidden="true" />Hide</>}
            </button>
          </>
        )}
      </div>
      {menu ? <PopupMenu label={menu.kind === "quantity" ? "Colors show" : menu.kind === "case" ? "Load case" : "View"} items={items[menu.kind]()} at={menu.at} anchor={menu.anchor} onClose={() => setMenu(null)} /> : null}
      {scaleOpen && bent ? <BentScale onClose={() => setScaleOpen(false)} /> : null}
    </div>
  );
}

function barData({ select }: Workspace) {
  return (state: WorkspaceState) => ({
    quantities: select.quantities(state),
    cases: select.cases(state),
    activeCaseId: select.resultData(state)?.activeVariantId,
    bentShape: select.bentShape(state),
    hidden: state.viewer.viewMode !== "results",
    busy: state.exports.capturing,
    outdatedBy: select.resultsOutdatedBy(state),
    drawnFactor: drawnFactorOf(state, select),
    resultMode: state.viewer.resultMode,
    stressComponent: state.viewer.stressComponent,
    showDeformed: state.viewer.showDeformed,
    showElementEdges: state.viewer.showElementEdges
  });
}

/** What the bent shape is multiplied by; null while it is not known. */
function drawnFactorOf(state: WorkspaceState, select: Workspace["select"]): number | null {
  const { deformationScaleMode: mode, stressExaggeration } = state.viewer;
  if (select.showsModes(state)) return stressExaggeration;
  if (mode === "fit") return select.automaticDeformationFactor(state);
  return mode === "true_scale" ? 1 : mode.factor;
}

function caseWords({ safetyFactor, worst }: ResultCase): string | undefined {
  return safetyFactor && `Safety factor ${safetyFactor}${worst ? ", the worst" : ""}`;
}

/** The first cases stand in the bar, and the active one always does. With room for one, all are in the menu. */
function placedCases(cases: readonly ResultCase[], active: ResultCase | undefined, room: number): { inBar: readonly ResultCase[]; inMenu: readonly ResultCase[] } {
  if (room >= cases.length || !active) return { inBar: cases, inMenu: [] };
  if (room < 2) return { inBar: [], inMenu: cases };
  const first = cases.slice(0, room);
  const inBar = first.includes(active) ? first : [...first.slice(0, -1), active];
  return { inBar, inMenu: cases.filter((item) => !inBar.includes(item)) };
}

/** How many steps the bar has to give way, found by trying one after the other before it is painted. */
function useFittingStep(last: number, content: string): { ref: RefObject<HTMLDivElement | null>; step: number } {
  const ref = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ content, step: 0 });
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
  }, [fit, step, last, content]);
  return { ref, step };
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
        <SettingNumberField label="Times the real movement" unit="×" live viewOnly value={mode.factor} limits={FACTOR_LIMITS} step={1} onCommit={(factor = STARTING_FACTOR) => choose({ factor })} />
      )}
      {choice === "fit" && <p className="panel-copy">Enlarged until the shape is easy to see. The view shows by how much.</p>}
      {choice === "true_scale" && <p className="panel-copy">Drawn as far as it really moves, which is often too little to see.</p>}
    </>
  );
}
