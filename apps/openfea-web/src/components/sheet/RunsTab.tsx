import { useState } from "react";
import { RUN_HISTORY_LIMIT, type Project, type Study } from "@openfea/schema";
import { formatLoadReached } from "../../resultAssessment";
import { comparableStudies, runHistoryRow, runHistoryTable, runRecordsOf, type RunHistoryRow } from "../../runHistory";
import { SettingHelpTrigger } from "../panels/PanelChrome";

/** The figures of this study's finished runs, with what changed from one to the next. */
export function RunsTab({ project, study, shownRunId }: { project: Project; study: Study; shownRunId?: string }) {
  const [comparedId, setComparedId] = useState("");
  const table = runHistoryTable(project, study.id);
  const latest = runRecordsOf(project, study.id).at(-1);
  if (!latest) return <p className="sheet-empty">No finished run yet. Each run leaves its figures here, with what changed since the one before it.</p>;
  const others = comparableStudies(project, study);
  const compared = others.find((other) => other.id === comparedId);
  return (
    <div className="runs-tab">
      {others.length > 0 && (
        <label className="sheet-choice">
          <span>Compare with another study</span>
          <select value={compared?.id ?? ""} onChange={(event) => setComparedId(event.currentTarget.value)}>
            <option value="">None</option>
            {others.map((other) => <option key={other.id} value={other.id}>{other.name}</option>)}
          </select>
        </label>
      )}
      <table className="sheet-table" aria-label="Runs of this study, newest first">
        <thead>
          <tr>
            <th scope="col">Run <SettingHelpTrigger helpId="runHistory" /></th>
            <th scope="col">What changed</th>
            {table.columns.map((column) => <th key={column.id} scope="col" className="is-number">{column.label}{column.units && <small>{column.units}</small>}</th>)}
            <th scope="col" className="is-number">Nodes</th>
          </tr>
        </thead>
        <tbody>
          {compared && (
            <RunRow
              row={runHistoryRow(runRecordsOf(project, compared.id).at(-1)!, latest, table.columns, project.unitSystem)}
              name={compared.name}
              unchanged="No listed setting differs from this study's latest run"
            />
          )}
          {table.rows.map((row) => <RunRow key={row.runId} row={row} shown={row.runId === shownRunId} />)}
        </tbody>
      </table>
      <p className="muted">
        {[
          ...(compared ? [`${compared.name} is compared with the latest run of this study, every other run with the one before it.`] : []),
          table.rows.length > 1
            ? `Only the latest run can be shown on the part. Earlier runs keep these figures, up to ${RUN_HISTORY_LIMIT} runs for each study.`
            : "Change the setup and run again to see here what it did to the result."
        ].join(" ")}
      </p>
    </div>
  );
}

function RunRow({ row, name, shown = false, unchanged = "Same setup as the run before" }: { row: RunHistoryRow; name?: string; shown?: boolean; unchanged?: string }) {
  const time = formatRunTime(row.finishedAt);
  const about = [...(name ? [time] : []), ...(shown ? ["shown on the part"] : []), ...(row.fromFile ? ["from file"] : [])];
  return (
    <tr aria-current={shown || undefined}>
      <th scope="row">{name ?? time}{about.length > 0 && <small>{about.join(" · ")}</small>}</th>
      <td>{runNotes(row, unchanged).map((note) => <p key={note}>{note}</p>)}</td>
      {row.cells.map((cell, index) => <td key={index} className="is-number">{cell?.value ?? "--"}{cell?.change && <small>{cell.change}</small>}</td>)}
      <td className="is-number">{row.nodes?.toLocaleString() ?? "--"}</td>
    </tr>
  );
}

function runNotes(row: RunHistoryRow, unchanged: string): string[] {
  return [
    ...(row.setupChanges === null ? ["First run"] : row.setupChanges.length ? row.setupChanges : [unchanged]),
    ...(row.caseName ? [`Figures of ${row.caseName}`] : []),
    ...(row.loadFraction !== undefined ? [`Solved up to ${formatLoadReached(row.loadFraction)} of the load, ${row.isUnreal ? "so it has no figures" : "and the figures are from the last state that held"}`] : [])
  ];
}

function formatRunTime(iso: string): string {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? "Unknown time" : time.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
