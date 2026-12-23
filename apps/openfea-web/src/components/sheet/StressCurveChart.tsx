import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { stressBeyond } from "../../stressCurve";
import { formatDisplayNumber, formatLength, formatStress, lengthForUnits, stressForUnits, type UnitSystem } from "../../unitDisplay";
import { spreadLabels, ticksUpTo, type StressLine } from "./stressLines";

const HEIGHT = 200;
const [TOP, BOTTOM, LEFT, LABEL_GAP] = [16, 34, 46, 15];
/** From coarse to fine, so that the lines are told apart without a color. */
const DASHES = ["1 8", "1 4", "6 4", undefined];

/**
 * The highest stress that lies at least so far from a place, one line for each
 * mesh. The line where judging starts can be dragged and moved with the arrow
 * keys, once `mayMove` lets it: `onMove` follows it, `onMoved` says that it was
 * let go, `onCancel` that it goes back to where it was.
 */
export function StressCurveChart({ lines, endMm, line, placeName, unitSystem }: {
  lines: readonly StressLine[];
  /** Where the scale ends. */
  endMm: number;
  line?: { mm: number; mayMove: () => boolean; onMove: (mm: number) => void; onMoved: (mm: number) => void; onCancel: () => void };
  /** As it follows "from". */
  placeName: string;
  unitSystem: UnitSystem;
}) {
  const [frameRef, width] = useWidth();
  const plotRef = useRef<SVGRectElement>(null);
  const isDragged = useRef(false);
  const isMoved = useRef(false);
  const [near, setNear] = useState<number>();

  const right = width - (width < 460 ? 76 : 104);
  const highest = Math.max(...lines.map(({ curve, units }) => stressForUnits(curve.steps[0]!.stress, units, unitSystem).value)) * 1.04 || 1;
  const lengthUnit = lengthForUnits(1, "mm", unitSystem);
  const stressUnit = stressForUnits(1, lines[0]!.units, unitSystem).units;
  const x = (mm: number) => LEFT + (Math.min(mm, endMm) / endMm) * (right - LEFT);
  const y = (stress: number) => HEIGHT - BOTTOM - (stress / highest) * (HEIGHT - BOTTOM - TOP);
  const stressAt = ({ curve, units }: StressLine, mm: number) => stressForUnits(stressBeyond(curve, mm).stress, units, unitSystem).value;
  const labelAt = spreadLabels(lines.map((one) => y(stressAt(one, endMm))), LABEL_GAP, HEIGHT - BOTTOM);
  // A round step of about a hundredth of the scale.
  const step = ticksUpTo(endMm * lengthUnit.value, 100)[1]!;
  const rounded = (mm: number) => Math.round((mm * lengthUnit.value) / step) * step / lengthUnit.value;
  const clamped = (mm: number) => Number(Math.min(endMm, rounded(Math.max(0, mm))).toPrecision(9));

  function pointed(event: PointerEvent): number {
    const plot = plotRef.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - plot.left) / plot.width)) * endMm;
  }

  function moveTo(mm: number): void {
    isMoved.current = true;
    line!.onMove(clamped(mm));
  }

  function moveByKey(event: KeyboardEvent): void {
    if (!line) return;
    if (event.key === "Escape" && (isDragged.current || isMoved.current)) {
      // It takes the move back, and only the next one closes the table.
      event.stopPropagation();
      cancel();
      return;
    }
    const by = step / lengthUnit.value;
    const next = { ArrowLeft: line.mm - by, ArrowDown: line.mm - by, ArrowRight: line.mm + by, ArrowUp: line.mm + by, PageDown: line.mm - 10 * by, PageUp: line.mm + 10 * by, Home: 0, End: endMm }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    if (isMoved.current || line.mayMove()) moveTo(next);
  }

  /** One step to undo for a whole drag, or for as long as a key is held. */
  function letGo(): void {
    isDragged.current = false;
    if (isMoved.current) line!.onMoved(line!.mm);
    isMoved.current = false;
  }

  function cancel(): void {
    isDragged.current = false;
    if (isMoved.current) line!.onCancel();
    isMoved.current = false;
  }

  const readAt = near ?? line?.mm;
  return (
    <figure ref={frameRef} className="stress-curve">
      <figcaption>
        <strong>{`Highest stress by distance from ${placeName}`}</strong>
        <span className="curve-reading">{readAt === undefined ? "" : `From ${formatLength(readAt, "mm", unitSystem)} on: ${lines.map((one) => formatDisplayNumber(stressAt(one, readAt))).join(", ")} ${stressUnit}${lines.length > 1 ? ", coarse to fine" : ""}`}
        </span>
      </figcaption>
      <svg width={width} height={HEIGHT} role="group" aria-label={`Highest stress in ${stressUnit} that lies at least so far from ${placeName}, one line for each mesh`}>
        <defs>
          <pattern id="not-judged-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" /></pattern>
        </defs>
        <g className="curve-axes" aria-hidden="true">
          {ticksUpTo(highest, 4).map((tick) => (
            <g key={tick}><line x1={LEFT} x2={right} y1={y(tick)} y2={y(tick)} /><text x={LEFT - 6} y={y(tick) + 4} textAnchor="end">{formatDisplayNumber(tick)}</text></g>
          ))}
          <text x={LEFT - 6} y={10} textAnchor="end">{stressUnit}</text>
          {ticksUpTo(endMm * lengthUnit.value, width < 460 ? 4 : 7).map((tick) => <text key={tick} x={x(tick / lengthUnit.value)} y={HEIGHT - BOTTOM + 15} textAnchor="middle">{formatDisplayNumber(tick)}</text>)}
          <text x={right} y={HEIGHT - 4} textAnchor="end">{`Distance, ${lengthUnit.units}`}</text>
        </g>
        {line ? (
          <g className="curve-zone" aria-hidden="true">
            <rect x={LEFT} y={TOP} width={x(line.mm) - LEFT} height={HEIGHT - BOTTOM - TOP} />
            <rect x={LEFT} y={TOP} width={x(line.mm) - LEFT} height={HEIGHT - BOTTOM - TOP} fill="url(#not-judged-hatch)" />
          </g>
        ) : null}
        <g className="curve-lines" aria-hidden="true">
          {lines.map((one, index) => {
            const steps = one.curve.steps.filter(({ fromMm }) => fromMm <= endMm);
            const values = steps.map(({ stress }) => y(stressForUnits(stress, one.units, unitSystem).value));
            const last = values.at(-1)!;
            return (
              <g key={one.nodes}>
                <path d={`M${LEFT} ${values[0]}${steps.slice(1).map(({ fromMm }, at) => `H${x(fromMm)}V${values[at + 1]}`).join("")}H${right}`} strokeDasharray={DASHES[DASHES.length - lines.length + index]} />
                <path className="curve-leader" d={`M${right} ${last}L${right + 10} ${labelAt[index]}`} />
                <text x={right + 13} y={labelAt[index]! + 4}>{`${one.nodes.toLocaleString()}${width < 460 ? "" : " nodes"}`}</text>
              </g>
            );
          })}
          {near !== undefined ? <line className="curve-near" x1={x(near)} x2={x(near)} y1={TOP} y2={HEIGHT - BOTTOM} /> : null}
        </g>
        <rect ref={plotRef} className="curve-hit" x={LEFT} y={TOP} width={right - LEFT} height={HEIGHT - BOTTOM - TOP} onPointerMove={(event) => setNear(pointed(event))} onPointerLeave={() => setNear(undefined)} />
        {line ? (
          <g
            className="curve-judged"
            role="slider"
            tabIndex={0}
            aria-label="Judge the stress from"
            aria-valuemin={0}
            aria-valuemax={formatNumber(endMm * lengthUnit.value)}
            aria-valuenow={formatNumber(line.mm * lengthUnit.value)}
            aria-valuetext={formatLength(line.mm, "mm", unitSystem)}
            transform={`translate(${x(line.mm)} 0)`}
            onPointerDown={(event) => {
              event.currentTarget.focus();
              if (!line.mayMove()) return;
              isDragged.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => { if (isDragged.current) moveTo(pointed(event)); }}
            onPointerUp={letGo}
            onPointerCancel={cancel}
            onKeyDown={moveByKey}
            onKeyUp={letGo}
            onBlur={letGo}
          >
            <rect className="curve-grip" x={-14} y={TOP - 4} width={28} height={HEIGHT - BOTTOM - TOP + 8} />
            <line y1={TOP - 4} y2={HEIGHT - BOTTOM} />
            <rect className="curve-knob" x={-5} y={(HEIGHT - BOTTOM + TOP) / 2 - 12} width={10} height={24} rx={3} />
            <text x={x(line.mm) > right - 110 ? -8 : 8} y={TOP + 6} textAnchor={x(line.mm) > right - 110 ? "end" : "start"}>{`judged from ${formatLength(line.mm, "mm", unitSystem)}`}</text>
          </g>
        ) : null}
      </svg>
    </figure>
  );
}

const formatNumber = (value: number) => Number(value.toPrecision(4));

function useWidth() {
  const ref = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(560);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(260, Math.floor(entry!.contentRect.width))));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}
