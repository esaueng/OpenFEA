import { Moon, RotateCcw, Search, Sun } from "lucide-react";
import type { Project } from "@openfea/schema";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { OpenFeaLogoMark } from "../OpenFeaLogoMark";
import { ProjectButton } from "../ProjectMenu";
import { ShownMenus } from "./ShownMenu";
import { WorkspaceProjectMenu } from "./TopBar";
import "../../styles/lean.css";
import "../../styles/bench.css";

/** Over the part of a wide window: the project at the left, what the part shows in the middle, and undo and the search at the right. */
export function WorkBar({ project }: { project: Project }) {
  const { documents, projects, select, openPopover, setTheme, togglePopover } = useWorkspace();
  const isMenuOpen = useWorkspaceState((state) => state.popover === "project");
  const asksForStorage = useWorkspaceState(({ storage }) => storage.recoveryNeeded && storage.preference === null);
  const themeMode = useWorkspaceState((state) => state.preferences.themeMode);
  const canUndo = useWorkspaceState(select.canUndo);
  const canRedo = useWorkspaceState(select.canRedo);
  const undoLabel = useWorkspaceState((state) => state.document.undo.at(-1)?.label);
  const redoLabel = useWorkspaceState((state) => state.document.redo.at(-1)?.label);
  const isLight = themeMode === "light";
  return (
    <header className="topbar work-bar">
      <div className="bar-card bar-project" data-over-part>
        <button className="icon-button bar-home" type="button" title="Back to start page" aria-label="Back to start page" onClick={projects.showStart}><OpenFeaLogoMark /></button>
        <ProjectButton open={isMenuOpen} onToggle={() => togglePopover("project")} name={project.name} storageNeeded={asksForStorage} />
        <WorkspaceProjectMenu project={project} />
      </div>
      <div className="bar-card bar-shown" data-over-part>
        <ShownMenus />
      </div>
      <div className="bar-card bar-tools" data-over-part>
        <button className="icon-button" type="button" title={undoLabel ? `Undo: ${undoLabel}` : "Undo last change"} aria-label="Undo last change" disabled={!canUndo} onClick={documents.undo}>
          <RotateCcw aria-hidden="true" />
        </button>
        <button className="icon-button" type="button" title={redoLabel ? `Redo: ${redoLabel}` : "Redo last change"} aria-label="Redo last change" disabled={!canRedo} onClick={documents.redo}>
          <RotateCcw className="redo-icon" aria-hidden="true" />
        </button>
        <button className="icon-button" type="button" aria-label="Search commands" aria-haspopup="dialog" title="Search commands (Ctrl/Cmd K)" onClick={() => openPopover("commands")}>
          <Search aria-hidden="true" />
        </button>
        <button className="icon-button" type="button" aria-label="Light theme" aria-pressed={isLight} title={isLight ? "Use the dark theme" : "Use the light theme"} onClick={() => setTheme(isLight ? "dark" : "light")}>
          {isLight ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
        </button>
      </div>
    </header>
  );
}
