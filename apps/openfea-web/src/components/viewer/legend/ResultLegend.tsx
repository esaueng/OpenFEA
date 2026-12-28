import type { ResultField } from "@openfea/schema";
import { type CSSProperties, useContext, useState } from "react";
import type { SolverSurfaceMesh } from "../../../projectFile";
import { outOfRangeKey, resultScaleCssGradient, SAFETY_FACTOR_LIMIT, safetyFactorLimitPosition } from "../../../resultColorScale";
import { isSolverSurfaceNodeField } from "../../../resultDeformation";
import { formatResultValue } from "../../../resultFields";
import { capitalize } from "../../../textCase";
import type { UnitSystem } from "../../../unitDisplay";
import type { ResultMode } from "../../../workspaceViewTypes";
import type { OpenPointId } from "../../../state/answer";
import { notJudgedText } from "../results/notJudged";
import { PAPER_COLORS, PART_COLOR } from "../sceneColors";
import { ResultColorScaleContext, StressComponentContext } from "../viewerContexts";
import { legendTickExponent, legendTickMultiplier, NORMALIZED, RESULT_LEGEND_NO_VALUE, resultColorScaleForField, resultLegendFallbackUnit, resultLegendRange, type ResultLegendTick, resultLegendTicks, resultLegendTitle, type SafetyFactorLegendBasis, selectedResultField } from "./legendMath";
import { type LegendScaleProps, type ScaleEnd, ScaleEndChoice, ScaleEndField, ScaleMenu } from "./LegendScaleControls";

const RANGE_KEY_STYLE: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "2px 12px" };
const RANGE_SWATCH_STYLE: CSSProperties = { display: "inline-block", width: "1.4em", height: "0.7em", marginRight: "0.4em", borderRadius: 2, forcedColorAdjust: "none" };
/** The strokes the part has there. */
const HATCH_STYLE: CSSProperties = { forcedColorAdjust: "none", background: `repeating-linear-gradient(135deg, ${PAPER_COLORS.text} 0 2px, ${PAPER_COLORS.ground} 2px 4px, ${PART_COLOR} 4px 7px)` };
/** Above this many characters the values at the quarters run into the ends. */
const ROOMY_TICK_LENGTH = 7;

/** From the left in the band, from below in the upright scale. */
const placeOnScale = (position: number) => ({ "--at": `${position * 100}%` }) as CSSProperties;

export function ResultLegend({
  flat = false,
  resultMode,
  resultFields,
  unitSystem,
  surfaceMesh,
  deformationLabel,
  shownState = {},
  safetyFactorBasis,
  notJudged = [],
  origin,
  scaleControls
}: {
  /** In a small view the scale is a band above the part. Otherwise it stands upright at the left edge. */
  flat?: boolean;
  resultMode: ResultMode;
  resultFields: ResultField[];
  unitSystem: UnitSystem;
  surfaceMesh?: SolverSurfaceMesh;
  deformationLabel?: string | null;
  /** The name of the shown shape, or the frequency that a frequency response is drawn at. */
  shownState?: { shape?: string; frequency?: string };
  safetyFactorBasis?: SafetyFactorLegendBasis;
  /** The places whose hatching the part shows. */
  notJudged?: readonly OpenPointId[];
  /** Where the scale is that of several results, what it covers. */
  origin?: string;
  /** Lets the ends and the colors of the scale be changed. */
  scaleControls?: Omit<LegendScaleProps, "fixedScale">;
}) {
  const stressComponent = useContext(StressComponentContext);
  const contextColorScale = useContext(ResultColorScaleContext);
  const [editedEnd, setEditedEnd] = useState<ScaleEnd | null>(null);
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
  const rangeKey = legendRange ? outOfRangeKey(colorScale) : { below: null, above: null };
  const control = scaleControls?.control;
  const endsAtLimit = control?.range === "limit";
  const overLimit = control?.overLimit;
  /** At rest the scale of a safety factor says where the part yields. */
  const isAtLimit = (position: number) => safetyLimit !== null && Math.abs(position - safetyLimit) < 1e-6;
  const crowded = flat && ticks?.some(({ label }) => label.length > ROOMY_TICK_LENGTH);
  const tick = ({ label, position }: ResultLegendTick, end: ScaleEnd | null) => (scaleControls && end ? (
    <button key={end} type="button" className={`legend-end ${end}`} data-unit={unit && colorScale.type !== "safety_factor" ? unitText : undefined} aria-label={`${end === "lowest" ? "Lowest" : "Highest"} value of the scale: ${formatResultValue(end === "lowest" ? scaleControls.control.displayMin : scaleControls.control.displayMax)} ${unit}`.trim()} title="Click to type another value" disabled={scaleControls.busy} onClick={() => setEditedEnd(end)}>{label}</button>
  ) : <span key={position} className={isAtLimit(position) ? "at-limit" : undefined} style={placeOnScale(position)}>{label}</span>);
  const gradient = resultScaleCssGradient(colorScale);
  const unitText = `${tickMultiplier ? `${tickMultiplier} ` : ""}${unit === NORMALIZED ? "share of the largest" : unit || "ratio"}`;
  const scaleProps = scaleControls && { ...scaleControls, fixedScale: resultMode === "safety_factor" };
  // How far a shape is drawn is only for the eye. A small view leaves it to the bar.
  const deformationNote = deformationLabel && !(flat && isShape) ? <span>{flat ? deformationLabel.replace("Bent shape: ", "") : deformationLabel}</span> : null;
  const scale = (
    <div className="legend-scale">
      <div className="legend-colors" style={{ background: flat ? gradient : gradient.replace("90deg", "0deg") }}>
        {ticks ? ticks.slice(1, -1).map((tick) => <i key={tick.position} className="legend-tick-mark" style={placeOnScale(tick.position)} aria-hidden="true" />) : null}
        {safetyLimit !== null ? <i className="legend-limit-mark" style={placeOnScale(safetyLimit)} aria-hidden="true" /> : null}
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
    </div>
  );
  const showBelow = rangeKey.below && !endsAtLimit && !origin;
  const showAbove = rangeKey.above && (!endsAtLimit || overLimit);
  const keys = (
    <>
      {shownState.frequency ? <span>{capitalize(shownState.frequency)}</span> : null}
      {isShape ? <span>{flat ? "Shape only, no size" : "Only the shape is known, not how far it moves."}</span> : null}
      {notJudged.length ? <span className="legend-hatch-key"><i className="legend-hatch" style={HATCH_STYLE} aria-hidden="true" />{flat ? "Not judged" : notJudgedText(notJudged)}</span> : null}
      {showBelow || showAbove ? (
        <span className="legend-range-key" style={RANGE_KEY_STYLE}>
          {showBelow ? <span><i aria-hidden="true" style={{ ...RANGE_SWATCH_STYLE, background: rangeKey.below! }} />Below {ticks?.[0]?.label}</span> : null}
          {showAbove ? <span><i aria-hidden="true" style={{ ...RANGE_SWATCH_STYLE, background: rangeKey.above! }} />{overLimit === "peak" && !flat ? "Over the limit, only the peak" : overLimit ? "Over the limit" : `Above ${ticks?.at(-1)?.label}${origin ? ", not judged" : ""}`}</span> : null}
        </span>
      ) : null}
      {safetyLimit !== null ? <span className="legend-limit-note"><i aria-hidden="true" />{flat ? "" : "Line marks SF = "}{SAFETY_FACTOR_LIMIT}: {safetyFactorBasis?.limitNote ?? "below it the part yields"}</span> : null}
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
          {control?.limitMissing ? <span>No limit shown: {control.limitMissing}.</span> : null}
          {endsAtLimit ? <span className="legend-limit-name">{control?.limit?.label}</span> : null}
        </div>
        {scale}
        {scaleProps ? <ScaleMenu {...scaleProps} withEnds /> : null}
      </div>
    );
  }
  return (
    <div className="analysis-legend">
      <div className="legend-heading">
        <strong className="legend-title">{title}</strong>
        {scaleProps ? <ScaleMenu {...scaleProps} withEnds={false} /> : null}
      </div>
      <span className="legend-unit">{unitText}</span>
      {deformationNote}
      {/* A part seen from the corner leaves more room up here than under the scale. */}
      {origin ? <span>{origin}</span> : null}
      {keys}
      {scale}
      {scaleProps ? <ScaleEndChoice {...scaleProps} /> : null}
    </div>
  );
}
