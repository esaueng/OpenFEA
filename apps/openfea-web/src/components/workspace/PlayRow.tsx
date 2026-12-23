import { useMemo, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { swingName, type Positions } from "../../state/positions";
import { REPORT_CAPTURE_BUSY_TITLE } from "../../state/resultView";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState, type Workspace } from "../../state/workspace";
import type { WorkspaceState } from "../../state/workspaceState";
import { formatSeconds } from "../panels/PanelChrome";
import { MenuButton, type PopupMenuItem } from "../ui/PopupMenu";
import "../../styles/play.css";

const SPEEDS = [6, 12, 24];
const LARGE_STEP = 10;

/** Under the part, for every result that has more than one position: the moments of a load over time, or the swing of a shape. */
export function PlayRow() {
  const { select } = useWorkspace();
  const positions = useWorkspaceState(select.positions);
  return positions ? <PlayControls key={positions.kind} positions={positions} /> : null;
}

function PlayControls({ positions }: { positions: Positions }) {
  const workspace = useWorkspace();
  const { playback, viewer } = workspace;
  const { ordinal, playing, fps, reverseLoop, preparing, busy } = useWorkspaceState(useMemo(() => playData(workspace), [workspace]), shallowEqual);
  const row = useRef<HTMLDivElement>(null);
  /** The control that the Tab key comes to. The arrows go to the others. */
  const [stop, setStop] = useState("play");

  const { frameIndexes } = positions;
  const last = frameIndexes.length - 1;
  const position = Math.min(last, Math.floor(ordinal));
  const moments = positions.kind === "moments" ? positions : null;
  const largest = moments?.largest ?? null;
  const text = moments ? formatSeconds(moments.seconds[position]!) : swingName(position, frameIndexes.length);
  const count = moments ? `${position + 1} of ${frameIndexes.length}` : null;

  const show = (next: number) => {
    viewer.setPlainView(null);
    playback.pause();
    playback.showFrame(frameIndexes[Math.max(0, Math.min(last, next))]!);
  };

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const { target, key } = event;
    if (event.altKey || event.ctrlKey || event.metaKey || !(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
    const step = event.shiftKey ? LARGE_STEP : 1;
    const moves: Record<string, number> = { ArrowLeft: position - step, ArrowRight: position + step, Home: 0, End: last };
    if (target instanceof HTMLInputElement && key in moves) {
      event.preventDefault();
      return show(moves[key]!);
    }
    const controls = [...row.current!.querySelectorAll<HTMLElement>("[data-stop]")];
    const at = controls.indexOf(target);
    const beside: Record<string, number> = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1, Home: 0, End: controls.length - 1 };
    if (at < 0 || !(key in beside)) return;
    event.preventDefault();
    controls[(beside[key]! + controls.length) % controls.length]!.focus();
  }

  const stopAt = (id: string) => ({ "data-stop": id, tabIndex: stop === id ? 0 : -1 });
  const jump = (id: string, target: number, label: string, short: string) => (
    <button type="button" {...stopAt(id)} aria-pressed={!playing && position === target} aria-label={label} title={formatSeconds(moments!.seconds[target]!)} disabled={busy} onClick={() => show(target)}>
      {short}<span>{label.slice(short.length)}</span>
    </button>
  );
  const speeds = (): PopupMenuItem[] => [
    ...SPEEDS.map((speed): PopupMenuItem => ({ id: `${speed}`, label: `${speed} fps`, role: "menuitemradio", checked: speed === fps, run: () => playback.setFps(speed) })),
    ...(moments ? [{ id: "back", label: "Back and forth", role: "menuitemcheckbox", checked: reverseLoop, run: () => playback.setReverseLoop(!reverseLoop) } as const] : [])
  ];

  return (
    <div className="play-row">
      <div ref={row} role="toolbar" aria-label={moments ? "Moments of the run" : "Swing of the shape"} title={busy ? REPORT_CAPTURE_BUSY_TITLE : undefined} onKeyDown={handleKeyDown} onFocus={({ target }: FocusEvent<HTMLElement>) => { if (target.dataset.stop) setStop(target.dataset.stop); }}>
        <div className="play-buttons">
          {moments ? <button type="button" {...stopAt("before")} aria-label="Moment before" title="Moment before" disabled={busy} onClick={() => show(position ? position - 1 : last)}><ChevronLeft size={16} aria-hidden="true" /></button> : null}
          <button type="button" {...stopAt("play")} aria-label={playing ? "Pause" : "Play"} title={preparing ? "Preparing smooth playback" : playing ? "Pause" : "Play"} aria-busy={preparing || undefined} disabled={busy} onClick={playback.toggle}>
            {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
          </button>
          {moments ? <button type="button" {...stopAt("after")} aria-label="Moment after" title="Moment after" disabled={busy} onClick={() => show(position === last ? 0 : position + 1)}><ChevronRight size={16} aria-hidden="true" /></button> : null}
        </div>
        <span className="range-field play-slider" style={{ "--play-mark": (largest ?? 0) / last } as CSSProperties}>
          <input {...stopAt("slider")} type="range" aria-label={moments ? "Moment" : "Swing"} aria-valuetext={[text, count].filter(Boolean).join(", ")} min="0" max={last} step={playing ? "0.01" : "1"} value={ordinal} style={{ "--range-progress": `${(ordinal / last) * 100}%` } as CSSProperties} disabled={busy} onChange={(event) => show(Math.round(Number(event.currentTarget.value)))} />
          {largest !== null ? <i title={`Largest movement, ${formatSeconds(moments!.seconds[largest]!)}`} /> : null}
        </span>
        <span className={moments ? "play-text moment" : "play-text"} aria-hidden="true"><strong>{text}</strong>{count ? <span>{count}</span> : null}</span>
        {moments ? (
          <div className="play-jumps" role="group" aria-label="Moments that count">
            {largest !== null ? jump("largest", largest, "Largest swing", "Largest") : null}
            {jump("last", last, "Last", "Last")}
          </div>
        ) : null}
        <MenuButton {...stopAt("speed")} className="play-speed" label={`Speed, ${Math.round(fps)} pictures a second`} title="Speed" menuLabel="Speed" items={speeds} disabled={busy}>
          <span>{Math.round(fps)} fps</span>
          <ChevronDown size={14} aria-hidden="true" />
        </MenuButton>
      </div>
    </div>
  );
}

function playData({ select }: Workspace) {
  return (state: WorkspaceState) => ({
    ordinal: select.visualOrdinalPosition(state),
    playing: state.playback.playing,
    fps: state.playback.fps,
    reverseLoop: state.playback.reverseLoop,
    preparing: state.playback.cache.status === "preparing",
    busy: state.exports.capturing
  });
}
