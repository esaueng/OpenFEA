import { Fragment, useState } from "react";
import type { RightPanelProps } from "./panels/RightPanelProps";
import { ModelPanel } from "./panels/ModelPanel";
import { MaterialPanel } from "./panels/MaterialPanel";
import { SupportsPanel, LoadsPanel } from "./panels/SupportsLoadsPanels";
import { ConnectionsPanel } from "./panels/ConnectionsPanel";
import { GoalPanel } from "./panels/GoalPanel";
import { MeshPanel } from "./panels/MeshPanel";
import { RunPanel } from "./panels/RunPanel";
import { ResultsPanel } from "./panels/ResultsPanels";
import { PanelFooter } from "./panels/PanelChrome";
import { OpenEditsContext } from "./panels/useOpenEdit";

export type { RightPanelProps, SolverSettingsPatch } from "./panels/RightPanelProps";
export { dynamicSettingConstraintMessage, editableNumberCommitValue } from "./panels/RunPanel";
export { playbackPeakMarkerPercent } from "./panels/ResultsPanels";
export { rangeProgressPercent } from "./panels/results/ResultPanelParts";
export function RightPanel(props: RightPanelProps) {
  const { next = null, onStepSelect, openEdits } = props;
  const [footerSlot, setFooterSlot] = useState<HTMLDivElement | null>(null);
  return (
    <OpenEditsContext value={openEdits ?? null}>
      <aside className="side-panel">
        {props.activeStep === "model" && <ModelPanel {...props} />}
        {/* A form ends with its study: what is typed in it is about no other one. */}
        <Fragment key={props.study.id}>
          {props.activeStep === "material" && <MaterialPanel {...props} />}
          {props.activeStep === "supports" && <SupportsPanel {...props} />}
          {props.activeStep === "loads" && <LoadsPanel {...props} />}
          {props.activeStep === "connections" && <ConnectionsPanel {...props} />}
          {props.activeStep === "mesh" && <MeshPanel {...props} />}
          {props.activeStep === "run" && <RunPanel {...props} />}
          {props.activeStep === "goal" && <GoalPanel {...props} />}
        </Fragment>
        {props.activeStep === "results" && <ResultsPanel {...props} footerSlot={footerSlot} />}
        <PanelFooter next={next} ready={props.canRunSimulation} onNext={() => { if (next) onStepSelect(next.step); }} slotRef={props.activeStep === "results" ? setFooterSlot : undefined} />
      </aside>
    </OpenEditsContext>
  );
}

