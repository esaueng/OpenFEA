import { useState } from "react";
import type { LibraryEntry } from "../lib/projectLibrary";
import type { RecentProjectEntry } from "../recentProjects";

export const PROJECT_FILE_ACCEPT = ".json,.openfea,.openfea.json,.opencae,.opencae.json,application/json";

interface RecentProjectsProps {
  /** Projects stored in this browser, most recently opened first. */
  projects: readonly LibraryEntry[];
  /** Files opened before this browser kept its own projects. Opening one stores it. */
  files?: readonly RecentProjectEntry[];
  busy?: boolean;
  onOpen: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onOpenFile?: (entry: RecentProjectEntry) => void;
  onForgetFile?: (id: string) => void;
}

export function RecentProjects({ projects, files = [], busy = false, onOpen, onRename, onDelete, onOpenFile, onForgetFile }: RecentProjectsProps) {
  const [editing, setEditing] = useState<{ id: string; action: "rename" | "delete"; open: boolean } | null>(null);
  const done = () => setEditing((current) => current && { ...current, open: false });
  return (
    <section className="recent-projects" aria-labelledby="recent-projects-title">
      <div className="start-section-header recent-projects-header">
        <h2 id="recent-projects-title">Recent</h2>
      </div>
      {projects.length + files.length === 0 ? <p className="recent-projects-empty">Projects you create or open are kept in this browser and appear here.</p> : (
        <ul>
          {projects.map((project) => {
            const action = editing?.id === project.id ? editing.action : null;
            return (
              <li key={project.id}>
                {!action || !editing?.open ? (
                  <ProjectRow project={project} busy={busy} returnFocusTo={action} onOpen={onOpen} onEdit={(next) => setEditing({ id: project.id, action: next, open: true })} />
                ) : action === "rename" ? (
                  <RenameProject name={project.name} onCancel={done} onRename={(name) => { done(); onRename(project.id, name); }} />
                ) : (
                  <DeleteProject name={project.name} onCancel={done} onDelete={() => { done(); onDelete(project.id); }} />
                )}
              </li>
            );
          })}
          {files.map((entry) => (
            <li key={entry.id}>
              <span><strong>{entry.projectName}</strong><small>File: {entry.filename}</small></span>
              <button type="button" aria-label={`Open ${entry.filename}`} disabled={busy} onClick={() => onOpenFile?.(entry)}>Open</button>
              <button type="button" aria-label={`Remove ${entry.projectName} from Recent`} disabled={busy} onClick={() => onForgetFile?.(entry.id)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface ProjectRowProps {
  project: LibraryEntry;
  busy: boolean;
  /** The button whose form just closed, which the keyboard goes back to. */
  returnFocusTo: "rename" | "delete" | null;
  onOpen: (id: string) => void;
  onEdit: (action: "rename" | "delete") => void;
}

function ProjectRow({ project, busy, returnFocusTo, onOpen, onEdit }: ProjectRowProps) {
  return (
    <>
      <span><strong>{project.name}</strong><small>{projectSummary(project)}</small></span>
      <button type="button" aria-label={`Open ${project.name}`} disabled={busy} onClick={() => onOpen(project.id)}>Open</button>
      <button type="button" aria-label={`Rename ${project.name}`} disabled={busy} autoFocus={returnFocusTo === "rename"} onClick={() => onEdit("rename")}>Rename</button>
      <button type="button" aria-label={`Delete ${project.name}`} disabled={busy} autoFocus={returnFocusTo === "delete"} onClick={() => onEdit("delete")}>Delete</button>
    </>
  );
}

function DeleteProject({ name, onDelete, onCancel }: { name: string; onDelete: () => void; onCancel: () => void }) {
  return (
    <div className="recent-project-delete" role="group" aria-label={`Delete ${name}`}>
      <span><strong>Delete {name}?</strong><small>Its setup and results are removed from this browser. This cannot be undone.</small></span>
      <button type="button" onClick={onDelete}>Delete</button>
      <button type="button" autoFocus onClick={onCancel}>Keep</button>
    </div>
  );
}

function RenameProject({ name, onRename, onCancel }: { name: string; onRename: (name: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(name);
  return (
    <form
      className="recent-project-rename"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim()) onRename(draft);
      }}
    >
      <input
        aria-label="Project name"
        value={draft}
        autoFocus
        required
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => { if (event.key === "Escape") onCancel(); }}
      />
      <button type="submit">Save name</button>
      <button type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}

const SAVED_AT = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function projectSummary({ studyCount, savedAt }: Pick<LibraryEntry, "studyCount" | "savedAt">): string {
  const studies = studyCount === 1 ? "1 study" : `${studyCount} studies`;
  return `${studies} · saved ${SAVED_AT.format(savedAt)}`;
}
