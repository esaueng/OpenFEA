import { useMemo, useState } from "react";
import { gaugeOfAnswer, gaugeOfGoal, gaugeOfLive, type GaugeReading } from "../../state/goalGauge";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { studyOf } from "../../state/workspaceState";
import { displayUnitText } from "../../unitDisplay";
import { Gauge, ProgressGauge } from "../Gauge";

const onScreen = (reading: GaugeReading): GaugeReading => ({ ...reading, found: displayUnitText(reading.found) });

/** The figure that decides the answer, beside its goal; while something is worked out, how far that is. The text beside it says the same, so this is only to be seen. */
export function AnswerGauge() {
  const { select } = useWorkspace();
  const share = useWorkspaceState((state) => select.strip(state)?.progress?.share);
  const sign = useWorkspaceState((state) => select.strip(state)?.sign);
  const study = useWorkspaceState(studyOf);
  const unitSystem = useWorkspaceState(select.unitSystem);
  const answer = useWorkspaceState(select.answer);
  const figures = useWorkspaceState((state) => (select.isBeyondRun(state) ? select.liveAnswer(state)?.figures : undefined));
  const reading = useMemo(() => {
    if (!study) return null;
    return figures ? gaugeOfLive(figures, study, unitSystem) : gaugeOfAnswer(answer, study, sign);
  }, [answer, figures, sign, study, unitSystem]);
  // While a live answer is still worked out, the text says what the answer was before, and so does this.
  const [last, setLast] = useState(reading);
  if (reading && reading !== last) setLast(reading);
  if (share !== undefined) return <ProgressGauge share={share} />;
  if (reading) return <Gauge reading={onScreen(reading)} />;
  if (sign === "before" && last) return <Gauge reading={onScreen({ ...last, tone: "before", isSettled: false })} />;
  const goal = study && (sign === undefined || sign === "before" || sign === "outdated") ? gaugeOfGoal(study, unitSystem) : null;
  return goal ? <Gauge reading={onScreen(goal)} /> : null;
}
