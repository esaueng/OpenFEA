import { useState } from "react";
import { RUN_HISTORY_LIMIT, type Project, type Study } from "@openfea/schema";
import { formatPercent } from "../../meshConvergenceAnalysis";
import { runHistoryTable, runName, type JudgedFigures, type RunHistoryRow } from "../../runHistory";
import { SettingHelpTrigger } from "../panels/PanelChrome";

interface RunsTabProps {
  project: Project;
  study: Study;
  shownRunId?: string;
  /** The runs of which the figures that the answer judges are known. */
  judged?: ReadonlyMap<string, JudgedFigures>;
  /** The two that stand side by side now. */
  compared?: readonly string[];
  /** Sets two runs side by side, the older one first. */
  onCompare: (older: string, newer: string) => void;
  onStopComparing: () => void;
}

/** The figures of this study's finished runs, with what changed from one to the next. Two that are ticked are compared. */
export function RunsTab({ project, study, shownRunId, judged, compared, onCompare, onStopComparing }: RunsTabProps) {
  const [chosen, setChosen] = useState<readonly string[] | null>(null);
  const table = runHistoryTable(project, study.id, judged);
  if (!table.rows.length) return <p className="sheet-empty">No finished run yet. Each run leaves its figures here, with what changed since the one before it.</p>;
  const ticked = compared ?? chosen ?? (shownRunId ? [shownRunId] : []);
  const isComparable = table.rows.length > 1;
  const hasWholePart = table.rows.some(({ cells }) => cells.some((cell) => cell?.wholePart));

  function tick(runId: string): void {
    if (ticked.includes(runId)) {
      setChosen(ticked.filter((id) => id !== runId));
      if (compared) onStopComparing();
      return;
    }
    // A third one takes the place of the older of two.
    const pair = table.rows.map((row) => row.runId).filter((id) => id === runId || id === ticked.at(-1));
    setChosen(pair.length === 2 ? null : pair);
    if (pair.length === 2) onCompare(pair[1]!, pair[0]!);
  }

  return (
    <div className="runs-tab">
      <table className="sheet-table" aria-label="Runs of this study, newest first">
        <thead>
          <tr>
            <th scope="col">Run <SettingHelpTrigger helpId="runHistory" /></th>
            {isComparable ? <th scope="col">Compare</th> : null}
            <th scope="col">What changed</th>
            {table.columns.map((column) => <th key={column.id} scope="col" className="is-number">{column.label}{column.units && <small>{column.units}</small>}</th>)}
            <th scope="col" className="is-number">Nodes</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <RunRow key={row.runId} row={row} name={runName(project, { studyId: study.id, runId: row.runId }, study.id)} shown={row.runId === shownRunId} ticked={isComparable ? ticked.includes(row.runId) : null} onTick={() => tick(row.runId)} />
          ))}
        </tbody>
      </table>
      <p className="muted">
        {isComparable
          ? `Tick two runs to see them side by side. The latest runs keep their pictures in this browser, and all keep these figures, up to ${RUN_HISTORY_LIMIT} runs for each study.`
          : "Change the setup and run again to see here what it did to the result."}
        {hasWholePart ? " Where “whole part” stands, the stress away from a sharp corner or held edge is not known any more." : null}
      </p>
    </div>
  );
}

function RunRow({ row, name, shown, ticked, onTick }: { row: RunHistoryRow; name: string; shown: boolean; ticked: boolean | null; onTick: () => void }) {
  const about = [formatRunTime(row.finishedAt), ...(shown ? ["shown on the part"] : []), ...(row.fromFile ? ["from file"] : [])];
  return (
    <tr aria-current={shown || undefined}>
      <th scope="row">{name}<small>{about.join(" · ")}</small></th>
      {ticked === null ? null : <td><label className="run-tick"><input type="checkbox" aria-label={`Compare ${name}`} checked={ticked} onChange={onTick} /></label></td>}
      <td>{runNotes(row).map((note) => <p key={note}>{note}</p>)}</td>
      {row.cells.map((cell, index) => (
        <td key={index} className="is-number">
          {cell?.value ?? "--"}
          {cell?.wholePart ? <small>whole part</small> : null}
          {cell?.change ? <small>{cell.change}</small> : null}
        </td>
      ))}
      <td className="is-number">{row.nodes?.toLocaleString() ?? "--"}</td>
    </tr>
  );
}

function runNotes(row: RunHistoryRow): string[] {
  return [
    ...(row.setupChanges === null ? ["First run"] : row.setupChanges.length ? row.setupChanges : ["Same setup as the run before"]),
    ...(row.caseName ? [`Figures of ${row.caseName}`] : []),
    ...(row.loadFraction !== undefined ? [`The part gave way at ${formatPercent(row.loadFraction)} of the load, and the figures are from the last state that held`] : [])
  ];
}

function formatRunTime(iso: string): string {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? "Unknown time" : time.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
