import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { STUDY_TYPES } from "@openfea/study-core";
import { ArrowLeft, ChevronDown, X } from "lucide-react";
import { openRow } from "../../state/commands";
import { settingsRows, type OutlineRow } from "../../state/outline";
import { sheetTabsFor } from "../../state/sheetTabs";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { settingsView, studyOf } from "../../state/workspaceState";
import { MenuButton } from "../ui/PopupMenu";
import { OutlinePane, rowName, STATUS_ICONS } from "./OutlinePane";
import { tableCount } from "./TableSheet";

/** Under the name of the project: how the study is set up, or in its place the form of one setting. */
export function SettingsCard({ children }: { /** The form. */ children: ReactNode }) {
  const view = useWorkspaceState((state) => (state.comparison ? null : settingsView(state)));
  if (view === "form") return <FormCard>{children}</FormCard>;
  return view === "list" ? <SettingsList /> : null;
}

function SettingsList() {
  const workspace = useWorkspace();
  const { select, toggleAllSettings } = workspace;
  const rows = useWorkspaceState(select.outline);
  const listsAll = useWorkspaceState((state) => state.settings.listsAll);
  const openId = useWorkspaceState((state) => state.navigation.openEntry?.id);
  const activeStudyId = useWorkspaceState((state) => state.document.activeStudyId);
  const isOpen = (row: OutlineRow) => (row.target.kind === "study" ? row.target.studyId === activeStudyId : "entryId" in row.target && row.target.entryId === openId);
  return (
    <aside className="settings-card" id="workspace-outline" aria-label="Settings" data-over-part>
      {listsAll ? <OutlinePane onNavigate={() => focusForm()} /> : (
        <ul className="settings-rows">
          {settingsRows(rows).map((row) => {
            const status = row.status === "done" ? null : STATUS_ICONS[row.status];
            return (
              <li key={row.id}>
                <button
                  className={`settings-row ${row.status}`}
                  type="button"
                  data-row={row.id}
                  aria-current={isOpen(row) || undefined}
                  aria-label={rowName(row)}
                  title={row.note ?? row.detail}
                  onClick={() => {
                    openRow(workspace, row);
                    if (row.target.kind !== "study") focusForm();
                  }}
                >
                  <strong>{row.label}</strong>
                  <span>{row.detail ?? (row.status === "none" && row.target.kind === "step" ? "None" : null)}</span>
                  {status ? <status.icon className="outline-row-status" aria-hidden="true" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <SettingsFoot listsAll={listsAll} onListAll={toggleAllSettings} />
    </aside>
  );
}

/** What a usual set-up does not need: every row, the tables and the project itself. */
function SettingsFoot({ listsAll, onListAll }: { listsAll: boolean; onListAll: () => void }) {
  const { store, select, openSheet, hideSettings, togglePopover } = useWorkspace();
  const asksForStorage = useWorkspaceState(({ storage }) => storage.recoveryNeeded && storage.preference === null);
  const isProjectOpen = useWorkspaceState((state) => state.popover === "project");
  const tables = () => {
    const state = store.getState();
    return sheetTabsFor(studyOf(state), false).map(({ id, label }) => {
      const isShown = state.sheet.tab === id;
      return {
        id,
        label,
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
      <button type="button" aria-expanded={isProjectOpen} aria-controls="workspace-project-menu" title="Name, files, storage, units and theme" onClick={() => togglePopover("project")}>
        Project{asksForStorage ? <small className="storage-needed">Choose storage</small> : null}
      </button>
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
          <button className="text-button" type="button" onClick={showSettings}><ArrowLeft size={15} aria-hidden="true" />Settings</button>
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
        (control ?? row ?? document.querySelector<HTMLElement>(".settings-card [data-row]") ?? document.querySelector<HTMLElement>(".work-bar .outline-button"))?.focus();
      });
    };
  }, [card, opener]);
}

const focusForm = () => requestAnimationFrame(() => document.querySelector<HTMLElement>(".side-panel h2")?.focus());
