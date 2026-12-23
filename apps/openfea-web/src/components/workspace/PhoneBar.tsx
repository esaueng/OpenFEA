import { useEffect, useLayoutEffect, useRef } from "react";
import type { Study } from "@openfea/schema";
import { phoneButtons } from "../../state/answerStrip";
import { COMPARISON_TAB, openTable, sheetTabsFor } from "../../state/sheetTabs";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import type { SheetTab } from "../../state/workspaceState";
import { ActionButton, MissingButton } from "./AnswerStrip";
import { WorkspaceStatus } from "./TableSheet";
import "../../styles/phone-frame.css";

/** The bar at the lower edge of a phone: what the sheet over it shows, and the one main button. */
export function PhoneBar({ study }: { study: Study }) {
  const { store, openPopover, openSheet, showDetails } = useWorkspace();
  const isOutline = useWorkspaceState((state) => state.popover === "outline");
  const table = useWorkspaceState((state) => openTable(state, study));
  const isTable = !isOutline && table !== undefined && table !== COMPARISON_TAB;
  const lastTable = useRef<SheetTab | null>(null);
  useEffect(() => { if (isTable) lastTable.current = table.id; }, [isTable, table]);
  // A wide window has the outline beside the part.
  useEffect(() => () => { if (store.getState().popover === "outline") openPopover(null); }, [openPopover, store]);

  // What opens in the panel is shown, from its start.
  const place = useWorkspaceState(({ navigation: { activeStep, openEntry } }) => `${activeStep} ${openEntry?.id ?? ""}`);
  const placeBefore = useRef(place);
  useLayoutEffect(() => { document.querySelector(".side-panel")?.scrollTo(0, 0); }, [place]);
  useEffect(() => {
    if (placeBefore.current === place) return;
    placeBefore.current = place;
    showDetails();
  }, [place, showDetails]);

  function showTables(): void {
    const tabs = sheetTabsFor(study, false);
    openPopover(null);
    openSheet((tabs.find(({ id }) => id === (isOutline && table ? table.id : lastTable.current)) ?? tabs[0]!).id);
  }

  return (
    <footer className="phone-bar">
      <div className="phone-places" role="group" aria-label="Shown under the part">
        <button type="button" aria-pressed={isOutline} onClick={() => openPopover("outline")}>Outline</button>
        <button type="button" aria-pressed={!isOutline && !isTable} onClick={showDetails}>Details</button>
        <button type="button" data-place="tables" aria-pressed={isTable} onClick={showTables}>Tables</button>
      </div>
      <MainButton />
      <div className="visually-hidden"><WorkspaceStatus /></div>
    </footer>
  );
}

function MainButton() {
  const { select, comparison } = useWorkspace();
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  const strip = useWorkspaceState(select.strip);
  const buttons = useWorkspaceState(select.answerActions);
  if (isComparing) return <button className="secondary phone-main" type="button" onClick={comparison.close}>Close</button>;
  if (!strip) return null;
  const { bar, listsGaps } = phoneButtons(strip, buttons);
  if (listsGaps) return <MissingButton className="secondary phone-main" gaps={strip.gaps!} />;
  return bar ? <ActionButton className="phone-main" button={bar} isMain /> : null;
}
