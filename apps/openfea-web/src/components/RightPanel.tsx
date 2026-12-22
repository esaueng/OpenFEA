import { useCallback, useRef, useState } from "react";
import type { RightPanelProps } from "./panels/RightPanelProps";
import { ModelPanel } from "./panels/ModelPanel";
import { MaterialPanel } from "./panels/MaterialPanel";
import { SupportsPanel, LoadsPanel } from "./panels/SupportsLoadsPanels";
import { ConnectionsPanel } from "./panels/ConnectionsPanel";
import { MeshPanel } from "./panels/MeshPanel";
import { RunPanel } from "./panels/RunPanel";
import { ResultsPanel } from "./panels/ResultsPanels";
import { PanelFooter } from "./panels/PanelChrome";

export type { RightPanelProps, SolverSettingsPatch } from "./panels/RightPanelProps";
export { dynamicSettingConstraintMessage, editableNumberCommitValue } from "./panels/RunPanel";
export { playbackPeakMarkerPercent, resultModeExplanation } from "./panels/ResultsPanels";
export { rangeProgressPercent } from "./panels/results/ResultPanelParts";
export function RightPanel(props: RightPanelProps) {
  // A panel may register work to commit when Next is pressed (Material applies
  // the previewed selection). The N shortcut and the outline bypass it on
  // purpose: only the button in the panel reads as "finish this".
  const beforeNextRef = useRef<(() => void) | null>(null);
  const registerBeforeNext = useCallback((handler: (() => void) | null) => {
    beforeNextRef.current = handler;
  }, []);
  const { next = null, onStepSelect } = props;
  const goToNext = () => {
    beforeNextRef.current?.();
    if (next) onStepSelect(next.step);
  };
  const [footerSlot, setFooterSlot] = useState<HTMLDivElement | null>(null);
  return (
    <aside className="side-panel">
      {props.activeStep === "model" && <ModelPanel {...props} />}
      {props.activeStep === "material" && <MaterialPanel {...props} registerBeforeNext={registerBeforeNext} />}
      {props.activeStep === "supports" && <SupportsPanel {...props} />}
      {props.activeStep === "loads" && <LoadsPanel {...props} />}
      {props.activeStep === "connections" && <ConnectionsPanel {...props} />}
      {props.activeStep === "mesh" && <MeshPanel {...props} />}
      {props.activeStep === "run" && <RunPanel {...props} />}
      {props.activeStep === "results" && <ResultsPanel {...props} footerSlot={footerSlot} />}
      <PanelFooter next={next} ready={props.canRunSimulation} onNext={goToNext} slotRef={props.activeStep === "results" ? setFooterSlot : undefined} />
    </aside>
  );
}

