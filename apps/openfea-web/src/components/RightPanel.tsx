import { Fragment, useEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import type { RightPanelProps } from "./panels/RightPanelProps";
import { ModelPanel } from "./panels/ModelPanel";
import { MaterialPanel } from "./panels/MaterialPanel";
import { BoundaryPanel } from "./panels/boundary/BoundaryPanel";
import { ConnectionsPanel } from "./panels/ConnectionsPanel";
import { GoalPanel } from "./panels/GoalPanel";
import { MeshPanel } from "./panels/MeshPanel";
import { RunPanel } from "./panels/RunPanel";
import { ResultsPanel } from "./panels/ResultsPanels";
import { OpenEditsContext } from "./panels/useOpenEdit";

export type { RightPanelProps, SolverSettingsPatch } from "./panels/RightPanelProps";
export { dynamicSettingConstraintMessage, editableNumberCommitValue } from "./panels/RunPanel";
export { rangeProgressPercent } from "./panels/results/ResultPanelParts";

/** `children` stand above the panel, whichever it is. */
export function RightPanel({ children, ...props }: RightPanelProps & { children?: ReactNode }) {
  const [footerSlot, setFooterSlot] = useState<HTMLDivElement | null>(null);
  const keyboardPlace = useKeyboardPlace(props.openEntry?.id);
  return (
    <OpenEditsContext value={props.openEdits ?? null}>
      <aside className="side-panel" {...keyboardPlace}>
        {children}
        {props.activeStep === "model" && <ModelPanel {...props} />}
        {/* A form ends with its study: what is typed in it is about no other one. */}
        <Fragment key={props.study.id}>
          {props.activeStep === "material" && <MaterialPanel {...props} />}
          {props.activeStep === "supports" && <BoundaryPanel key="support" kind="support" {...props} />}
          {props.activeStep === "loads" && <BoundaryPanel key="load" kind="load" {...props} />}
          {props.activeStep === "connections" && <ConnectionsPanel {...props} />}
          {props.activeStep === "mesh" && <MeshPanel {...props} />}
          {props.activeStep === "run" && <RunPanel {...props} />}
          {props.activeStep === "goal" && <GoalPanel {...props} />}
        </Fragment>
        {props.activeStep === "results" && (
          <>
            <ResultsPanel {...props} footerSlot={footerSlot} />
            <div className="panel-footer" ref={setFooterSlot} />
          </>
        )}
      </aside>
    </OpenEditsContext>
  );
}

/**
 * A form that closes takes the place of the keyboard with it, and so does a row
 * that is removed. The row of that form has it then, or else the heading.
 */
function useKeyboardPlace(openEntryId: string | undefined) {
  const panel = useRef<HTMLElement>(null);
  const focused = useRef<Element | null>(null);
  const shownId = useRef(openEntryId);
  useEffect(() => {
    const before = shownId.current;
    shownId.current = openEntryId;
    const removed = focused.current !== null && !focused.current.isConnected;
    const { activeElement } = document;
    const row = before && !openEntryId ? panel.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(before)}"]`) : null;
    // Escape in the view leads to the row too.
    if (row && activeElement?.closest(".viewer-canvas")) return row.focus();
    if ((before === openEntryId && !removed) || activeElement !== document.body) return;
    (row ?? panel.current?.querySelector("h2"))?.focus();
  });
  return {
    ref: panel,
    onFocus: (event: FocusEvent) => { focused.current = event.target; },
    onBlur: () => { focused.current = null; }
  };
}
