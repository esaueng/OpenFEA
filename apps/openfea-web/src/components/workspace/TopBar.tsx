import { useMemo, type CSSProperties } from "react";
import { CloudUpload, HardDrive, PanelLeft, RotateCcw, Search, X } from "lucide-react";
import type { Project } from "@openfea/schema";
import type { CloudBackupPreference } from "../../cloudBackup";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { isSolverRunning } from "../../state/workspaceState";
import { KeyboardShortcutGuide } from "../BottomPanel";
import { OpenFeaLogoMark } from "../OpenFeaLogoMark";
import { ProjectMenu } from "../ProjectMenu";
import { currentPlace } from "./OutlinePane";
import { ProjectNameChip } from "./ProjectNameChip";

/** Below this width the outline opens over the viewer instead of beside it. Matches shell.css. */
export const OUTLINE_DRAWER_QUERY = "(max-width: 1180px)";

export function TopBar({ project, hasStudy }: { project: Project; hasStudy: boolean }) {
  const workspace = useWorkspace();
  const { documents, projects, library, persistence, select, openPopover, togglePopover } = workspace;
  const popover = useWorkspaceState((state) => state.popover);
  const themeMode = useWorkspaceState((state) => state.preferences.themeMode);
  const canUndo = useWorkspaceState(select.canUndo);
  const canRedo = useWorkspaceState(select.canRedo);
  const undoLabel = useWorkspaceState((state) => state.document.undo.at(-1)?.label);
  const redoLabel = useWorkspaceState((state) => state.document.redo.at(-1)?.label);
  return (
    <header className="topbar">
      {hasStudy ? <OutlineButton /> : null}
      <button className="brand brand-button" type="button" onClick={projects.showStart} title="Back to start menu" aria-label="Back to start menu">
        <OpenFeaLogoMark />OpenFEA <span className="beta-tag">Beta</span>
      </button>
      <div className="topbar-divider topbar-divider-project" />
      <div className="breadcrumb">
        <ProjectNameChip name={project.name} onRename={documents.renameProject} />
      </div>
      {hasStudy ? (
        <button className="command-search" type="button" aria-label="Search commands" aria-haspopup="dialog" title="Search commands (Ctrl/Cmd K)" onClick={() => openPopover("commands")}>
          <Search size={15} aria-hidden="true" /><span>Search commands</span><kbd>Ctrl K</kbd>
        </button>
      ) : null}
      <div className="topbar-tools" aria-label="Workspace tools">
        <div className="history-tools" role="group" aria-label="Undo and redo">
          <button className="icon-button history-button" type="button" title={undoLabel ? `Undo: ${undoLabel}` : "Undo last change"} aria-label="Undo last change" disabled={!canUndo} onClick={documents.undo}>
            <RotateCcw size={18} aria-hidden="true" />
          </button>
          <button className="icon-button history-button" type="button" title={redoLabel ? `Redo: ${redoLabel}` : "Redo last change"} aria-label="Redo last change" disabled={!canRedo} onClick={documents.redo}>
            <RotateCcw className="redo-icon" size={18} aria-hidden="true" />
          </button>
        </div>
        {popover === "shortcuts" ? <ShortcutPopover /> : null}
      </div>
      <div className="project-menu-anchor">
        <ProjectMenu
          open={popover === "project"}
          onToggle={() => togglePopover("project")}
          onClose={() => openPopover(null)}
          library={library}
          openProjectId={persistence.openProjectId()}
          onNewProject={() => void projects.create()}
          onOpenProjectFile={(file) => void projects.openFile(file)}
          onOpenStored={(id) => void projects.openStored(id)}
          onSaveToFile={() => void projects.saveToFile()}
          themeMode={themeMode}
          unitSystem={project.unitSystem}
          onThemeModeChange={workspace.setTheme}
          onUnitSystemChange={documents.setUnitSystem}
          onOpenValidationGallery={() => openPopover("gallery")}
          onOpenShortcutGuide={() => openPopover("shortcuts")}
        />
      </div>
      <StorageButton open={popover === "storage"} onToggle={() => togglePopover("storage")} />
      {hasStudy ? <RunButton /> : null}
    </header>
  );
}

/** Shows and hides the outline. Where it does not fit beside the viewer, the button also says what is open. */
function OutlineButton() {
  const workspace = useWorkspace();
  const drawer = useMediaQuery(OUTLINE_DRAWER_QUERY);
  const open = useWorkspaceState((state) => (drawer ? state.popover === "outline" : state.preferences.outlineDocked));
  const place = useWorkspaceState(useMemo(() => currentPlace(workspace), [workspace]));
  return (
    <button
      className="outline-button"
      type="button"
      aria-label={drawer ? `Project outline: ${place}` : "Project outline"}
      aria-expanded={open}
      aria-controls="workspace-outline"
      title={drawer ? place : open ? "Hide the outline" : "Show the outline"}
      onClick={() => (drawer ? workspace.togglePopover("outline") : workspace.toggleOutline())}
    >
      <PanelLeft size={18} aria-hidden="true" />
      {drawer ? <span>{place}</span> : null}
    </button>
  );
}

function ShortcutPopover() {
  const { openPopover, toggleSingleKeyShortcuts } = useWorkspace();
  const singleKeyShortcuts = useWorkspaceState((state) => state.preferences.singleKeyShortcuts);
  const close = () => openPopover(null);
  const popoverRef = useFocusTrap<HTMLDivElement>(true, close);
  return (
    <>
      <div className="shortcut-popover-backdrop" aria-hidden="true" onMouseDown={close} />
      <div ref={popoverRef} className="shortcut-popover" id="workspace-shortcut-guide" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <button className="shortcut-popover-close" type="button" aria-label="Close keyboard shortcuts" onClick={close}>
          <X size={16} aria-hidden="true" />
        </button>
        <KeyboardShortcutGuide />
        <label className="shortcut-toggle">
          <input type="checkbox" aria-label="Single-key shortcuts" checked={singleKeyShortcuts} onChange={toggleSingleKeyShortcuts} />
          <span>
            <strong>Single-key shortcuts</strong>
            <small>Enable the keys without Ctrl or Cmd, such as N and H, when you are not typing in a field.</small>
          </span>
        </label>
      </div>
    </>
  );
}

function StorageButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const preference = useWorkspaceState((state) => state.storage.preference);
  const { label, spoken } = storageStatus(preference);
  return (
    <button
      className={`storage-status-button ${preference ?? "unselected"}`}
      type="button"
      aria-label={`Project storage: ${spoken}`}
      aria-expanded={open}
      aria-controls="project-storage-notice"
      title="Review project storage choice"
      onClick={onToggle}
    >
      {preference === "cloud" ? <CloudUpload size={15} aria-hidden="true" /> : <HardDrive size={15} aria-hidden="true" />}
      <span>{label}</span>
    </button>
  );
}

function storageStatus(preference: CloudBackupPreference | null): { label: string; spoken: string } {
  switch (preference) {
    case "cloud": return { label: "Recovery on", spoken: "recovery on" };
    case "local": return { label: "Local only", spoken: "local only" };
    case null: return { label: "Storage", spoken: "choose storage" };
  }
}

function RunButton() {
  const { runs, select } = useWorkspace();
  const running = useWorkspaceState(isSolverRunning);
  const progress = useWorkspaceState((state) => Math.round(Math.max(0, Math.min(100, state.run.progress))));
  const canRun = useWorkspaceState(select.canRun);
  const missing = useWorkspaceState((state) => select.missingRunItems(state).join(", "));
  // With a current result on screen its report is the main action, not the same run again.
  const resultCurrent = useWorkspaceState((state) => select.resultDisplayEligible(state) && !select.resultsOutdatedBy(state));
  if (running) {
    return (
      <button
        className="primary topbar-action running"
        type="button"
        onClick={() => void runs.stop()}
        title="Stop the running simulation"
        aria-label={`Stop simulation: ${progress}% complete`}
        aria-busy="true"
        style={{ "--run-progress": `${progress}%` } as CSSProperties}
      >
        <span aria-hidden="true">■</span><span className="topbar-action-label">Stop {progress}%</span>
      </button>
    );
  }
  return (
    <>
      <button
        className={`${resultCurrent ? "secondary" : "primary"} topbar-action`}
        type="button"
        onClick={() => void runs.start()}
        disabled={!canRun}
        title={missing ? `Complete before running: ${missing}` : "Run simulation"}
        aria-label="Run simulation"
        // Assistive tech does not reliably read `title` once aria-label names the button.
        aria-describedby={missing ? "topbar-run-blocked-reason" : undefined}
      >
        <span aria-hidden="true">▶</span><span className="topbar-action-label">Run simulation</span>
      </button>
      {missing ? <span className="visually-hidden" id="topbar-run-blocked-reason">{`Run is blocked. Complete before running: ${missing}.`}</span> : null}
    </>
  );
}
