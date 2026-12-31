import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { Study } from "@openfea/schema";
import type { WorkspaceLogEntry } from "../../runLog";
import { LYING_PHONE_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import type { AnswerButton } from "../../state/answerActions";
import { phoneButtons } from "../../state/answerStrip";
import { COMPARISON_TAB, openTable, sheetTabsFor } from "../../state/sheetTabs";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import type { SheetTab } from "../../state/workspaceState";
import { ActionButton, MissingButton } from "./AnswerStrip";
import { usePhoneSheetHeights } from "./SheetEdge";
import { WorkspaceStatus } from "./TableSheet";
import "../../styles/phone-frame.css";

/** The bar at the lower edge of a phone: what the sheet over it shows, and the one main button. A press on what is shown folds the sheet away. */
export function PhoneBar({ study }: { study: Study }) {
  const { select, comparison, foldSheet, openSheet, showForm, showSetup, selection: { closeCard } } = useWorkspace();
  const table = useWorkspaceState((state) => openTable(state, study, select));
  const showsForm = useWorkspaceState((state) => state.settings.showsForm);
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  const isFolded = usePhoneSheetHeights().height === 0;
  const canFold = !useMediaQuery(LYING_PHONE_QUERY) && !isComparing;
  const isTable = table !== undefined && table !== COMPARISON_TAB;
  const shown = isFolded ? null : isTable ? "tables" : isComparing ? null : showsForm ? "form" : "setup";
  const lastTable = useRef<SheetTab | null>(null);
  useEffect(() => { if (isTable) lastTable.current = table.id; }, [isTable, table]);
  // What opens in the form is shown from its start.
  const opened = useWorkspaceState(({ navigation: { activeStep, openEntry } }) => `${activeStep} ${openEntry?.id ?? ""}`);
  useLayoutEffect(() => { document.querySelector(".side-panel")?.scrollTo(0, 0); }, [opened]);

  function showTables(): void {
    const tabs = sheetTabsFor(study, false);
    openSheet((tabs.find(({ id }) => id === lastTable.current) ?? tabs[0]!).id);
  }

  /** Two compared results have all of the sheet but for their tables, so the comparison makes way. */
  function leaveComparison(show: () => void): void {
    if (isComparing) comparison.close();
    show();
  }

  const place = (name: string, id: "setup" | "form" | "tables", show: () => void) => (
    <button type="button" data-place={id} aria-pressed={shown === id} title={shown === id && canFold ? "Fold it away" : undefined} onClick={() => {
      closeCard();
      if (shown === id && canFold) foldSheet(true);
      else show();
    }}>{name}</button>
  );

  return (
    <footer className="phone-bar">
      <div className="phone-places" role="group" aria-label="Shown under the part">
        {place("Setup", "setup", () => leaveComparison(showSetup))}
        {place("Details", "form", () => leaveComparison(showForm))}
        {place("Tables", "tables", showTables)}
      </div>
      <MainButton />
      <div className="visually-hidden"><WorkspaceStatus /></div>
    </footer>
  );
}

/** Lies over the lower end of the sheet: the card of a tapped face, which the view puts here. */
export function PhoneOverlay() {
  return <div className="phone-over" />;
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
