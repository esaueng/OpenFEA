import { ChevronDown, RotateCcw, Search } from "lucide-react";
import type { Project } from "@openfea/schema";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { settingsView } from "../../state/workspaceState";
import { ShownMenus } from "./ShownMenu";
import { WorkspaceProjectMenu } from "./TopBar";
import "../../styles/lean.css";

/** The one bar over the part of a wide window: the project with its settings, what the part shows, undo and the search. */
export function WorkBar({ project }: { project: Project }) {
  const { documents, select, openPopover, toggleOutline } = useWorkspace();
  const isOpen = useWorkspaceState((state) => settingsView(state) !== null);
  const asksForStorage = useWorkspaceState(({ storage }) => storage.recoveryNeeded && storage.preference === null);
  const canUndo = useWorkspaceState(select.canUndo);
  const canRedo = useWorkspaceState(select.canRedo);
  const undoLabel = useWorkspaceState((state) => state.document.undo.at(-1)?.label);
  const redoLabel = useWorkspaceState((state) => state.document.redo.at(-1)?.label);
  return (
    <header className="topbar work-bar" data-over-part>
      <button className="outline-button" type="button" aria-expanded={isOpen} aria-controls="workspace-outline" title={isOpen ? "Close the settings" : `${project.name}: show the settings`} onClick={toggleOutline}>
        <span className="project-button-text">
          <span><span className="visually-hidden">Project: </span>{project.name}</span>
          {asksForStorage ? <small className="storage-needed">Choose storage</small> : null}
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <ShownMenus />
      <span className="work-bar-line" aria-hidden="true" />
      <button className="icon-button" type="button" title={undoLabel ? `Undo: ${undoLabel}` : "Undo last change"} aria-label="Undo last change" disabled={!canUndo} onClick={documents.undo}>
        <RotateCcw aria-hidden="true" />
      </button>
      {canRedo ? (
        <button className="icon-button" type="button" title={redoLabel ? `Redo: ${redoLabel}` : "Redo last change"} aria-label="Redo last change" onClick={documents.redo}>
          <RotateCcw className="redo-icon" aria-hidden="true" />
        </button>
      ) : null}
      <button className="icon-button" type="button" aria-label="Search commands" aria-haspopup="dialog" title="Search commands (Ctrl/Cmd K)" onClick={() => openPopover("commands")}>
        <Search aria-hidden="true" />
      </button>
      <WorkspaceProjectMenu project={project} />
    </header>
  );
}
