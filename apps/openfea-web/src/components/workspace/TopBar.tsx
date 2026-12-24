import { ArrowLeft, PanelLeft, RotateCcw, Search } from "lucide-react";
import type { Project } from "@openfea/schema";
import { ONE_COLUMN_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { OpenFeaLogoMark } from "../OpenFeaLogoMark";
import { ProjectMenu } from "../ProjectMenu";
import "../../styles/top-bar.css";

export function TopBar({ project, hasStudy }: { project: Project; hasStudy: boolean }) {
  const workspace = useWorkspace();
  const { documents, projects, library, persistence, select, openPopover, togglePopover } = workspace;
  const inPhoneFrame = useMediaQuery(ONE_COLUMN_QUERY);
  const popover = useWorkspaceState((state) => state.popover);
  const storage = useWorkspaceState((state) => state.storage);
  const themeMode = useWorkspaceState((state) => state.preferences.themeMode);
  const canUndo = useWorkspaceState(select.canUndo);
  const canRedo = useWorkspaceState(select.canRedo);
  const undoLabel = useWorkspaceState((state) => state.document.undo.at(-1)?.label);
  const redoLabel = useWorkspaceState((state) => state.document.redo.at(-1)?.label);
  return (
    <header className="topbar">
      {hasStudy && !inPhoneFrame ? <OutlineButton /> : null}
      <button className="brand-button" type="button" onClick={projects.showStart} title="Back to start page" aria-label="Back to start page">
        <ArrowLeft className="brand-back" size={18} aria-hidden="true" />
        <OpenFeaLogoMark /><span>OpenFEA <small>Beta</small></span>
      </button>
      <div className="project-menu-anchor">
        <ProjectMenu
          open={popover === "project"}
          onToggle={() => togglePopover("project")}
          onClose={() => openPopover(null)}
          name={project.name}
          onRename={documents.renameProject}
          redoLabel={canRedo ? redoLabel : undefined}
          onRedo={documents.redo}
          library={library}
          openProjectId={persistence.openProjectId()}
          onNewProject={projects.showStart}
          onOpenProjectFile={(file) => void projects.openFile(file)}
          onOpenStored={(id) => void projects.openStored(id)}
          onSaveToFile={() => void projects.saveToFile()}
          storagePreference={storage.preference}
          storageNeeded={storage.recoveryNeeded && storage.preference === null}
          onOpenStorage={() => openPopover("storage")}
          themeMode={themeMode}
          unitSystem={project.unitSystem}
          onThemeModeChange={workspace.setTheme}
          onUnitSystemChange={documents.setUnitSystem}
          onOpenValidationGallery={() => openPopover("gallery")}
          onOpenShortcutGuide={() => openPopover("shortcuts")}
        />
      </div>
      {hasStudy ? (
        <button className="command-search" type="button" aria-label="Search commands" aria-haspopup="dialog" title="Search commands (Ctrl/Cmd K)" onClick={() => openPopover("commands")}>
          <Search size={16} aria-hidden="true" /><span>Search commands</span><kbd>Ctrl K</kbd>
        </button>
      ) : null}
      <div className="history-tools" role="group" aria-label="Undo and redo">
        <button className="icon-button" type="button" title={undoLabel ? `Undo: ${undoLabel}` : "Undo last change"} aria-label="Undo last change" disabled={!canUndo} onClick={documents.undo}>
          <RotateCcw aria-hidden="true" />
        </button>
        <button className="icon-button redo-button" type="button" title={redoLabel ? `Redo: ${redoLabel}` : "Redo last change"} aria-label="Redo last change" disabled={!canRedo} onClick={documents.redo}>
          <RotateCcw className="redo-icon" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}

function OutlineButton() {
  const { toggleOutline } = useWorkspace();
  const open = useWorkspaceState((state) => state.preferences.outlineDocked);
  return (
    <button className="outline-button" type="button" aria-label="Project outline" aria-expanded={open} aria-controls="workspace-outline" title={open ? "Hide the outline" : "Show the outline"} onClick={toggleOutline}>
      <PanelLeft size={18} aria-hidden="true" />
    </button>
  );
}
