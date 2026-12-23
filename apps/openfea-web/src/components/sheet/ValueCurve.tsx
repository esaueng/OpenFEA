import type { KeyboardEvent, PointerEvent } from "react";
import { nearestCurvePoint, type ValueCurve as Curve } from "../../valueCurve";
import { useWidth } from "./useWidth";

/** Lower where a phone has little room for it. */
const heightFor = (width: number) => (width < 460 ? 150 : 200);
const [TOP, BOTTOM, LEFT, RIGHT] = [14, 36, 50, 14];
const LARGE_STEP = 10;

/**
 * One value over a frequency or a time, and a slider along it. `reading` says what
 * a point holds, `onRead` moves to one. With `onLeave` the pointer reads without
 * being pressed, until it goes.
 */
export function ValueCurve({ title, curve, xs, xLabel, units, index, reading, asked, hasDots = false, onRead, onLeave }: {
  title: string;
  curve: Curve;
  xs: readonly number[];
  xLabel: string;
  units: string;
  /** The point that is read; null while none is. */
  index: number | null;
  reading: (index: number) => string;
  /** What is asked of the value, in words. */
  asked?: string;
  /** A dot for each point, where only those are known. */
  hasDots?: boolean;
  onRead: (index: number) => void;
  onLeave?: () => void;
}) {
  const [frameRef, width] = useWidth();
  const height = heightFor(width);
  const [plotWidth, plotHeight] = [width - LEFT - RIGHT, height - TOP - BOTTOM];
  const x = (at: number) => LEFT + at * plotWidth;
  const y = (at: number) => TOP + (1 - at) * plotHeight;
  const last = xs.length - 1;
  const at = index ?? 0;
  const point = index === null ? undefined : curve.points[index]!;

  function readPointer({ currentTarget, clientX }: PointerEvent<SVGSVGElement>): void {
    const { left, width: drawn } = currentTarget.getBoundingClientRect();
    onRead(nearestCurvePoint(curve, (((clientX - left) / drawn) * width - LEFT) / plotWidth));
  }

  function readKey(event: KeyboardEvent): void {
    const step = event.shiftKey ? LARGE_STEP : 1;
    const next = { ArrowRight: at + step, ArrowUp: at + step, ArrowLeft: at - step, ArrowDown: at - step, PageUp: at + LARGE_STEP, PageDown: at - LARGE_STEP, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onRead(Math.max(0, Math.min(last, next)));
  }

  return (
    <figure ref={frameRef} className="value-curve">
      <figcaption>
        <strong>{title}</strong>
        <span>{index === null ? "" : reading(index)}</span>
        {asked && curve.asked === undefined ? <span>{`Asked: ${asked}, off this scale`}</span> : null}
      </figcaption>
      <svg
        width={width}
        height={height}
        role="slider"
        tabIndex={0}
        aria-label={title}
        aria-valuemin={xs[0]}
        aria-valuemax={xs[last]}
        aria-valuenow={xs[at]}
        aria-valuetext={index === null ? "Nothing is read" : reading(index)}
        onPointerDown={readPointer}
        onPointerMove={(event) => { if (onLeave || event.buttons) readPointer(event); }}
        onPointerLeave={onLeave}
        onBlur={onLeave}
        onKeyDown={readKey}
      >
        <g className="curve-axes">
          {curve.yTicks.map(({ at: place, label }) => (
            <g key={label}><line x1={LEFT} x2={width - RIGHT} y1={y(place)} y2={y(place)} /><text x={LEFT - 6} y={y(place) + 4} textAnchor="end">{label}</text></g>
          ))}
          {curve.xTicks.map(({ at: place, label }) => <text key={label} x={x(place)} y={height - BOTTOM + 15} textAnchor="middle">{label}</text>)}
          <text x={width - RIGHT} y={height - 5} textAnchor="end">{xLabel}</text>
          <text x={0} y={height - 5}>{[units && `In ${units}`, curve.logarithmic && "logarithmic scale"].filter(Boolean).join(", ")}</text>
        </g>
        {curve.asked !== undefined ? (
          <g className="curve-asked">
            <line x1={LEFT} x2={width - RIGHT} y1={y(curve.asked)} y2={y(curve.asked)} />
            <text x={width - RIGHT} y={y(curve.asked) + (curve.asked > 0.9 ? 13 : -5)} textAnchor="end">{`Asked: ${asked}`}</text>
          </g>
        ) : null}
        <g className="curve-lines">
          {point ? <line className="curve-near" x1={x(point.x)} x2={x(point.x)} y1={TOP} y2={height - BOTTOM} /> : null}
          <path d={curve.points.map((item, place) => `${place ? "L" : "M"}${x(item.x).toFixed(1)} ${y(item.y).toFixed(1)}`).join("")} />
          {hasDots ? curve.points.map((item, place) => <circle key={place} className="curve-dot" cx={x(item.x)} cy={y(item.y)} r={2.5} />) : null}
          {point ? <circle cx={x(point.x)} cy={y(point.y)} r={5} /> : null}
        </g>
      </svg>
    </figure>
  );
}
