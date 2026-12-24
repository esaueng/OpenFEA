import { memo, type KeyboardEvent, type PointerEvent } from "react";
import { nearestCurvePoint, placeOfAsked, type ValueCurve as Curve } from "../../valueCurve";
import { formatResultNumber } from "../../unitDisplay";
import { useWidth } from "./useWidth";

const [TOP, BOTTOM, RIGHT] = [14, 36, 14];
const MIN_HEIGHT = 100;
const LARGE_STEP = 10;
/** Closer together than this in pixels, dots hide the line. */
const DOT_GAP = 8;
/** About how much the words of what is asked take, for each letter and in height. */
const [LETTER, WORDS_HEIGHT] = [7, 18];

interface Drawing {
  curve: Curve;
  xLabel: string;
  /** What the values are, in which unit, and how they were read. */
  yLabel: string;
  /** What is asked of the value, in words. */
  asked?: string;
  /** A dot for each point, where only those are known. */
  hasDots?: boolean;
}

/**
 * One value over a frequency, a time or a movement, and a slider along it. `reading` says what
 * a point holds, `onRead` moves to one. With `onLeave` the pointer reads without
 * being pressed, until it goes; a finger leaves its reading until the next tap.
 */
export function ValueCurve({ title, xs, index, reading, note, onRead, onLeave, ...drawing }: Drawing & {
  title: string;
  xs: readonly number[];
  /** The point that is read; null while two results are compared. */
  index: number | null;
  reading: (index: number) => string;
  /** What stands over the numbers and is not in sight beside the curve on a narrow screen. */
  note?: string;
  onRead: (index: number) => void;
  onLeave?: () => void;
}) {
  const { curve, asked } = drawing;
  const [frameRef, width, frameHeight] = useWidth<HTMLDivElement>();
  const height = Math.max(MIN_HEIGHT, frameHeight);
  // Large values take more room beside the axis.
  const left = Math.max(50, 14 + 7 * Math.max(...curve.yTicks.map(({ label }) => label.length)));
  const { x, y } = placesIn(width, height, left);
  const last = xs.length - 1;
  const at = index ?? 0;
  const point = index === null ? undefined : curve.points[index]!;

  function readPointer({ currentTarget, clientX, clientY }: PointerEvent<SVGSVGElement>): void {
    const { left: start, top, width: drawn } = currentTarget.getBoundingClientRect();
    const scale = width / drawn;
    onRead(nearestCurvePoint(curve, ((clientX - start) * scale - left) / (width - left - RIGHT), 1 - ((clientY - top) * scale - TOP) / (height - TOP - BOTTOM)));
  }

  function readKey(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.shiftKey ? LARGE_STEP : 1;
    const next = { ArrowRight: at + step, ArrowUp: at + step, ArrowLeft: at - step, ArrowDown: at - step, PageUp: at + LARGE_STEP, PageDown: at - LARGE_STEP, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onRead(Math.max(0, Math.min(last, next)));
  }

  return (
    <figure className="value-curve">
      <figcaption>
        <strong>{title}</strong>
        <span>{index === null ? "" : reading(index)}</span>
        {asked && curve.asked === undefined ? <span>{`Asked: ${asked}, off this scale`}</span> : null}
        {note ? <span className="curve-note">{note}</span> : null}
      </figcaption>
      <div ref={frameRef} className="curve-frame">
        <svg
          width={width}
          height={height}
          role="slider"
          tabIndex={0}
          aria-label={title}
          aria-valuemin={xs[0]}
          aria-valuemax={xs[last]}
          aria-valuenow={xs[at]}
          aria-valuetext={index === null ? "None of it is shown while two results are compared" : reading(index)}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            readPointer(event);
          }}
          onPointerMove={(event) => { if (onLeave || event.buttons) readPointer(event); }}
          onPointerLeave={({ pointerType }) => { if (pointerType === "mouse") onLeave?.(); }}
          onBlur={onLeave}
          onKeyDown={readKey}
        >
          {point ? <g className="curve-lines"><line className="curve-near" x1={x(point.x)} x2={x(point.x)} y1={TOP} y2={height - BOTTOM} /></g> : null}
          <CurveDrawing {...drawing} width={width} height={height} left={left} />
          {point && !point.isCut ? <g className="curve-lines"><circle cx={x(point.x)} cy={y(point.y)} r={5} /></g> : null}
        </svg>
      </div>
    </figure>
  );
}

const placesIn = (width: number, height: number, left: number) => ({
  x: (at: number) => left + at * (width - left - RIGHT),
  y: (at: number) => TOP + (1 - at) * (height - TOP - BOTTOM)
});

/** All but the point that is read. It stays as it is while a run is played. */
const CurveDrawing = memo(function CurveDrawing({ curve, xLabel, yLabel, asked, hasDots = false, width, height, left }: Drawing & { width: number; height: number; left: number }) {
  const { x, y } = placesIn(width, height, left);
  const right = width - RIGHT;
  const { points } = curve;
  const showsDots = hasDots && (right - left) / (points.length - 1) >= DOT_GAP;
  const words = `Asked: ${asked}`;
  const { startsHere, isAbove } = placeOfAsked(curve, (words.length * LETTER) / (right - left), WORDS_HEIGHT / (height - TOP - BOTTOM));
  const anchor = startsHere ? "start" : "end";
  const notes = [yLabel, curve.logarithmic && "logarithmic scale", curve.cutAbove !== undefined && `higher than ${formatResultNumber(curve.cutAbove)} is not drawn`];
  return (
    <>
      <g className="curve-axes">
        {curve.yTicks.map(({ at, label }) => (
          <g key={label}><line x1={left} x2={right} y1={y(at)} y2={y(at)} /><text x={left - 6} y={y(at) + 4} textAnchor="end">{label}</text></g>
        ))}
        {curve.xTicks.map(({ at, label }) => <text key={label} x={x(at)} y={height - BOTTOM + 15} textAnchor="middle">{label}</text>)}
        <text x={right} y={height - 5} textAnchor="end">{xLabel}</text>
        <text x={0} y={height - 5}>{notes.filter(Boolean).join(", ")}</text>
      </g>
      {curve.asked !== undefined && curve.isAskedAlong ? (
        <g className="curve-asked">
          <line x1={x(curve.asked)} x2={x(curve.asked)} y1={TOP} y2={height - BOTTOM} />
          <text x={x(curve.asked) + (startsHere ? 5 : -5)} y={isAbove ? TOP + 11 : height - BOTTOM - 7} textAnchor={anchor}>{words}</text>
        </g>
      ) : curve.asked !== undefined ? (
        <g className="curve-asked">
          <line x1={left} x2={right} y1={y(curve.asked)} y2={y(curve.asked)} />
          <text x={startsHere ? left + 4 : right} y={y(curve.asked) + (isAbove ? -5 : 13)} textAnchor={anchor}>{words}</text>
        </g>
      ) : null}
      <g className="curve-lines">
        <path d={points.map((item, place) => (item.isCut ? "" : `${place && !points[place - 1]!.isCut ? "L" : "M"}${x(item.x).toFixed(1)} ${y(item.y).toFixed(1)}`)).join("")} />
        {showsDots ? points.map((item, place) => (item.isCut ? null : <circle key={place} className="curve-dot" cx={x(item.x)} cy={y(item.y)} r={2.5} />)) : null}
      </g>
    </>
  );
});
