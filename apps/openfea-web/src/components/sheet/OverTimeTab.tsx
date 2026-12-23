import { X } from "lucide-react";
import { useCallback, useMemo, type ComponentProps } from "react";
import type { StructuralResultSummary, Study } from "@openfea/schema";
import { AWAY_FROM_OPEN_PLACES, restBehindPeak } from "../../resultAssessment";
import { MAX_RESULT_PROBES } from "../../resultSelection";
import { forCase } from "../../state/answer";
import { showFrame } from "../../state/answerActions";
import { isAnalysisAnswer } from "../../state/answerRule";
import { goalOf, valueText } from "../../state/goals";
import { positionShown, type Positions } from "../../state/positions";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { formatResultMetric, formatResultNumber, lengthForUnits } from "../../unitDisplay";
import { valueCurve } from "../../valueCurve";
import { formatSeconds, secondsText, SettingHelpTrigger } from "../panels/PanelChrome";
import { CurveAndNumbers } from "./CurveAndNumbers";
import { ChoiceTable, headIn } from "./ChoiceTable";
import { overTime, type OverTime } from "./overTime";
import { ValueCurve } from "./ValueCurve";

/** Safety factors go to infinity while nothing is loaded. The scale ends where they stop to matter. */
const FACTOR_REACH = 4;

const unitsOf = ({ units, isAveraged }: OverTime) => [units, isAveraged && "averaged on the surface"].filter(Boolean).join(", ");

/** A load over time at its saved moments: the quantity on the part as a curve, and the numbers of each moment. */
export function OverTimeTab({ study, summary, caseName, isOutdated }: { study: Study; summary: StructuralResultSummary; caseName?: string; isOutdated: boolean }) {
  const workspace = useWorkspace();
  const { select, viewer } = workspace;
  const positions = useWorkspaceState(select.resultPositions);
  const fields = useWorkspaceState(select.resultFieldsForUi);
  const surfaceMesh = useWorkspaceState((state) => select.resultData(state)?.surfaceMesh);
  const resultMode = useWorkspaceState((state) => state.viewer.resultMode);
  const stressComponent = useWorkspaceState((state) => state.viewer.stressComponent);
  const unitSystem = useWorkspaceState(select.unitSystem);
  const pins = useWorkspaceState(select.pins);
  // Where even a corner or the edge of a support meets the goal, the answer counts all of the part.
  const isJudgedAway = useWorkspaceState((state) => {
    const answer = select.answer(state);
    return answer !== null && isAnalysisAnswer(answer) && answer.goals.some(({ key, place }) => key === "safetyFactor" && place.region === "rest");
  });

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
  const table = useMemo(() => {
    if (positions?.kind !== "moments" || !read || !shown) return null;
    // The curve stands in the table too: where it is neither of the two that are always there, in a column of its own.
    const isOwnColumn = resultMode !== "displacement" && !(resultMode === "stress" && stressComponent === "von_mises");
    const columns = [
      ...(isOwnColumn ? [{ head: headIn(shown.name, unitsOf(shown)), values: shown.values }] : []),
      ...pins.map((pin, index) => ({
        head: headIn(<span className="pin-head">{`P${index + 1}`}<button className="icon-button" type="button" aria-label={`Remove P${index + 1}`} title={`Remove P${index + 1}`} onClick={() => viewer.removeProbe(pin.id)}><X size={14} aria-hidden="true" /></button></span>, shown.units),
        values: shown.atPins[index]!
      })),
      ...(read.movement ? [{ head: headIn("Movement", read.movement.units), values: read.movement.values }] : []),
      ...(read.stress ? [{ head: headIn("Stress", unitsOf(read.stress)), values: read.stress.values }] : [])
    ];
    return { columns, rows: positions.seconds.map((second, index) => ({ id: index, name: secondsText(second), cells: columns.map(({ values }) => formatResultNumber(values[index])) })) };
  }, [positions, read, shown, resultMode, stressComponent, pins, viewer]);
  const show = useCallback((id: number | string) => {
    if (positions) showFrame(workspace, positions.frameIndexes[Number(id)]!);
  }, [workspace, positions]);
  if (positions?.kind !== "moments" || !shown || !curve || !table) return <p className="sheet-empty">This result keeps one moment only, which the part shows.</p>;

  const { seconds } = positions;
  const isFactor = resultMode === "safety_factor";
  return (
    <CurveAndNumbers
      curve={(
        <CurveOfMoments
          positions={positions}
          title={shown.label + (isFactor && restBehindPeak(summary) ? ", everywhere" : "") + forCase(caseName)}
          curve={curve}
          xs={seconds}
          xLabel="Time, s"
          units={unitsOf(shown)}
          reading={(index) => `${shown.units ? formatResultMetric(shown.values[index]!, shown.units) : formatResultNumber(shown.values[index])} at ${formatSeconds(seconds[index]!)}`}
          asked={asked?.text}
          hasDots
          onRead={show}
        />
      )}
      note={(
        <>
          <span>{pins.length ? `Pinned points: ${pins.length} of ${MAX_RESULT_PROBES}` : "Click the part to pin a point."} <SettingHelpTrigger helpId="pinnedProbes" /></span>
          {pins.length ? <button className="text-button" type="button" onClick={viewer.clearProbes}>Clear all</button> : null}
        </>
      )}
    >
      <TableOfMoments positions={positions} label="Saved moments" head={headIn("Moment", "s")} {...table} onShow={show} />
      {isFactor && isJudgedAway ? <p className="muted">{`The answer counts the safety factor ${AWAY_FROM_OPEN_PLACES}, which is higher than the lowest here.`}</p> : null}
      {pins.map(({ id, judged }, index) => (judged ? <p key={id} className="muted">{`P${index + 1}: ${judged}. Its column is averaged over the elements around it, as the colors are.`}</p> : null))}
    </CurveAndNumbers>
  );
}

/** Which moment the part shows; null beside a comparison. Only what marks it is drawn again while a run is played. */
function useMomentShown(positions: Positions): number | null {
  const { select } = useWorkspace();
  return useWorkspaceState((state) => (state.comparison ? null : positionShown(positions, select.visualOrdinalPosition(state))));
}

function CurveOfMoments({ positions, onRead, ...curve }: { positions: Positions } & Omit<ComponentProps<typeof ValueCurve>, "index">) {
  const position = useMomentShown(positions);
  return <ValueCurve {...curve} index={position} onRead={(index) => { if (index !== position) onRead(index); }} />;
}

function TableOfMoments({ positions, ...table }: { positions: Positions } & Omit<ComponentProps<typeof ChoiceTable>, "shownId">) {
  return <ChoiceTable {...table} shownId={useMomentShown(positions)} />;
}
