import { CircleAlert, CircleCheck } from "lucide-react";
import type { Study } from "@openfea/schema";
import { blockingReadinessItems, readinessItemStep, type RunReadinessItem } from "../../../runReadiness";
import { stepLabel, type StepId } from "../../../state/steps";
import { SectionTitle } from "../PanelChrome";

/** What still keeps the study from running, each with its reason and the way there; one line when nothing does. */
export function RunBlockers({ study, items, running, onStepSelect }: { study: Study; items: readonly RunReadinessItem[]; running: boolean; onStepSelect: (step: StepId) => void }) {
  if (running) return <p className="run-ready">A simulation is running. Changes made here count for the next run.</p>;
  const blockers = blockingReadinessItems(items);
  if (blockers.length) {
    return (
      <>
        <SectionTitle helpId="runReadiness">Before you can run</SectionTitle>
        <ul className="run-blockers">
          {blockers.map((item) => <li key={item.label}><CircleAlert size={16} aria-hidden="true" /><Blocker study={study} item={item} onStepSelect={onStepSelect} /></li>)}
        </ul>
      </>
    );
  }
  const onDemand = items.find((item) => item.pending);
  return (
    <p className="run-ready">
      <CircleCheck size={16} aria-hidden="true" />
      <span>{onDemand ? "Nothing is missing. The mesh is made first when you run." : "Nothing is missing. The study is ready to run."}</span>
    </p>
  );
}

function Blocker({ study, item, onStepSelect }: { study: Study; item: RunReadinessItem; onStepSelect: (step: StepId) => void }) {
  const step = readinessItemStep(item.label);
  return (
    <div>
      {item.blockers.map((reason) => <p key={reason}>{reason}</p>)}
      {step && <button className="text-button" type="button" onClick={() => onStepSelect(step)}>Go to {stepLabel(step, study)}</button>}
    </div>
  );
}
