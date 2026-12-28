import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { Study } from "@openfea/schema";
import type { WorkspaceLogEntry } from "../../runLog";
import type { AnswerButton } from "../../state/answerActions";
import { phoneButtons } from "../../state/answerStrip";
import { COMPARISON_TAB, openTable, sheetTabsFor } from "../../state/sheetTabs";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import type { SheetTab } from "../../state/workspaceState";
import { ActionButton, MissingButton } from "./AnswerStrip";
import { WorkspaceStatus } from "./TableSheet";
import "../../styles/phone-frame.css";

/** The bar at the lower edge of a phone: what the sheet over it shows, and the one main button. */
export function PhoneBar({ study }: { study: Study }) {
  const { store, select, openPopover, openSheet, showDetails, selection: { closeCard } } = useWorkspace();
  const isOutline = useWorkspaceState((state) => state.popover === "outline");
  const table = useWorkspaceState((state) => openTable(state, study, select));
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

  function showOutline(): void {
    closeCard();
    openPopover("outline");
  }

  function showPanel(): void {
    closeCard();
    showDetails();
  }

  function showTables(): void {
    const tabs = sheetTabsFor(study, false);
    closeCard();
    openPopover(null);
    openSheet((tabs.find(({ id }) => id === (isOutline && table ? table.id : lastTable.current)) ?? tabs[0]!).id);
  }

  return (
    <footer className="phone-bar">
      <div className="phone-places" role="group" aria-label="Shown under the part">
        <button type="button" aria-pressed={isOutline} onClick={showOutline}>Outline</button>
        <button type="button" aria-pressed={!isOutline && !isTable} onClick={showPanel}>Details</button>
        <button type="button" data-place="tables" aria-pressed={isTable} onClick={showTables}>Tables</button>
      </div>
      <MainButton />
      <div className="visually-hidden"><WorkspaceStatus /></div>
    </footer>
  );
}

/** Lies over the lower end of the sheet: what was just said, and the card of a tapped face, which the view puts here. */
export function PhoneOverlay({ hasNews }: { /** A wide window has it among its cards. */ hasNews: boolean }) {
  return <div className="phone-over">{hasNews ? <PhoneNews /> : null}</div>;
}

/** Long enough for three lines. The log keeps it. */
const NEWS_MS = 10_000;

export function PhoneNews() {
  const news = useWorkspaceState((state) => state.messages.news);
  const [shown, setShown] = useState<WorkspaceLogEntry | null>(null);
  useEffect(() => {
    const left = news ? news.at + NEWS_MS - Date.now() : 0;
    setShown(left > 0 ? news : null);
    const timer = window.setTimeout(() => setShown(null), left);
    return () => window.clearTimeout(timer);
  }, [news]);
  // The status reads it out.
  return shown && (
    <div className="phone-news">
      <p>{shown.message}</p>
      <button type="button" className="icon-button" aria-label="Close the message" onClick={() => setShown(null)}><X size={16} aria-hidden="true" /></button>
    </div>
  );
}

/** In two lines of a lying phone. The panel has the numbers. */
function shortWords({ action, label }: AnswerButton): string {
  if (action.id === "check_finer_meshes") return "Check finer meshes";
  if (action.id !== "run_with_settings") return label;
  return "timeStep" in action.settings ? "Run with finer steps" : "outputInterval" in action.settings ? "Save more, then run" : label;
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
  return bar ? <ActionButton className="phone-main" button={bar} words={shortWords(bar)} isMain /> : null;
}
