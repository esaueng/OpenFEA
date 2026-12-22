import { AlertTriangle, X } from "lucide-react";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { formatGeometryReplacementLosses } from "../geometryReplacement";
import type { PendingReplacement } from "../state/workspaceState";

interface GeometryReplaceDialogProps {
  pending: PendingReplacement;
  onConfirm: () => void;
  onSaveFirst: () => void;
  onCancel: () => void;
}

/**
 * Asks before work is lost. Another model clears the study setup (2026-09
 * review D5); another project takes the place of one that this browser could
 * not store in full. The dialog names what goes and gives the user a way out.
 */
export function GeometryReplaceDialog({ pending: { actionLabel, losses, unsavedProject, unsaved, problem, incompleteFile, changedSinceFile = false }, onConfirm, onSaveFirst, onCancel }: GeometryReplaceDialogProps) {
  const dialogRef = useFocusTrap<HTMLElement>(true, onCancel);
  const leaving = unsavedProject !== undefined;
  // Unless the project has changed since, the file has all it can take, and writing it again would not help.
  const [question, canSave, closeAnyway] = !leaving
    ? ["Replace the model?", false, "Replace and clear setup"]
    : incompleteFile ? ["Close this project?", changedSinceFile, "Close anyway"] : ["Save this project first?", true, "Close without saving"];
  const keep = leaving ? "Keep this project" : "Keep current model";
  return (
    <div className="workflow-modal-backdrop" role="presentation">
      <section ref={dialogRef} className="workflow-modal geometry-replace-dialog" role="dialog" aria-modal="true" aria-labelledby="geometry-replace-title" aria-describedby="geometry-replace-copy">
        <header className="workflow-modal-header">
          <h2 id="geometry-replace-title">{question}</h2>
          <button className="icon-button" type="button" onClick={onCancel} aria-label={keep}>
            <X size={18} />
          </button>
        </header>
        <div className="geometry-replace-body">
          <p className="panel-warning" id="geometry-replace-copy">
            <AlertTriangle size={16} aria-hidden="true" />
            {leaving
              ? `${actionLabel} closes “${unsavedProject}”. ${incompleteFile
                ? `${incompleteFile} What neither the file nor this browser holds is lost when the project closes.`
                : `This browser could not store ${unsaved}, so they are lost unless you save the project to a file.`}`
              : `${actionLabel} clears ${formatGeometryReplacementLosses(losses)}. Supports and loads are tied to the current faces and cannot be carried over.`}
          </p>
          {leaving ? null : <p className="muted">Save the project first if you want to come back to this setup.</p>}
          {problem ? <p className="field-error" role="alert">The file was not saved: {problem}</p> : null}
        </div>
        <footer className="workflow-modal-footer">
          <button className="secondary" type="button" onClick={onCancel}>{keep}</button>
          {canSave ? <button className="secondary" type="button" onClick={onSaveFirst}>Save to file</button> : null}
          <button className="primary danger" type="button" onClick={onConfirm}>{closeAnyway}</button>
        </footer>
      </section>
    </div>
  );
}
