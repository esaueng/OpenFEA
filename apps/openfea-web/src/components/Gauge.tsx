import { useEffect, useRef, useState } from "react";
import { matchesMedia, REDUCED_MOTION_QUERY } from "../hooks/useMediaQuery";
import type { GaugeReading } from "../state/goalGauge";
import "../styles/gauge.css";

const RADIUS = 46;
const MIDDLE = { x: 56, y: 54 };
/** The scale is half a circle: missed at the left, met at the right, and the goal at the top. */
const at = (position: number, radius = RADIUS) => {
  const angle = Math.PI * (1 - position);
  return { x: MIDDLE.x + radius * Math.cos(angle), y: MIDDLE.y - radius * Math.sin(angle) };
};
function arc(from: number, to: number): string {
  const [start, end] = [at(from), at(to)];
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${RADIUS} ${RADIUS} 0 0 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}
/** The ends of the two halves stay apart by the mark of the goal. */
const GAP = 0.014;

/** How far something is that is worked out. */
export function ProgressGauge({ share }: { share: number }) {
  return (
    <div className="answer-gauge" data-tone="busy" aria-hidden="true">
      <svg viewBox="0 0 112 62">
        <path className="gauge-track" d={arc(0, 1)} />
        <path className="gauge-fill" d={arc(0, 1)} pathLength={1} strokeDasharray={`${Math.max(0.001, share)} 1`} />
      </svg>
      <strong>{Math.round(share * 100)}%</strong>
    </div>
  );
}

/** A figure beside what is asked of it. */
export function Gauge({ reading: { found, caption, asked, position, tone, isSettled } }: { reading: GaugeReading }) {
  const isRolling = tone !== "live" && tone !== "past" && tone !== "before";
  const text = useRolling(found, isRolling);
  return (
    <div className="answer-gauge" data-tone={tone} aria-hidden="true">
      <svg viewBox="0 0 112 62">
        <path className="gauge-miss" d={arc(0, 0.5 - GAP)} />
        <path className="gauge-meet" d={arc(0.5 + GAP, 1)} />
        <line className="gauge-goal" x1={at(0.5, RADIUS - 6).x} y1={at(0.5, RADIUS - 6).y} x2={at(0.5, RADIUS + 6).x} y2={at(0.5, RADIUS + 6).y} />
        {position === null ? null : (
          <g className="gauge-needle" style={{ transform: `rotate(${(position * 180).toFixed(2)}deg)`, transformOrigin: `${MIDDLE.x}px ${MIDDLE.y}px` }}>
            <circle className={isSettled ? "settled" : undefined} cx={MIDDLE.x - RADIUS} cy={MIDDLE.y} r="6" />
          </g>
        )}
      </svg>
      <strong>{text}</strong>
      <small>{caption}, <span>{asked}</span></small>
    </div>
  );
}

const ROLL_MS = 520;

/** Counts from the figure before to this one, and ends at its very text. Figures that follow a hand are there at once. */
function useRolling(text: string, isOn: boolean): string {
  const [shown, setShown] = useState(text);
  const before = useRef<number | null>(null);
  useEffect(() => {
    const [, digits = "", unit = ""] = /^([\d,]+(?:\.\d+)?)(.*)$/.exec(text) ?? [];
    const end = digits ? Number(digits.replaceAll(",", "")) : Number.NaN;
    const start = before.current ?? 0;
    before.current = Number.isFinite(end) ? end : null;
    if (!isOn || !Number.isFinite(end) || start === end || matchesMedia(REDUCED_MOTION_QUERY)) return setShown(text);
    const decimals = digits.split(".")[1]?.length ?? 0;
    let frame = 0;
    let from: number | null = null;
    const step = (now: number) => {
      from ??= now;
      const done = Math.min(1, (now - from) / ROLL_MS);
      if (done === 1) return setShown(text);
      setShown(`${(start + (end - start) * (1 - (1 - done) ** 3)).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${unit}`);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [isOn, text]);
  return shown;
}
