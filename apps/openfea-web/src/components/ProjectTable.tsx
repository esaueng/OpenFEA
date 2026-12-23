import { useRef, useState, type MouseEvent } from "react";
import { MoreHorizontal } from "lucide-react";
import type { LibraryEntry } from "../lib/projectLibrary";
import type { RecentProjectEntry } from "../recentProjects";
import { sampleAnalysisOptionFor } from "./sampleAnalysisOptions";
import { MenuButton } from "./ui/PopupMenu";

const ROWS_AT_FIRST = 6;
const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

interface ProjectTableProps {
  /** Projects stored in this browser. */
  projects: readonly LibraryEntry[];
  /** Files opened before this browser kept its own projects. Opening one stores it. */
  files: readonly RecentProjectEntry[];
  onOpen: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onOpenFile: (entry: RecentProjectEntry) => void;
  onForgetFile: (id: string) => void;
}

/** Every project this browser knows, the one saved last first. */
export function ProjectTable({ projects, files, onOpen, onRename, onDelete, onOpenFile, onForgetFile }: ProjectTableProps) {
  const [showsAll, setShowsAll] = useState(false);
  const rows = [
    ...projects.map((project) => ({ at: project.savedAt, row: <ProjectRow key={project.id} project={project} onOpen={onOpen} onRename={onRename} onDelete={onDelete} /> })),
    ...files.map((entry) => ({ at: entry.lastOpenedAt, row: <FileRow key={entry.id} entry={entry} onOpenFile={onOpenFile} onForgetFile={onForgetFile} /> }))
  ].sort((left, right) => right.at - left.at).map(({ row }) => row);
  if (!rows.length) return <p className="start-note">Projects you start or open are kept in this browser and listed here.</p>;
  return (
    <>
      <table className="project-table">
        <thead>
          <tr><th scope="col">Project</th><th scope="col">Question</th><th scope="col">Answer</th><th scope="col">Last saved</th><td /></tr>
        </thead>
        <tbody>{showsAll ? rows : rows.slice(0, ROWS_AT_FIRST)}</tbody>
      </table>
      {rows.length > ROWS_AT_FIRST ? (
        <button className="text-button" type="button" aria-expanded={showsAll} onClick={() => setShowsAll(!showsAll)}>
          {showsAll ? `Show the first ${ROWS_AT_FIRST}` : `Show all ${rows.length}`}
        </button>
      ) : null}
    </>
  );
}

function ProjectRow({ project: { id, name, openStudy, savedAt }, onOpen, onRename, onDelete }: { project: LibraryEntry } & Pick<ProjectTableProps, "onOpen" | "onRename" | "onDelete">) {
  const [editing, setEditing] = useState<"rename" | "delete" | null>(null);
  const menuRef = useRef<HTMLTableCellElement>(null);
  const answer = openStudy?.answer;

  function done() {
    menuRef.current?.querySelector("button")?.focus();
    setEditing(null);
  }

  return (
    <tr onClick={editing ? undefined : openedByRow(() => onOpen(id))}>
      {editing ? (
        <td key="form" colSpan={4}>
          {editing === "rename"
            ? <RenameProject name={name} onCancel={done} onRename={(next) => { done(); onRename(id, next); }} />
            : <DeleteProject name={name} onCancel={done} onDelete={() => { done(); onDelete(id); }} />}
        </td>
      ) : (
        <>
          <th scope="row"><button type="button" onClick={() => onOpen(id)}>{name}</button></th>
          <td>{openStudy ? sampleAnalysisOptionFor(openStudy.type).question : <NotKnown />}</td>
          <td>{answer ? <><strong className={answer.tone}>{answer.word}</strong>{answer.sentence ? <small>{answer.sentence}</small> : null}</> : <NotKnown />}</td>
          <td>{DATE.format(savedAt)}</td>
        </>
      )}
      <td key="menu" ref={menuRef}>
        <MenuButton className="icon-button" label={`More for ${name}`} items={() => [
          { id: "rename", label: "Rename", run: () => setEditing("rename") },
          { id: "delete", label: "Delete", destructive: true, run: () => setEditing("delete") }
        ]}><MoreHorizontal aria-hidden="true" /></MenuButton>
      </td>
    </tr>
  );
}

function FileRow({ entry, onOpenFile, onForgetFile }: { entry: RecentProjectEntry } & Pick<ProjectTableProps, "onOpenFile" | "onForgetFile">) {
  const { id, projectName, filename, lastOpenedAt } = entry;
  return (
    <tr onClick={openedByRow(() => onOpenFile(entry))}>
      <th scope="row"><button type="button" onClick={() => onOpenFile(entry)}>{projectName}</button><small>File: {filename}</small></th>
      <td><NotKnown /></td>
      <td><NotKnown /></td>
      <td>Opened {DATE.format(lastOpenedAt)}</td>
      <td>
        <MenuButton className="icon-button" label={`More for ${projectName}`} items={() => [{ id: "remove", label: "Remove from this list", run: () => onForgetFile(id) }]}>
          <MoreHorizontal aria-hidden="true" />
        </MenuButton>
      </td>
    </tr>
  );
}

/** A click anywhere in the row opens it; its buttons do that, or their own thing, themselves. */
function openedByRow(open: () => void) {
  return ({ target }: MouseEvent) => {
    if (!(target as Element).closest("button")) open();
  };
}

function NotKnown() {
  return <><span aria-hidden="true">–</span><span className="visually-hidden">Not known</span></>;
}

function DeleteProject({ name, onDelete, onCancel }: { name: string; onDelete: () => void; onCancel: () => void }) {
  return (
    <div className="project-form" role="group" aria-label={`Delete ${name}`}>
      <p><strong>Delete {name}?</strong> Its setup and results are removed from this browser. This cannot be undone.</p>
      <button className="secondary" type="button" onClick={onDelete}>Delete</button>
      <button className="secondary" type="button" autoFocus onClick={onCancel}>Keep</button>
    </div>
  );
}

function RenameProject({ name, onRename, onCancel }: { name: string; onRename: (name: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(name);
  return (
    <form
      className="project-form"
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
      <button className="secondary" type="submit">Save name</button>
      <button className="secondary" type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}
