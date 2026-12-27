import { X } from "lucide-react";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { GUIDE_URL } from "../links";
import { useWorkspace, useWorkspaceState } from "../state/workspace";
import "../styles/keys-dialog.css";

export const WORKSPACE_KEYS: ReadonlyArray<{ keys: string[]; label: string }> = [
  { keys: ["Ctrl/Cmd", "K"], label: "Search commands" },
  { keys: ["Ctrl/Cmd", "Enter"], label: "Run simulation" },
  { keys: ["H"], label: "Fit view / home view" },
  { keys: ["S"], label: "Picked face: hold it, or set its temperature" },
  { keys: ["F"], label: "Picked face: add a force or a heat flux" },
  { keys: ["P"], label: "Picked face: add a pressure" },
  { keys: ["Arrows"], label: "In the view: go through the faces" },
  { keys: ["Enter"], label: "In the view: pick the face, then do the filled action of its card" },
  { keys: ["Up", "Down"], label: "In the size of a load: larger or smaller, with Shift in fine steps, with Page Up and Page Down in large ones" },
  { keys: ["1"], label: "On a result: show stress" },
  { keys: ["2"], label: "On a result: show movement" },
  { keys: [","], label: "On a result: load case before" },
  { keys: ["."], label: "On a result: load case after" },
  { keys: ["B"], label: "On a result: bent shape" },
  { keys: ["E"], label: "On a result: mesh" },
  { keys: ["R"], label: "On a result: end the color scale at the limit or at this result" },
  { keys: ["C"], label: "On a result: compare two runs or load cases, and back" },
  { keys: ["X"], label: "While comparing: one at a time, at the same place" },
  { keys: ["Esc"], label: "Close the comparison, else take back what is typed or picked, else close the open form, else the table under the part" },
  { keys: ["Ctrl/Cmd", "S"], label: "Save project" },
  { keys: ["Ctrl/Cmd", "Z"], label: "Undo" },
  { keys: ["Shift", "Ctrl/Cmd", "Z"], label: "Redo" }
];

/** Every key of the workspace, and the way to the guide. */
export function KeysDialog({ onClose }: { onClose: () => void }) {
  const { toggleSingleKeyShortcuts } = useWorkspace();
  const singleKeyShortcuts = useWorkspaceState((state) => state.preferences.singleKeyShortcuts);
  const dialogRef = useFocusTrap<HTMLElement>(true, onClose);
  return (
    <div className="workflow-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialogRef} className="workflow-modal keys-dialog" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <header className="workflow-modal-header">
          <h2>Keyboard shortcuts</h2>
          <button className="icon-button" type="button" aria-label="Close keyboard shortcuts" onClick={onClose}><X size={18} aria-hidden="true" /></button>
        </header>
        {/* The list can be longer than the window, so it can be scrolled from the keyboard. */}
        <dl tabIndex={0} aria-label="Keys">
          {WORKSPACE_KEYS.map(({ keys, label }) => (
            <div key={label}>
              <dt>{keys.map((key) => <kbd key={key}>{key}</kbd>)}</dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
        <footer className="workflow-modal-footer">
          <label className="keys-toggle">
            <input type="checkbox" aria-label="Single-key shortcuts" checked={singleKeyShortcuts} onChange={toggleSingleKeyShortcuts} />
            <span>
              <strong>Single-key shortcuts</strong>
              <small>Enable the keys without Ctrl or Cmd, such as F and H, when you are not typing in a field.</small>
            </span>
          </label>
          <a href={GUIDE_URL} target="_blank" rel="noreferrer">Read the user guide</a>
        </footer>
      </section>
    </div>
  );
}
