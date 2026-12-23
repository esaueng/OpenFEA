import { useRef, useState } from "react";
import { Pencil, X } from "lucide-react";
import type { Study } from "@openfea/schema";
import { COARSE_POINTER_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { managedNamedSelections, MAX_NAMED_SELECTION_NAME_LENGTH, namedSelectionNameError, namedSelectionUsage, selectionFaceIds } from "../../namedSelections";
import { SectionTitle } from "./PanelChrome";
import type { RightPanelProps } from "./RightPanelProps";
import { useStoredText } from "./StoredField";
import { useStoreAfterPress } from "./useStoreAfterPress";

/** The faces the user gave a name. Marked by it, they are what the next support or load acts on. */
export function NamedFaces({ study, pickedNameId, onPick, onRename, onDelete }: {
  study: Study;
  pickedNameId: string | null;
  onPick: RightPanelProps["onPickNamedSelection"];
  onRename: RightPanelProps["onRenameNamedSelection"];
  onDelete: RightPanelProps["onDeleteNamedSelection"];
}) {
  const coarsePointer = useMediaQuery(COARSE_POINTER_QUERY);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  /** A rename that ends with a key leaves the focus on the name. */
  const endRename = (id: string, byKey: boolean) => {
    setRenamingId(null);
    if (byKey) window.requestAnimationFrame(() => section.current?.querySelector<HTMLElement>(`[data-name="${CSS.escape(id)}"]`)?.focus());
  };
  const named = managedNamedSelections(study);
  return (
    <section ref={section} aria-label="Named faces">
      <SectionTitle>Named faces</SectionTitle>
      {named.length ? (
        <ul className="named-faces">
          {named.map(({ id, name }) => {
            const count = selectionFaceIds(study, id).length;
            const usage = namedSelectionUsage(study, id);
            const detail = `${count} ${count === 1 ? "face" : "faces"} · ${usage.length ? `used by ${usage.join(", ")}` : "not used"}`;
            return (
              <li key={id}>
                {id === renamingId ? <NameField id={id} name={name} study={study} onRename={onRename} onDone={(byKey) => endRename(id, byKey)} /> : (
                  <button className="named-faces-pick" type="button" data-name={id} aria-pressed={id === pickedNameId} title="Mark these faces on the part" onClick={() => onPick(id)}>
                    <strong>{name}</strong>
                    <small>{detail}</small>
                  </button>
                )}
                <button className="remove-glyph" type="button" title="Rename" aria-label={`Rename ${name}`} onClick={() => setRenamingId(id)}><Pencil size={14} aria-hidden="true" /></button>
                <button
                  className="remove-glyph"
                  type="button"
                  aria-label={`Delete the name ${name}`}
                  aria-disabled={usage.length > 0 || undefined}
                  title={usage.length ? `Used by ${usage.join(", ")}. Remove or move those first.` : "Delete the name. The faces stay."}
                  onClick={() => onDelete(id)}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : <p className="panel-copy">None yet. {coarsePointer ? "Tap a face. The menu of its card adds more faces and gives them a name." : "Click a face, or several with Ctrl or Cmd, and choose Name this face in the menu of its card."} Supports and loads can share a name.</p>}
    </section>
  );
}

/** The new name is stored when its field is left. */
function NameField({ id, name, study, onRename, onDone }: { id: string; name: string; study: Study; onRename: RightPanelProps["onRenameNamedSelection"]; onDone: (byKey: boolean) => void }) {
  const { texts: [text = ""], problem, setText, group } = useStoredText({
    name: "Name",
    stored: name,
    shown: [name],
    read([typed = ""]) {
      if (typed.trim() === name) return null;
      const why = namedSelectionNameError(study, typed, id);
      return why ? { problem: why } : { store: () => void onRename(id, typed) };
    }
  });
  const refused = namedSelectionNameError(study, text, id) !== null;
  const close = useStoreAfterPress(() => onDone(false));
  return (
    <div
      className="named-faces-rename"
      {...group}
      onBlur={(event) => {
        group.onBlur(event);
        if (!refused) close();
      }}
      onKeyDown={(event) => {
        group.onKeyDown(event);
        if (event.key === "Escape") event.stopPropagation();
        if (event.key === "Escape" || (event.key === "Enter" && !refused)) onDone(true);
      }}
    >
      <input
        autoFocus
        aria-label={`New name for ${name}`}
        value={text}
        maxLength={MAX_NAMED_SELECTION_NAME_LENGTH}
        aria-invalid={problem ? true : undefined}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setText(0, event.currentTarget.value)}
      />
      {problem ? <p className="field-error" role="alert">{problem}</p> : null}
    </div>
  );
}
