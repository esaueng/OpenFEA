import { useMemo } from "react";
import { ArrowLeft, PanelLeft, RotateCcw, Search } from "lucide-react";
import type { Project } from "@openfea/schema";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { OpenFeaLogoMark } from "../OpenFeaLogoMark";
import { ProjectMenu } from "../ProjectMenu";
import { currentPlace } from "./OutlinePane";
import "../../styles/top-bar.css";

/** Below this width the outline opens over the viewer instead of beside it. Matches top-bar.css. */
export const OUTLINE_DRAWER_QUERY = "(max-width: 1180px)";

export function TopBar({ project, hasStudy }: { project: Project; hasStudy: boolean }) {
  const workspace = useWorkspace();
  const { documents, projects, library, persistence, select, openPopover, togglePopover } = workspace;
  const popover = useWorkspaceState((state) => state.popover);
  const storage = useWorkspaceState((state) => state.storage);
  const themeMode = useWorkspaceState((state) => state.preferences.themeMode);
  const canUndo = useWorkspaceState(select.canUndo);
  const canRedo = useWorkspaceState(select.canRedo);
  const undoLabel = useWorkspaceState((state) => state.document.undo.at(-1)?.label);
  const redoLabel = useWorkspaceState((state) => state.document.redo.at(-1)?.label);
  return (
    <header className="topbar">
      {hasStudy ? <OutlineButton /> : null}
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
