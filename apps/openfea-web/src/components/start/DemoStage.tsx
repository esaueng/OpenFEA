import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Pause, Play } from "lucide-react";
import { REDUCED_MOTION_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import type { SampleAnalysisType, SampleModelId } from "../../lib/api";
import { Gauge } from "../Gauge";
import { sampleAnalysisOptionFor } from "../sampleAnalysisOptions";
import { sampleOptionFor } from "../sampleOptions";
import { DEMOS, farthestAt, type Demo, type Plot, type Reading } from "./demos";
import { PartPicture } from "./PartPicture";
import { FINE, type Pose } from "./partShapes";
import { useClock } from "./useClock";
import "../../styles/demo.css";
import "../../styles/slider.css";

interface DemoStageProps {
  type: SampleAnalysisType;
  /** Something loads, which gets the computer for itself. */
  isWaiting: boolean;
  /** Where its slider is. */
  value: number;
  onChange: (value: number) => void;
  /** Opens the sample it shows. It takes the load that was set here. */
  onOpen: (sample: SampleModelId, type: SampleAnalysisType, load?: number) => void;
}

const PICTURE = { width: 760, height: 470 };
/** How long the load takes to come on, in seconds. */
const COMES_ON = 0.7;
const eased = (share: number) => 1 - (1 - Math.min(1, share)) ** 3;

/** One question answered on a part of its own, which follows a slider and a pull at its arrow. */
export function DemoStage(props: DemoStageProps) {
  // Each question starts its own picture, which fades in over the ground they share.
  return (
    <section className="demo-stage" aria-label="Try it on a sample">
      <Stage key={props.type} {...props} />
    </section>
  );
}

function Stage({ type, isWaiting, value, onChange, onOpen }: DemoStageProps) {
  const demo = DEMOS[type];
  const { slider: { name, min, max, step, text }, sample, plays } = demo;
  const reading = demo.read(value);
  const share = (value - min) / (max - min);
  const at = (share: number) => Math.min(max, Math.max(min, Math.round((min + share * (max - min)) / step) * step));
  const { question } = sampleAnalysisOptionFor(type);
  const sampleName = sampleOptionFor(sample).shortTitle;
  const [isPaused, setPaused] = useState(false);
  const isStill = useMediaQuery(REDUCED_MOTION_QUERY);
  return (
    <>
      <MovingPart demo={demo} value={value} share={share} isPaused={isPaused || isWaiting} isStill={isStill} onPull={(share) => onChange(at(share))} />
      <div className="demo-strip">
        <Figure reading={reading} plot={demo.plot?.(value)} />
        <p className="demo-words">
          {reading.words}
          <small>{demo.part}. Estimated with a formula, and a run solves the part itself.</small>
        </p>
        <div className="demo-slider">
          <p><span>{name}</span> <strong>{text(value)}</strong></p>
          <div className="load-slider-track" style={{ "--at": share.toFixed(4), "--limit": 2 } as CSSProperties}>
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              value={value}
              aria-label={name}
              aria-valuetext={`${text(value)}. ${reading.caption}: ${reading.figure}. ${reading.words}`}
              onChange={({ currentTarget }) => onChange(Number(currentTarget.value))}
            />
          </div>
        </div>
        <button className="secondary" type="button" aria-label={`Open this sample: ${sampleName}. ${question}`} onClick={() => onOpen(sample, type, demo.load?.(value))}>Open this sample</button>
      </div>
      {plays && !isStill ? (
        <button className="icon-button demo-pause" type="button" aria-label={isPaused ? "Play" : "Pause"} title={isPaused ? "Play" : "Pause"} onClick={() => setPaused(!isPaused)}>
          {isPaused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
        </button>
      ) : null}
    </>
  );
}

interface MovingPartProps {
  demo: Demo;
  value: number;
  share: number;
  isPaused: boolean;
  isStill: boolean;
  onPull: (share: number) => void;
}

/** Only this is drawn anew as time goes by. */
function MovingPart({ demo, value, share, isPaused, isStill, onPull }: MovingPartProps) {
  const holder = useRef<HTMLDivElement>(null);
  const isSeen = useIsSeen(holder);
  const { plays, arrow, slider: { min, max } } = demo;
  // While the workspace loads, the page is mounted anew. Then it is not to look as if it began once more.
  const [isKept] = useState(isPaused);
  const [hasComeOn, setComeOn] = useState(isKept);
  const time = useClock(isSeen && !isStill && (plays ? !isPaused : !hasComeOn), plays === "anew" ? value : null);
  useEffect(() => { if (time > COMES_ON) setComeOn(true); }, [time]);
  const grown = isStill || hasComeOn || isPaused || plays === "anew" ? 1 : eased(time / COMES_ON);
  const poseAt = (value: number) => (isStill && plays ? demo.pose(value, farthestAt((time) => demo.pose(value, time))) : demo.pose(value, time));
  const isPulled = arrow.longest !== undefined;
  return (
    <div className="demo-picture" data-kept={isKept || undefined} ref={holder}>
      <PartPicture
        sample={demo.sample}
        pose={scaled(poseAt(value), grown)}
        detail={FINE}
        {...PICTURE}
        arrow={arrow}
        pull={isPulled ? { share: share * grown, poseAt: (share) => poseAt(min + share * (max - min)), onPull } : undefined}
      />
    </div>
  );
}

const scaled = ({ aside, tint }: Pose, by: number): Pose => (by === 1 ? { aside, tint } : { aside: (at) => aside(at) * by, tint: (at, off) => tint(at, off) * by });

/** Nothing moves where nobody looks. */
function useIsSeen(element: { current: HTMLElement | null }): boolean {
  const [isSeen, setSeen] = useState(true);
  useEffect(() => {
    if (!element.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setSeen(entry?.isIntersecting ?? true));
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element]);
  return isSeen;
}

/** The text beside it says the same, so this is only to be seen. */
function Figure({ reading: { figure, caption, verdict }, plot }: { reading: Reading; plot?: Plot }) {
  if (verdict) {
    const [found, asked = ""] = caption.split(", ");
    return <Gauge reading={{ found: figure, caption: found!, asked, position: verdict.position, tone: verdict.isYes ? "live" : "past", isSettled: false }} />;
  }
  return (
    <div className="demo-figure" aria-hidden="true">
      {plot ? <PlotLine {...plot} /> : null}
      <strong>{figure}</strong>
      <small>{caption}</small>
    </div>
  );
}

const BOX = { width: 120, height: 44, points: 60 };

function PlotLine({ line, at }: Plot) {
  const point = (across: number) => `${(across * BOX.width).toFixed(1)},${((1 - line(across)) * BOX.height).toFixed(1)}`;
  const [x, y] = at === undefined ? [] : point(at).split(",");
  return (
    <svg viewBox={`-6 -6 ${BOX.width + 12} ${BOX.height + 12}`}>
      <path className="ground" d={`M0 ${BOX.height}H${BOX.width}`} />
      <path d={`M${Array.from({ length: BOX.points + 1 }, (_, index) => point(index / BOX.points)).join("L")}`} />
      {at === undefined ? null : <circle cx={x} cy={y} r="4.5" />}
    </svg>
  );
}
