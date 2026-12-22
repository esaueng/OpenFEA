import type { CSSProperties } from "react";
import { CloudUpload, FlaskConical, HardDrive, Keyboard, RotateCcw, X } from "lucide-react";
import type { Project, Study } from "@openfea/schema";
import type { CloudBackupPreference } from "../../cloudBackup";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { isSolverRunning } from "../../state/workspaceState";
import { KeyboardShortcutGuide } from "../BottomPanel";
import { OpenFeaLogoMark } from "../OpenFeaLogoMark";
import { ProjectMenu } from "../ProjectMenu";
import { StepNav } from "../StepNav";
import { ProjectNameChip } from "./ProjectNameChip";
import { StudySwitcher } from "./StudySwitcher";

export function TopBar({ project, study }: { project: Project; study: Study | null }) {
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
      <button className="brand brand-button" type="button" onClick={projects.showStart} title="Back to start menu" aria-label="Back to start menu">
        <OpenFeaLogoMark />OpenFEA <span className="beta-tag">Beta</span>
      </button>
      <div className="topbar-divider topbar-divider-project" />
      <div className="breadcrumb">
        <ProjectNameChip name={project.name} onRename={documents.renameProject} />
      </div>
      {study ? <StudySwitcher studies={project.studies} study={study} /> : <span className="topbar-no-study">No simulation</span>}
      {study ? <WorkflowSteps study={study} /> : null}
      <div className="topbar-tools" aria-label="Workspace tools">
        <div className="history-tools" role="group" aria-label="Undo and redo">
          <button className="icon-button history-button" type="button" title={undoLabel ? `Undo: ${undoLabel}` : "Undo last change"} aria-label="Undo last change" disabled={!canUndo} onClick={documents.undo}>
            <RotateCcw size={18} aria-hidden="true" />
          </button>
          <button className="icon-button history-button" type="button" title={redoLabel ? `Redo: ${redoLabel}` : "Redo last change"} aria-label="Redo last change" disabled={!canRedo} onClick={documents.redo}>
            <RotateCcw className="redo-icon" size={18} aria-hidden="true" />
          </button>
        </div>
        <button className="icon-button" type="button" title="Open validation gallery" aria-label="Open validation gallery" aria-expanded={popover === "gallery"} onClick={() => openPopover("gallery")}>
          <FlaskConical size={17} aria-hidden="true" />
        </button>
        <button
          className="icon-button"
          type="button"
          aria-expanded={popover === "shortcuts"}
          aria-controls="workspace-shortcut-guide"
          title="Show keyboard shortcuts"
          aria-label="Show keyboard shortcuts"
          onClick={() => togglePopover("shortcuts")}
        >
          <Keyboard size={17} aria-hidden="true" />
        </button>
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
      {study ? <RunButton /> : null}
    </header>
  );
}

/** The workflow stepper. The bar and the strip below it (under 980px) each show one; CSS picks. */
export function WorkflowSteps({ study }: { study: Study }) {
  const { select, selection } = useWorkspace();
  const activeStep = useWorkspaceState((state) => state.navigation.activeStep);
  const hasCurrentResults = useWorkspaceState((state) => select.resultDisplayEligible(state) && !select.resultsOutdatedBy(state));
  const readiness = useWorkspaceState(select.readiness);
  const notice = useWorkspaceState(select.notice);
  return (
    <StepNav
      activeStep={activeStep}
      study={study}
      hasResults={hasCurrentResults}
      readiness={readiness}
      notices={notice?.step ? { [notice.step]: notice.tone } : {}}
      onSelect={selection.goToStep}
    />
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
            <small>Enable N, B, and H when you are not typing in a field.</small>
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
        className="primary topbar-action"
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
