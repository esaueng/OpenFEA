import { useState } from "react";
import { RUN_HISTORY_LIMIT, type Project, type Study } from "@openfea/schema";
import { formatPercent } from "../../../meshConvergenceAnalysis";
import { comparableStudies, runHistoryRow, runHistoryTable, runRecordsOf, type RunHistoryRow, type RunHistoryTable } from "../../../runHistory";
import { Collapsible } from "../PanelChrome";
import "../../../styles/results.css";

/** Runs listed before the rest is asked for. */
const RECENT_RUNS = 5;

/** The figures of this study's finished runs, with what changed from one to the next. */
export function RunHistory({ project, study }: { project: Project; study: Study }) {
  const [showAll, setShowAll] = useState(false);
  const [comparedId, setComparedId] = useState("");
  const table = runHistoryTable(project, study.id);
  const [latest, ...earlier] = table.rows;
  if (!latest) return null;
  const others = comparableStudies(project, study);
  const compared = others.find((other) => other.id === comparedId);
  const shownEarlier = showAll ? earlier : earlier.slice(0, RECENT_RUNS - 1);
  return (
    <Collapsible title="Run history" subtitle={historySubtitle(table)} helpId="runHistory">
      {others.length > 0 && (
        <label className="field">
          <span>Compare with another study</span>
          <select value={compared?.id ?? ""} onChange={(event) => setComparedId(event.currentTarget.value)}>
            <option value="">None</option>
            {others.map((other) => <option key={other.id} value={other.id}>{other.name}</option>)}
          </select>
        </label>
      )}
      {compared && <p className="muted">{`${compared.name} is compared with the latest run of this study, every other run with the one before it.`}</p>}
      <table className="run-history" aria-label="Runs of this study, newest first">
        <thead>
          <tr>
            {table.columns.map((column) => <th key={column.id} scope="col">{column.label}{column.units && <small>{column.units}</small>}</th>)}
          </tr>
        </thead>
        <RunRows row={latest} name="Latest" />
        {compared && <RunRows row={comparedRow(project, study, compared, table)} name={compared.name} unchanged="No listed setting differs from this study's latest run" />}
        {shownEarlier.map((row) => <RunRows key={row.runId} row={row} />)}
      </table>
      {shownEarlier.length < earlier.length && <button className="text-button" type="button" onClick={() => setShowAll(true)}>{`Show all ${table.rows.length} runs`}</button>}
      <p className="muted">
        {earlier.length
          ? `Only the latest run can be shown on the model. Earlier runs keep these figures, up to ${RUN_HISTORY_LIMIT} runs for each study.`
          : "Change the setup and run again to see here what it did to the result."}
      </p>
    </Collapsible>
  );
}

function comparedRow(project: Project, study: Study, compared: Study, table: RunHistoryTable): RunHistoryRow {
  return runHistoryRow(runRecordsOf(project, compared.id).at(-1)!, runRecordsOf(project, study.id).at(-1), table.columns, project.unitSystem);
}

function RunRows({ row, name, unchanged = "Same setup as the run before" }: { row: RunHistoryRow; name?: string; unchanged?: string }) {
  const time = formatRunTime(row.finishedAt);
  const notes = runNotes(row, unchanged);
  const about = [...(name ? [time] : []), ...(row.fromFile ? ["from file"] : []), ...(row.nodes !== undefined ? [`${row.nodes.toLocaleString()} nodes`] : [])];
  return (
    <tbody>
      <tr>
        <th scope="rowgroup" colSpan={row.cells.length}>{name ?? time} <small>{about.join(" · ")}</small></th>
      </tr>
      <tr>
        {row.cells.map((cell, index) => <td key={index}>{cell?.value ?? "--"}{cell?.change && <small>{cell.change}</small>}</td>)}
      </tr>
      {notes.length > 0 && (
        <tr>
          <td colSpan={row.cells.length}><ul>{notes.map((note) => <li key={note}>{note}</li>)}</ul></td>
        </tr>
      )}
    </tbody>
  );
}

function runNotes(row: RunHistoryRow, unchanged: string): string[] {
  return [
    ...(row.caseName ? [`Figures of ${row.caseName}`] : []),
    ...(row.loadFraction !== undefined ? [`The part gave way at ${formatPercent(row.loadFraction)} of the load, and the figures are from the last state that held`] : []),
    ...(row.setupChanges?.length === 0 ? [unchanged] : row.setupChanges ?? [])
  ];
}

/** "3 runs · peak stress −18%": the answer to the last change without opening the table. */
function historySubtitle({ columns, rows }: RunHistoryTable): string {
  const count = `${rows.length} ${rows.length === 1 ? "run" : "runs"}`;
  const change = rows[0]?.cells[0]?.change;
  return change && change !== "same" ? `${count} · ${columns[0]!.label.toLowerCase()} ${change}` : count;
}

function formatRunTime(iso: string): string {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? "Unknown time" : time.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
