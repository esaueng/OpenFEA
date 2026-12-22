import { useState } from "react";
import type { RightPanelProps } from "./panels/RightPanelProps";
import { ModelPanel } from "./panels/ModelPanel";
import { MaterialPanel } from "./panels/MaterialPanel";
import { SupportsPanel, LoadsPanel } from "./panels/SupportsLoadsPanels";
import { ConnectionsPanel } from "./panels/ConnectionsPanel";
import { MeshPanel } from "./panels/MeshPanel";
import { RunPanel } from "./panels/RunPanel";
import { ResultsPanel } from "./panels/ResultsPanels";
import { PanelFooter } from "./panels/PanelChrome";
import { OpenEditsContext } from "./panels/useOpenEdit";

export type { RightPanelProps, SolverSettingsPatch } from "./panels/RightPanelProps";
export { dynamicSettingConstraintMessage, editableNumberCommitValue } from "./panels/RunPanel";
export { playbackPeakMarkerPercent, resultModeExplanation } from "./panels/ResultsPanels";
export { rangeProgressPercent } from "./panels/results/ResultPanelParts";
export function RightPanel(props: RightPanelProps) {
  const { next = null, onStepSelect, openEdits } = props;
  // Next reads as "finish this", so it stores what is open in the panel's
  // forms. The outline only leaves.
  const goToNext = () => {
    if (next && openEdits?.finishStep() !== false) onStepSelect(next.step);
  };
  const [footerSlot, setFooterSlot] = useState<HTMLDivElement | null>(null);
  return (
    <OpenEditsContext value={openEdits ?? null}>
      <aside className="side-panel">
        {props.activeStep === "model" && <ModelPanel {...props} />}
        {props.activeStep === "material" && <MaterialPanel {...props} />}
        {props.activeStep === "supports" && <SupportsPanel {...props} />}
        {props.activeStep === "loads" && <LoadsPanel {...props} />}
        {props.activeStep === "connections" && <ConnectionsPanel {...props} />}
        {props.activeStep === "mesh" && <MeshPanel {...props} />}
        {props.activeStep === "run" && <RunPanel {...props} />}
        {props.activeStep === "results" && <ResultsPanel {...props} footerSlot={footerSlot} />}
        <PanelFooter next={next} ready={props.canRunSimulation} onNext={goToNext} slotRef={props.activeStep === "results" ? setFooterSlot : undefined} />
      </aside>
    </OpenEditsContext>
  );
}

