import type { MeshSummary, ResultField } from "@openfea/schema";
import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, useContext, useId, useRef, useState } from "react";
import type { SolverSurfaceMesh } from "../../../projectFile";
import { outOfRangeKey, resultScaleCssGradient, SAFETY_FACTOR_LIMIT, safetyFactorLimitPosition } from "../../../resultColorScale";
import { isSolverSurfaceNodeField } from "../../../resultDeformation";
import { formatResultValue } from "../../../resultFields";
import { capitalize } from "../../../textCase";
import type { UnitSystem } from "../../../unitDisplay";
import type { ResultMode } from "../../../workspaceViewTypes";
import type { OpenPointId } from "../../../state/answer";
import { notJudgedText } from "../results/notJudged";
import { PART_COLOR, SCENE_COLORS } from "../sceneColors";
import { ResultColorScaleContext, StressComponentContext } from "../viewerContexts";
import { legendMeshStats, legendPeakText, legendTickExponent, legendTickMultiplier, NORMALIZED, RESULT_LEGEND_MIN_HEIGHT, RESULT_LEGEND_MIN_WIDTH, RESULT_LEGEND_NO_VALUE, RESULT_LEGEND_VIEWPORT_INSET, resultColorScaleForField, resultLegendBasis, resultLegendContentScale, resultLegendFallbackUnit, resultLegendKeyboardResize, resultLegendRange, resultLegendResizeDimensions, type ResultLegendResizeDrag, type ResultLegendSize, type ResultLegendTick, resultLegendTicks, resultLegendTitle, type SafetyFactorLegendBasis, selectedResultField } from "./legendMath";
import { type LegendScaleProps, type ScaleEnd, ScaleEndChoice, ScaleEndField, ScaleMenu } from "./LegendScaleControls";

const RANGE_KEY_STYLE: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "2px 12px" };
const RANGE_SWATCH_STYLE: CSSProperties = { display: "inline-block", width: "1.4em", height: "0.7em", marginRight: "0.4em", borderRadius: 2 };
/** The strokes the part has there. */
const HATCH_STYLE: CSSProperties = { background: `repeating-linear-gradient(135deg, ${SCENE_COLORS.light.text} 0 2px, ${SCENE_COLORS.light.ground} 2px 4px, ${PART_COLOR} 4px 7px)` };
/** Above this many characters the values at the quarters run into the ends. */
const ROOMY_TICK_LENGTH = 7;

export function ResultLegend({
  flat = false,
  resultMode,
  resultFields,
  unitSystem,
  meshSummary,
  surfaceMesh,
  deformationLabel,
  peakLabel,
  shownState = {},
  safetyFactorBasis,
  notJudged = [],
  origin,
  scaleControls
}: {
  /** In a small view the scale is a band above the part, which it would cover otherwise. */
  flat?: boolean;
  resultMode: ResultMode;
  resultFields: ResultField[];
  unitSystem: UnitSystem;
  meshSummary?: MeshSummary;
  surfaceMesh?: SolverSurfaceMesh;
  deformationLabel?: string | null;
  peakLabel?: string;
  /** The name of the shown shape, or the frequency that a frequency response is drawn at. */
  shownState?: { shape?: string; frequency?: string };
  safetyFactorBasis?: SafetyFactorLegendBasis;
  /** The places whose hatching the part shows. */
  notJudged?: readonly OpenPointId[];
  /** Stands in the place of the mesh and the peak where the scale is that of several results. */
  origin?: string;
  /** Lets the ends and the colors of the scale be changed. */
  scaleControls?: Omit<LegendScaleProps, "fixedScale">;
}) {
  const stressComponent = useContext(StressComponentContext);
  const contextColorScale = useContext(ResultColorScaleContext);
  const legendRef = useRef<HTMLDivElement | null>(null);
  const resizeDragRef = useRef<ResultLegendResizeDrag | null>(null);
  const [legendSize, setLegendSize] = useState<ResultLegendSize | null>(null);
  const [editedEnd, setEditedEnd] = useState<ScaleEnd | null>(null);
  const legendResizeHelpId = useId();
  // Prefer the field actually rendered on the solver surface mesh so the legend
  // range matches the contours; fall back to the face/sample field otherwise.
  const surfaceField = surfaceMesh ? resultFields.find((candidate) => isSolverSurfaceNodeField(candidate, surfaceMesh, resultMode)) : undefined;
  const field = surfaceField ?? selectedResultField(resultFields, resultMode);
  const unit = field?.units ?? resultLegendFallbackUnit(resultMode, unitSystem);
  const isShape = resultMode === "mode_shape";
  const title = shownState.shape ?? resultLegendTitle(resultMode, stressComponent, safetyFactorBasis);
  const colorScale = contextColorScale ?? resultColorScaleForField(field, resultMode);
  const legendRange = resultLegendRange(field, colorScale);
  const ticks = legendRange ? resultLegendTicks({ type: colorScale.type, ...legendRange }) : null;
  const tickMultiplier = legendRange && !(colorScale.type === "safety_factor") ? legendTickMultiplier(legendTickExponent(legendRange.min, legendRange.max)) : "";
  const safetyLimit = legendRange ? safetyFactorLimitPosition({ type: colorScale.type, ...legendRange }) : null;
  // What the contours are drawn from. The headline and peak line quote element values;
  // the bar is the nodal-averaged surface field, so their extremes legitimately differ.
  const legendBasis = field ? resultLegendBasis(Boolean(surfaceField), field, resultMode) : null;
  const meshStats = legendMeshStats(meshSummary);
  const rangeKey = legendRange ? outOfRangeKey(colorScale) : { below: null, above: null };
  const control = scaleControls?.control;
  const endsAtLimit = control?.range === "limit";
  const overLimit = control?.overLimit;
  const legendStyle = legendSize
    ? ({
        "--analysis-legend-scale": resultLegendContentScale(legendSize),
        height: `${legendSize.height}px`,
        minHeight: "min-content",
        width: `${legendSize.width}px`
      } as CSSProperties & { "--analysis-legend-scale": number })
    : undefined;
  const handleResizePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const legend = legendRef.current;
    if (!legend) return;
    const legendRect = legend.getBoundingClientRect();
    const viewportRect = legend.parentElement?.getBoundingClientRect();
    const maxWidth = Math.max(RESULT_LEGEND_MIN_WIDTH, (viewportRect?.width ?? window.innerWidth) - RESULT_LEGEND_VIEWPORT_INSET * 2);
    const maxHeight = Math.max(RESULT_LEGEND_MIN_HEIGHT, (viewportRect?.height ?? window.innerHeight) - RESULT_LEGEND_VIEWPORT_INSET * 2);

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeDragRef.current = {
      height: legendRect.height,
      maxHeight,
      maxWidth,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      width: legendRect.width
    };
    setLegendSize({ width: Math.round(legendRect.width), height: Math.round(legendRect.height) });
  };
  const handleResizePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = resizeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    setLegendSize(resultLegendResizeDimensions({
      currentClientX: event.clientX,
      currentClientY: event.clientY,
      maxHeight: drag.maxHeight,
      maxWidth: drag.maxWidth,
      minHeight: RESULT_LEGEND_MIN_HEIGHT,
      minWidth: RESULT_LEGEND_MIN_WIDTH,
      startClientX: drag.startClientX,
      startClientY: drag.startClientY,
      startHeight: drag.height,
      startWidth: drag.width
    }));
  };
  const handleResizePointerEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (resizeDragRef.current?.pointerId !== event.pointerId) return;
    resizeDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const crowded = ticks?.some(({ label }) => label.length > ROOMY_TICK_LENGTH);
  const tick = ({ label, position, minor }: ResultLegendTick, end: ScaleEnd | null) => (scaleControls && end ? (
    <button key={end} type="button" className={`legend-end ${end}`} aria-label={`${end === "lowest" ? "Lowest" : "Highest"} value of the scale: ${formatResultValue(end === "lowest" ? scaleControls.control.displayMin : scaleControls.control.displayMax)} ${unit}`.trim()} title="Click to type another value" disabled={scaleControls.busy} onClick={() => setEditedEnd(end)}>{label}</button>
  ) : <span key={position} className={minor ? "legend-tick-quarter" : undefined} style={{ left: `${position * 100}%` }}>{label}</span>);
  function resetResultLegendSize(event: ReactMouseEvent<HTMLDivElement>) {
    if ((event.target as Element).closest(".legend-values, .legend-choice, .legend-menu")) return;
    event.stopPropagation();
    resizeDragRef.current = null;
    setLegendSize(null);
  }
  // The grip was pointer-only. Arrow keys resize it from the keyboard; Home restores the
  // default size, the keyboard path to the double-click reset.
  const handleResizeKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const legend = legendRef.current;
    if (!legend) return;
    if (event.key === "Home") {
      event.preventDefault();
      setLegendSize(null);
      return;
    }
    const legendRect = legend.getBoundingClientRect();
    const viewportRect = legend.parentElement?.getBoundingClientRect();
    const next = resultLegendKeyboardResize(
      legendSize ?? { width: Math.round(legendRect.width), height: Math.round(legendRect.height) },
      event.key,
      event.shiftKey,
      {
        maxWidth: Math.max(RESULT_LEGEND_MIN_WIDTH, (viewportRect?.width ?? window.innerWidth) - RESULT_LEGEND_VIEWPORT_INSET * 2),
        maxHeight: Math.max(RESULT_LEGEND_MIN_HEIGHT, (viewportRect?.height ?? window.innerHeight) - RESULT_LEGEND_VIEWPORT_INSET * 2),
        minWidth: RESULT_LEGEND_MIN_WIDTH,
        minHeight: RESULT_LEGEND_MIN_HEIGHT
      }
    );
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    setLegendSize(next);
  };

  const unitText = `${tickMultiplier ? `${tickMultiplier} ` : ""}${unit === NORMALIZED ? "share of the largest" : unit || "ratio"}`;
  const scaleProps = scaleControls && { ...scaleControls, fixedScale: resultMode === "safety_factor" };
  const deformationNote = deformationLabel ? <span className="legend-deformation-note">{deformationLabel}</span> : null;
  const scale = (
    <>
      <div className="legend-scale" style={{ background: resultScaleCssGradient(colorScale) }}>
        {ticks ? ticks.slice(1, -1).map((tick) => <i key={tick.position} className="legend-tick-mark" style={{ left: `${tick.position * 100}%` }} aria-hidden="true" />) : null}
        {safetyLimit !== null ? <i className="legend-limit-mark" style={{ left: `${safetyLimit * 100}%` }} aria-hidden="true" /> : null}
      </div>
      {ticks ? (
        <div className="legend-values" role="group" aria-label="Scale values from minimum to maximum">
          {ticks.map((value, index) => (value.minor && crowded ? null : tick(value, index === 0 ? "lowest" : index === ticks.length - 1 ? "highest" : null)))}
          {scaleControls && editedEnd ? <ScaleEndField key={editedEnd} end={editedEnd} control={scaleControls.control} unitSystem={unitSystem} onColorScaleChange={scaleControls.onColorScaleChange} onClose={() => setEditedEnd(null)} /> : null}
        </div>
      ) : (
        <div className="legend-values legend-values-empty" role="group" aria-label="No result range">
          <span>{RESULT_LEGEND_NO_VALUE}</span>
        </div>
      )}
    </>
  );
  const showBelow = rangeKey.below && !endsAtLimit && !origin;
  const showAbove = rangeKey.above && (!endsAtLimit || overLimit);
  const keys = (
    <>
      {shownState.frequency ? <span className="legend-basis">{capitalize(shownState.frequency)}</span> : null}
      {isShape ? <span className="legend-basis">{flat ? "Shape only, no size" : "Only the shape is known, not how far it moves."}</span> : null}
      {notJudged.length ? <span className="legend-basis"><i className="legend-hatch" style={HATCH_STYLE} aria-hidden="true" />{flat ? "Not judged" : notJudgedText(notJudged)}</span> : null}
      {showBelow || showAbove ? (
        <span className="legend-basis" style={RANGE_KEY_STYLE}>
          {showBelow ? <span><i aria-hidden="true" style={{ ...RANGE_SWATCH_STYLE, background: rangeKey.below! }} />Below {ticks?.[0]?.label}</span> : null}
          {showAbove ? <span><i aria-hidden="true" style={{ ...RANGE_SWATCH_STYLE, background: rangeKey.above! }} />{overLimit === "peak" && !flat ? "Over the limit, only the peak" : overLimit ? "Over the limit" : `Above ${ticks?.at(-1)?.label}${origin ? ", not judged" : ""}`}</span> : null}
        </span>
      ) : null}
      {safetyLimit !== null ? <span className="legend-limit-note"><i aria-hidden="true" />Line marks SF = {SAFETY_FACTOR_LIMIT}: {safetyFactorBasis?.limitNote ?? "below it the part yields"}</span> : null}
    </>
  );

  if (flat) {
    return (
      <div className="legend-band">
        <div className="legend-words">
          <span className="legend-unit">{unitText}</span>
          {deformationNote}
          {keys}
          {origin ? <span className="legend-limit-name">{origin}</span> : null}
          {control?.limitMissing ? <span className="legend-basis">No limit shown: {control.limitMissing}.</span> : null}
          {endsAtLimit ? <span className="legend-limit-name">{control?.limit?.label}</span> : null}
        </div>
        {scale}
        {scaleProps ? <ScaleMenu {...scaleProps} withEnds /> : null}
      </div>
    );
  }
  return (
    <div
      ref={legendRef}
      className="analysis-legend"
      style={legendStyle}
      title="Double-click to reset legend size"
      onDoubleClick={resetResultLegendSize}
    >
      <button
        className="analysis-legend-resize"
        type="button"
        aria-label="Resize results legend"
        aria-describedby={legendResizeHelpId}
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Home"
        title="Resize results legend: drag, or use the arrow keys (Shift for larger steps, Home to reset)"
        onKeyDown={handleResizeKeyDown}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerEnd}
        onPointerCancel={handleResizePointerEnd}
        onLostPointerCapture={handleResizePointerEnd}
      />
      <span id={legendResizeHelpId} className="legend-resize-help">Arrow keys resize the legend, Shift for larger steps; Home restores the default size.</span>
      {/* The field leads. Mesh counts used to be the bold first two lines, above a plain
          "Type:" that named what the colours meant. */}
      <div className="legend-heading">
        <strong className="legend-title">{title}</strong>
        <span className="legend-unit">{unitText}</span>
        {scaleProps ? <ScaleMenu {...scaleProps} withEnds={false} /> : null}
      </div>
      {deformationNote}
      {scale}
      {scaleProps ? <ScaleEndChoice {...scaleProps} /> : null}
      {keys}
      {origin ? <span className="legend-basis">{origin}</span> : null}
      {legendBasis && !origin ? <span className="legend-basis">{legendBasis}{overLimit === "peak" ? ", none over the limit" : ""}</span> : null}
      {peakLabel && <span className="legend-peak">{legendPeakText(peakLabel, resultMode, Boolean(overLimit))}</span>}
      {origin ? null : <span className="legend-meta">{meshStats.nodes} nodes · {meshStats.elements} elements</span>}
    </div>
  );
}
