import { useState } from "react";
import { RUN_HISTORY_LIMIT, type Project, type Study } from "@openfea/schema";
import { PHONE_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { formatLoadReached } from "../../resultAssessment";
import { runHistoryTable, runName, runRecordsOf, setupChangesText, type JudgedFigures, type RunHistoryRow } from "../../runHistory";
import { runPosition } from "../../state/goalGauge";
import { GoalBar } from "../GoalBar";
import { SettingHelpTrigger } from "../panels/PanelChrome";

interface RunsTabProps {
  project: Project;
  study: Study;
  shownRunId?: string;
  /** The runs of which the figures that the answer judges are known. */
  judged?: ReadonlyMap<string, JudgedFigures>;
  /** What the study holds a safety factor against now. */
  strength?: string;
  /** The runs that still have a picture, once that is known. */
  pictured?: ReadonlySet<string>;
  /** The two that stand side by side now. */
  compared?: readonly string[];
  /** Sets two runs side by side, the older one first. */
  onCompare: (older: string, newer: string) => void;
  /** Puts a run in the place of the second of the two, where neither is one of this study. */
  onReplace: (runId: string) => void;
  onStopComparing: () => void;
}

/** The figures of this study's finished runs, with what changed from one to the next. Two that are ticked are compared. */
export function RunsTab({ project, study, shownRunId, judged, strength, pictured, compared, onCompare, onReplace, onStopComparing }: RunsTabProps) {
  const [chosen, setChosen] = useState<readonly string[] | null>(null);
  // There the figures fill the width, so the words stand under them.
  const isPhone = useMediaQuery(PHONE_QUERY);
  const table = runHistoryTable(project, study.id, judged);
  if (!table.rows.length) return <p className="sheet-empty">No finished run yet. Each run leaves its figures here, with what changed since the one before it.</p>;
  const ticked = compared ?? chosen ?? (shownRunId ? [shownRunId] : []);
  const isComparable = table.rows.length > 1;
  const part = project.geometryFiles.map(({ filename }) => filename).join(", ");
  const ranPart = runRecordsOf(project, study.id).at(-1)!.setup.find(({ key }) => key === "geometry")?.parts[0];
  const hasWholePart = table.rows.some(({ cells }) => cells.some((cell) => cell?.wholePart));

  /** Where each figure stands to the goal of today. A factor only where it was judged as one is now, and none of a part that gave way. */
  const positionsOf = ({ runId, loadFraction = 1, cells }: RunHistoryRow) => cells.map((cell, index) => {
    const { id } = table.columns[index]!;
    if (!cell || cell.wholePart || loadFraction < 1 || (id === "safety_factor" && (strength === undefined || judged?.get(runId)?.strength !== strength))) return undefined;
    return runPosition(study, { id, value: cell.stored });
  });

  const hasGauge = !isPhone && table.rows.some((row) => positionsOf(row).some((position) => position !== undefined));

  function tick(runId: string): void {
    if (ticked.includes(runId)) {
      setChosen(ticked.filter((id) => id !== runId));
      if (compared) onStopComparing();
      return;
    }
    // A third one takes the place of the older of two. One of them can be a run of another study.
    const runIds = table.rows.map((row) => row.runId);
    const partner = ticked.findLast((id) => runIds.includes(id));
    if (compared && !partner) return onReplace(runId);
    const pair = runIds.filter((id) => id === runId || id === partner);
    setChosen(pair.length === 2 ? null : pair);
    if (pair.length === 2) onCompare(pair[1]!, pair[0]!);
  }

  return (
    <div className="runs-tab">
      {part && ranPart && part !== ranPart ? <p className="muted">{`Runs of ${ranPart}, the part before ${part}.`}</p> : null}
      <table className="sheet-table" aria-label="Runs of this study, newest first">
        <thead>
          <tr>
            <th scope="col">Run <SettingHelpTrigger helpId="runHistory" /></th>
            {isComparable ? <th scope="col">Compare</th> : null}
            {isPhone ? null : <th scope="col">What changed</th>}
            {table.columns.map((column) => <th key={column.id} scope="col" className="is-number">{column.label}{column.units && <small>{column.units}</small>}</th>)}
            {isPhone ? null : <th scope="col" className="is-number">Nodes</th>}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <RunRow key={row.runId} row={row} positions={isPhone ? [] : positionsOf(row)} isPhone={isPhone} name={runName(project, { studyId: study.id, runId: row.runId }, study.id)} shown={row.runId === shownRunId} withoutPicture={pictured?.has(row.runId) === false} ticked={isComparable ? ticked.includes(row.runId) : null} onTick={() => tick(row.runId)} />
          ))}
        </tbody>
      </table>
      <p className="muted">
        {isComparable
          ? `Tick two runs to see them side by side. The latest runs keep their pictures in this browser, and all keep these figures, up to ${RUN_HISTORY_LIMIT} runs for each study.`
          : "Change the setup and run again to see here what it did to the result."}
        {hasGauge ? " The bars show how each figure stands to what you ask for today, with the goal in the middle." : null}
        {hasWholePart ? " Where “whole part” stands, the stress away from a sharp corner or held edge is not known any more." : null}
      </p>
    </div>
  );
}

function RunRow({ row, positions, isPhone, name, shown, withoutPicture, ticked, onTick }: { row: RunHistoryRow; positions: ReadonlyArray<number | undefined>; isPhone: boolean; name: string; shown: boolean; withoutPicture: boolean; ticked: boolean | null; onTick: () => void }) {
  const about = [formatRunTime(row.finishedAt), ...(shown ? ["shown on the part"] : []), ...(row.fromFile ? ["from file"] : []), ...(withoutPicture ? ["no picture"] : [])];
  const notes = runNotes(row);
  const nodes = row.nodes?.toLocaleString();
  const figures = (
    <tr aria-current={shown || undefined}>
      <th scope="row">{name}{isPhone ? null : <small>{about.join(" · ")}</small>}</th>
      {ticked === null ? null : <td><label className="run-tick"><input type="checkbox" aria-label={`Compare ${name}`} checked={ticked} onChange={onTick} /></label></td>}
      {isPhone ? null : <td>{notes.map((note) => <p key={note}>{note}</p>)}</td>}
      {row.cells.map((cell, index) => (
        <td key={index} className="is-number">
          {cell?.value ?? "--"}
          {cell?.wholePart ? <small>whole part</small> : null}
          {cell?.change ? <small>{cell.change}</small> : null}
          {positions[index] === undefined ? null : <GoalBar position={positions[index]} />}
        </td>
      ))}
      {isPhone ? null : <td className="is-number">{nodes ?? "--"}</td>}
    </tr>
  );
  if (!isPhone) return figures;
  return (
    <>
      {figures}
      <tr className="run-notes">
        <td colSpan={1 + (ticked === null ? 0 : 1) + row.cells.length}>{notes.map((note) => <p key={note}>{note}</p>)}<small>{[...about, ...(nodes ? [`${nodes} nodes`] : [])].join(" · ")}</small></td>
      </tr>
    </>
  );
}

function runNotes(row: RunHistoryRow): string[] {
  return [
    ...setupChangesText(row),
    ...(row.caseName ? [`Figures of ${row.caseName}`] : []),
    ...(row.strength ? [`Safety factor against ${row.strength}`] : []),
    ...(row.loadFraction !== undefined ? [`${row.gaveWay ? "Gives way before" : "Solved up to"} ${row.loadFraction < 1 ? `${formatLoadReached(row.loadFraction)} of the load` : "the whole load"}, ${row.isUnreal ? "so it has no figures" : "and the figures are from the last state that held"}`] : [])
  ];
}

function formatRunTime(iso: string): string {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? "Unknown time" : time.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
