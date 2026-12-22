import { useState } from "react";
import { Check, ChevronDown, Copy, Pencil, Plus, Trash2, X } from "lucide-react";
import type { Study } from "@openfea/schema";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import type { WorkspaceState } from "../../state/workspaceState";
import { STUDY_ANALYSIS_TYPES } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";

/** The open study in the top bar, and the menu that switches, adds, duplicates, renames and deletes studies. */
export function StudySwitcher({ studies, study }: { studies: readonly Study[]; study: Study }) {
  const { openPopover, togglePopover } = useWorkspace();
  const open = useWorkspaceState((state) => state.popover === "studies");
  return (
    <div className="study-switcher">
      <button
        className="study-switcher-button"
        type="button"
        aria-expanded={open}
        aria-controls="workspace-study-menu"
        aria-label={`Study: ${study.name}`}
        title={`Study: ${study.name}`}
        onClick={() => togglePopover("studies")}
      >
        <span>{study.name}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? <StudyMenu studies={studies} study={study} onClose={() => openPopover(null)} /> : null}
    </div>
  );
}

function StudyMenu({ studies, study, onClose }: { studies: readonly Study[]; study: Study; onClose: () => void }) {
  const { documents } = useWorkspace();
  const [renaming, setRenaming] = useState(false);
  const statuses = useWorkspaceState(studyStatuses, shallowEqual);
  const menuRef = useFocusTrap<HTMLDivElement>(true, onClose);
  return (
    <>
      <div className="shortcut-popover-backdrop" aria-hidden="true" onMouseDown={onClose} />
      <div ref={menuRef} className="study-menu" id="workspace-study-menu" role="dialog" aria-modal="true" aria-label="Studies">
        <div className="project-menu-header">
          <strong>Studies</strong>
          <button className="shortcut-popover-close" type="button" aria-label="Close studies" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <ul className="study-menu-list">
          {studies.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={item.id === study.id ? "active" : ""}
                aria-current={item.id === study.id ? "true" : undefined}
                onClick={() => { documents.activateStudy(item.id); onClose(); }}
              >
                <span className="study-menu-mark" aria-hidden="true">{item.id === study.id ? <Check size={14} /> : null}</span>
                <span className="study-menu-name">
                  <strong>{item.name}</strong>
                  <small>{STUDY_TYPES[item.type].label} · {statuses[item.id] ?? "No results"}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {renaming
          ? <RenameStudy study={study} onDone={() => setRenaming(false)} />
          : (
            <div className="study-menu-actions" role="group" aria-label={`Actions for ${study.name}`}>
              <button className="secondary" type="button" onClick={() => setRenaming(true)}><Pencil size={14} aria-hidden="true" />Rename</button>
              <button className="secondary" type="button" onClick={() => documents.duplicateStudy(study.id)}><Copy size={14} aria-hidden="true" />Duplicate</button>
              <button className="secondary" type="button" onClick={() => { documents.deleteStudy(study.id); onClose(); }}><Trash2 size={14} aria-hidden="true" />Delete</button>
            </div>
          )}
        <div className="study-menu-add" role="group" aria-labelledby="study-menu-add-title">
          <span id="study-menu-add-title">Add an empty study</span>
          <div>
            {STUDY_ANALYSIS_TYPES.map((type) => (
              <button key={type} className="secondary" type="button" aria-label={`Add ${STUDY_TYPES[type].label} study`} onClick={() => { documents.createStudy(type); onClose(); }}>
                <Plus size={14} aria-hidden="true" />{STUDY_TYPES[type].label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

function RenameStudy({ study, onDone }: { study: Study; onDone: () => void }) {
  const { documents } = useWorkspace();
  const [name, setName] = useState(study.name);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="study-menu-rename"
      onSubmit={(event) => {
        event.preventDefault();
        const refused = documents.renameStudy(study.id, name);
        setError(refused);
        if (!refused) onDone();
      }}
    >
      <label>
        <span>Study name</span>
        <input value={name} autoFocus aria-invalid={error !== null} aria-describedby={error ? "study-name-error" : undefined} onChange={(event) => { setName(event.currentTarget.value); setError(null); }} />
      </label>
      {error ? <p className="field-error" id="study-name-error" role="alert">{error}</p> : null}
      <div className="study-menu-actions">
        <button className="primary" type="submit">Save name</button>
        <button className="secondary" type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

function studyStatuses(state: WorkspaceState): Record<string, string> {
  const statuses: Record<string, string> = {};
  for (const [studyId, session] of Object.entries(state.results)) statuses[studyId] = session.outdatedBy ? "Results outdated" : "Results ready";
  if (state.run.active) statuses[state.run.active.studyId] = "Running";
  if (state.mesh.active) statuses[state.mesh.active.studyId] = "Meshing";
  return statuses;
}
