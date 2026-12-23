import { X } from "lucide-react";
import { useMemo } from "react";
import type { Study } from "@openfea/schema";
import { showFrame } from "../../state/answerActions";
import { goalOf, valueText } from "../../state/goals";
import { positionShown } from "../../state/positions";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { formatResultMetric, formatResultNumber, lengthForUnits } from "../../unitDisplay";
import { valueCurve } from "../../valueCurve";
import { formatSeconds, SettingHelpTrigger } from "../panels/PanelChrome";
import { CurveAndNumbers } from "./CurveAndNumbers";
import { ChoiceTable, headIn } from "./ChoiceTable";
import { overTime } from "./overTime";
import { ValueCurve } from "./ValueCurve";

/** Safety factors go to infinity while nothing is loaded. The scale ends where they stop to matter. */
const FACTOR_REACH = 4;

/** A load over time at its saved moments: the quantity on the part as a curve, and the numbers of each moment. */
export function OverTimeTab({ study, isOutdated }: { study: Study; isOutdated: boolean }) {
  const workspace = useWorkspace();
  const { select, viewer } = workspace;
  const positions = useWorkspaceState(select.resultPositions);
  const fields = useWorkspaceState(select.resultFieldsForUi);
  const surfaceMesh = useWorkspaceState((state) => select.resultData(state)?.surfaceMesh);
  const resultMode = useWorkspaceState((state) => state.viewer.resultMode);
  const stressComponent = useWorkspaceState((state) => state.viewer.stressComponent);
  const unitSystem = useWorkspaceState(select.unitSystem);
  const pins = useWorkspaceState(select.pins);
  const isFull = useWorkspaceState((state) => state.viewer.probeLimitReached);
  const position = useWorkspaceState((state) => (positions && !state.comparison ? positionShown(positions, select.visualOrdinalPosition(state)) : null));

  const read = useMemo(() => {
    if (positions?.kind !== "moments") return null;
    const quantity = (mode: typeof resultMode) => overTime(fields, positions.frameIndexes, { resultMode: mode, stressComponent: "von_mises" }, surfaceMesh);
    return { movement: quantity("displacement"), stress: quantity("stress") };
  }, [positions, fields, surfaceMesh]);
  const shown = useMemo(() => (positions ? overTime(fields, positions.frameIndexes, { resultMode, stressComponent }, surfaceMesh, pins) : null), [positions, fields, resultMode, stressComponent, surfaceMesh, pins]);
  const { maxDisplacementMm, safetyFactor } = isOutdated ? {} : goalOf(study);
  const asked = resultMode === "displacement" && maxDisplacementMm !== undefined ? { value: lengthForUnits(maxDisplacementMm, "mm", unitSystem).value, text: `at most ${valueText(maxDisplacementMm, "length", unitSystem)}` }
    : resultMode === "safety_factor" && safetyFactor !== undefined ? { value: safetyFactor, text: `at least ${valueText(safetyFactor, "ratio", unitSystem)}` }
      : undefined;
  const curve = useMemo(() => {
    if (!shown || positions?.kind !== "moments") return null;
    const lowest = Math.min(...shown.values);
    const top = resultMode === "safety_factor" ? FACTOR_REACH * Math.max(Number.isFinite(lowest) ? lowest : 1, asked?.value ?? 1) : undefined;
    return valueCurve(positions.seconds, shown.values, { asked: asked?.value, top });
  }, [positions, shown, resultMode, asked?.value]);
  if (positions?.kind !== "moments" || !read || !shown || !curve) return <p className="sheet-empty">This result keeps one moment only, which the part shows.</p>;

  const { seconds, frameIndexes } = positions;
  // The curve stands in the table too: where it is neither of the two that are always there, in a column of its own.
  const isOwnColumn = resultMode !== "displacement" && !(resultMode === "stress" && stressComponent === "von_mises");
  const columns = [
    ...(read.movement ? [{ head: headIn("Movement", read.movement.units), values: read.movement.values }] : []),
    ...(read.stress ? [{ head: headIn("Stress", read.stress.units), values: read.stress.values }] : []),
    ...(isOwnColumn ? [{ head: headIn(shown.label, shown.units), values: shown.values }] : []),
    ...pins.map((pin, index) => ({
      head: <span className="pin-head">{headIn(`P${index + 1}`, shown.units)}<button className="icon-button" type="button" aria-label={`Remove P${index + 1}`} title={`Remove P${index + 1}`} onClick={() => viewer.removeProbe(pin.id)}><X size={14} aria-hidden="true" /></button></span>,
      values: shown.atPins[index]!
    }))
  ];
  const show = (next: number) => showFrame(workspace, frameIndexes[next]!);
  return (
    <CurveAndNumbers
      curve={(
        <ValueCurve
          title={shown.label}
          curve={curve}
          xs={seconds}
          xLabel="Time, s"
          units={shown.units}
          index={position}
          reading={(index) => `${shown.units ? formatResultMetric(shown.values[index]!, shown.units) : formatResultNumber(shown.values[index])} at ${formatSeconds(seconds[index]!)}`}
          asked={asked?.text}
          hasDots
          onRead={(index) => { if (index !== position) show(index); }}
        />
      )}
    >
      <ChoiceTable
        label="Saved moments"
        head={headIn("Moment", "s")}
        columns={columns}
        rows={seconds.map((second, index) => ({ id: index, name: formatResultNumber(second), cells: columns.map(({ values }) => formatResultNumber(values[index])) }))}
        shownId={position}
        onShow={(id) => show(Number(id))}
      />
      <div className="pins-note">
        <span>{pins.length ? "The pinned points read what the part shows." : "Click the part to pin a point. It gets a column here."} <SettingHelpTrigger helpId="pinnedProbes" /></span>
        {pins.length ? <button className="text-button" type="button" onClick={viewer.clearProbes}>Clear all</button> : null}
      </div>
      {isFull ? <p className="panel-warning" role="status">No more points can be pinned. Remove one to pin another.</p> : null}
      {pins.map(({ id, judged }, index) => (judged ? <p key={id} className="muted">{`P${index + 1}: ${judged}. Its column is averaged over the elements around it, as the colors are.`}</p> : null))}
    </CurveAndNumbers>
  );
}
