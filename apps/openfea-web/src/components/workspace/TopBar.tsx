import { ArrowLeft, RotateCcw, Search } from "lucide-react";
import type { Project } from "@openfea/schema";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { OpenFeaLogoMark } from "../OpenFeaLogoMark";
import { ProjectButton, ProjectMenuPopover } from "../ProjectMenu";
import "../../styles/top-bar.css";

/** The bar over a phone, and over a project without a study. */
export function TopBar({ project, hasStudy }: { project: Project; hasStudy: boolean }) {
  const { documents, projects, select, openPopover, togglePopover } = useWorkspace();
  const popover = useWorkspaceState((state) => state.popover);
  const storage = useWorkspaceState((state) => state.storage);
  const canUndo = useWorkspaceState(select.canUndo);
  const canRedo = useWorkspaceState(select.canRedo);
  const undoLabel = useWorkspaceState((state) => state.document.undo.at(-1)?.label);
  const redoLabel = useWorkspaceState((state) => state.document.redo.at(-1)?.label);
  return (
    <header className="topbar">
      <button className="brand-button" type="button" onClick={projects.showStart} title="Back to start page" aria-label="Back to start page">
        <ArrowLeft className="brand-back" size={18} aria-hidden="true" />
        <OpenFeaLogoMark /><span>OpenFEA <small>Beta</small></span>
      </button>
      <div className="project-menu-anchor">
        <ProjectButton open={popover === "project"} onToggle={() => togglePopover("project")} name={project.name} storageNeeded={storage.recoveryNeeded && storage.preference === null} />
        <WorkspaceProjectMenu project={project} />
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

/** The menu of the project, while it is open. */
export function WorkspaceProjectMenu({ project }: { project: Project }) {
  const { documents, projects, library, persistence, select, setTheme, openPopover } = useWorkspace();
  const isOpen = useWorkspaceState((state) => state.popover === "project");
  const storage = useWorkspaceState((state) => state.storage);
  const themeMode = useWorkspaceState((state) => state.preferences.themeMode);
  const redoLabel = useWorkspaceState((state) => (select.canRedo(state) ? state.document.redo.at(-1)?.label : undefined));
  if (!isOpen) return null;
  return (
    <ProjectMenuPopover
      onClose={() => openPopover(null)}
      name={project.name}
      onRename={documents.renameProject}
      redoLabel={redoLabel}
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
      onThemeModeChange={setTheme}
      onUnitSystemChange={documents.setUnitSystem}
      onOpenValidationGallery={() => openPopover("gallery")}
      onOpenShortcutGuide={() => openPopover("shortcuts")}
    />
  );
}
