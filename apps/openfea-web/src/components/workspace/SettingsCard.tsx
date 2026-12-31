import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { STUDY_TYPES } from "@openfea/study-core";
import { ArrowLeft, ChevronDown, FlaskConical, ListTree, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { openRow } from "../../state/commands";
import { settingsRows, type OutlineRow } from "../../state/outline";
import type { StepId } from "../../state/steps";
import { sheetTabsFor } from "../../state/sheetTabs";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { settingsView, studyOf } from "../../state/workspaceState";
import { MenuButton } from "../ui/PopupMenu";
import { STEP_ICONS } from "../stepIcons";
import { OutlinePane, rowName, STATUS_ICONS } from "./OutlinePane";
import { TABLE_ICONS } from "./tableIcons";
import { tableCount } from "./TableSheet";

/** At the left of the part: how the study is set up, or in its place the form of one setting. */
export function SettingsCard({ children }: { /** The form. */ children: ReactNode }) {
  const view = useWorkspaceState((state) => (state.comparison ? "none" : settingsView(state)));
  if (view === "form") return <FormCard>{children}</FormCard>;
  if (view === "list") return <SettingsList />;
  return view === null ? <SettingsHandle /> : null;
}

/** The section a row of the setup stands for. */
function stepOf({ target }: OutlineRow): StepId | null {
  switch (target.kind) {
    case "step": return target.step;
    case "support": return "supports";
    case "load":
    case "load_cases": return "loads";
    case "study": return null;
  }
}

/** What is left of the setup while it is closed. */
function SettingsHandle() {
  const { select, toggleOutline } = useWorkspace();
  const missing = useWorkspaceState((state) => select.gaps(state).length);
  return (
    <button className="settings-open" type="button" aria-expanded={false} data-over-part onClick={toggleOutline}>
      <PanelLeftOpen size={16} aria-hidden="true" />Setup{missing ? <small>{missing} to do</small> : null}
    </button>
  );
}

/** Where the open study stands before its run. */
function SettingsHead() {
  const { select, toggleOutline } = useWorkspace();
  const missing = useWorkspaceState((state) => select.gaps(state).length);
  const study = useWorkspaceState((state) => studyOf(state));
  const name = study && study.type !== "unsupported" ? STUDY_TYPES[study.type].label : null;
  return (
    <div className="settings-head">
      <h2>Setup</h2>
      {name ? <span>{name}</span> : null}
      <small className={missing ? "todo" : "ready"}>{missing ? `${missing} to do` : "Complete"}</small>
      <button className="icon-button" type="button" aria-label="Close the setup" title="Close the setup" onClick={toggleOutline}><PanelLeftClose size={16} aria-hidden="true" /></button>
    </div>
  );
}

function SettingsList() {
  const { toggleAllSettings } = useWorkspace();
  const listsAll = useWorkspaceState((state) => state.settings.listsAll);
  return (
    <aside className="settings-card" id="workspace-outline" aria-label="Setup" data-over-part>
      <SettingsHead />
      {listsAll ? <OutlinePane onNavigate={() => focusForm()} /> : <ul className="settings-rows"><SettingsRows /></ul>}
      <SettingsFoot listsAll={listsAll} onListAll={toggleAllSettings} />
    </aside>
  );
}

/** The setup in the sheet of a phone: the same rows as tiles, and the way to all of them. */
export function PhoneSetup() {
  const { toggleAllSettings } = useWorkspace();
  const listsAll = useWorkspaceState((state) => state.settings.listsAll);
  return (
    <aside className="outline-dock" id="workspace-outline" aria-label="Setup">
      {listsAll ? <OutlinePane onNavigate={() => focusForm()} onBack={toggleAllSettings} /> : (
        <ul className="settings-rows">
          <SettingsRows />
          <li>
            <button className="settings-row" type="button" data-row="all" aria-label="All settings" onClick={toggleAllSettings}>
              <span className="step-tile" aria-hidden="true"><ListTree size={17} /></span>
              <span className="settings-row-words"><strong>All settings</strong><span>And new studies</span></span>
            </button>
          </li>
        </ul>
      )}
    </aside>
  );
}

function SettingsRows() {
  const workspace = useWorkspace();
  const { select, viewer } = workspace;
  const rows = useWorkspaceState(select.outline);
  const openId = useWorkspaceState((state) => state.navigation.openEntry?.id);
  const activeStudyId = useWorkspaceState((state) => state.document.activeStudyId);
  const isOpen = (row: OutlineRow) => (row.target.kind === "study" ? row.target.studyId === activeStudyId : "entryId" in row.target && row.target.entryId === openId);
  // The faces of a row show on the part while it is pointed at, and no longer than the row is there.
  const point = (step: StepId | null) => viewer.setViewer({ pointedStep: step === "supports" || step === "loads" ? step : null });
  useEffect(() => () => viewer.setViewer({ pointedStep: null }), [viewer]);
  return settingsRows(rows).map((row) => {
    const status = STATUS_ICONS[row.status];
    const step = stepOf(row);
    const Icon = step ? STEP_ICONS[step] : FlaskConical;
    return (
      <li key={row.id}>
        <button
          className={`settings-row ${row.status}`}
          type="button"
          data-row={row.id}
          aria-current={isOpen(row) || undefined}
          aria-label={rowName(row)}
          title={row.note ?? row.detail}
          onPointerEnter={() => point(step)}
          onPointerLeave={() => point(null)}
          onFocus={() => point(step)}
          onBlur={() => point(null)}
          onClick={() => {
            openRow(workspace, row);
            if (row.target.kind !== "study") focusForm();
          }}
        >
          <span className="step-tile" data-step={step ?? "study"} aria-hidden="true"><Icon size={17} /></span>
          <span className="settings-row-words">
            <strong>{row.label}</strong>
            <span>{row.detail ?? (row.status === "none" && row.target.kind === "step" ? "None" : null)}</span>
          </span>
          {status ? <status.icon className="outline-row-status" aria-hidden="true" /> : null}
        </button>
      </li>
    );
  });
}

/** What a usual set-up does not need: every row and the tables. */
function SettingsFoot({ listsAll, onListAll }: { listsAll: boolean; onListAll: () => void }) {
  const { store, select, openSheet, hideSettings } = useWorkspace();
  const tables = () => {
    const state = store.getState();
    return sheetTabsFor(studyOf(state), false).map(({ id, label }) => {
      const isShown = state.sheet.tab === id;
      return {
        id,
        label,
        icon: TABLE_ICONS[id],
        detail: tableCount(id, state, select),
        role: "menuitemcheckbox" as const,
        checked: isShown,
        run() {
          openSheet(isShown ? null : id);
          if (!isShown) hideSettings();
        }
      };
    });
  };
  return (
    <div className="settings-foot">
      <button type="button" aria-pressed={listsAll} onClick={onListAll}>All settings</button>
      <MenuButton className="settings-tables" label="Tables" title="Load cases, runs, the mesh check and the log" items={tables}>Tables<ChevronDown size={13} aria-hidden="true" /></MenuButton>
    </div>
  );
}

function FormCard({ children }: { children: ReactNode }) {
  const { closeForm, selection, showSettings } = useWorkspace();
  const openKind = useWorkspaceState((state) => state.navigation.openEntry?.kind);
  const terms = useWorkspaceState((state) => STUDY_TYPES[studyOf(state)?.type ?? "static_stress"].terms);
  const all = openKind === "load" ? terms.loads : terms.supports;
  const card = useRef<HTMLDivElement>(null);
  useReturnFocus(card);
  return (
    <div ref={card} className="settings-card form" id="workspace-outline" data-over-part>
      <div className="settings-form-head">
        {openKind ? (
          <button className="text-button" type="button" aria-label={`Back to all ${all}`} onClick={() => {
            selection.goToStep(openKind === "load" ? "loads" : "supports");
            focusForm();
          }}><ArrowLeft size={15} aria-hidden="true" />All {all}</button>
        ) : (
          <button className="text-button" type="button" onClick={showSettings}><ArrowLeft size={15} aria-hidden="true" />Setup</button>
        )}
        <button className="icon-button" type="button" aria-label="Close the form" title="Close (Esc)" onClick={closeForm}><X size={16} aria-hidden="true" /></button>
      </div>
      {children}
    </div>
  );
}

/** A form that closes gives the keyboard back to what it was opened with: that control or its row in the list, or else the list or the bar. */
function useReturnFocus(card: RefObject<HTMLElement | null>): void {
  // As it is drawn for the first time, that control still has the focus.
  const [opener] = useState(() => document.activeElement);
  useLayoutEffect(() => {
    const form = card.current!;
    // What had the focus can be gone before this card is.
    let isInForm = false;
    const follow = ({ target }: Event) => { isInForm = form.contains(target as Node); };
    document.addEventListener("focusin", follow);
    document.addEventListener("pointerdown", follow);
    return () => {
      document.removeEventListener("focusin", follow);
      document.removeEventListener("pointerdown", follow);
      if (!isInForm) return;
      const rowId = opener?.closest<HTMLElement>("[data-row]")?.dataset.row;
      requestAnimationFrame(() => {
        // Another window size or a comparison only puts it elsewhere.
        if (document.activeElement !== document.body || document.querySelector(".side-panel")) return;
        const control = opener !== document.body && opener instanceof HTMLElement && opener.isConnected ? opener : null;
        const row = rowId ? document.querySelector<HTMLElement>(`.settings-card [data-row="${CSS.escape(rowId)}"]`) : null;
        (control ?? row ?? document.querySelector<HTMLElement>(".settings-card [data-row]") ?? document.querySelector<HTMLElement>(".settings-open"))?.focus();
      });
    };
  }, [card, opener]);
}

const focusForm = () => requestAnimationFrame(() => document.querySelector<HTMLElement>(".side-panel h2")?.focus());
