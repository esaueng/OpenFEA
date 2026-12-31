import type { DisplayFace } from "@openfea/schema";
import { boundaryDefinition, STUDY_TYPES } from "@openfea/study-core";
import { inPointerWords } from "../../../hooks/useMediaQuery";
import type { EntryActions } from "../../../state/entryActions";
import { placeProblem, type EntryType } from "../../../state/entryCommands";
import type { EntryKind } from "../../../state/outline";
import { SectionTitle } from "../PanelChrome";
import { ENTRY_ICONS } from "./entryIcons";
import { entryTitle, faceText, type EntryContext } from "./entryText";
import { FaceMenu } from "./FaceMenu";

/** The types that can be added. With faces picked, choosing one makes it there; without, it waits for the next face. */
export function AddEntry({ kind, context, pickedFaces, pickedName, nextType, entries, onPickFace, onPickName }: {
  kind: EntryKind;
  context: EntryContext;
  pickedFaces: readonly DisplayFace[];
  /** The name the picked faces were marked by. */
  pickedName: string | null;
  /** The type that waits for a face. */
  nextType: EntryType | null;
  entries: EntryActions;
  onPickFace: (face: DisplayFace) => void;
  onPickName: (selectionId: string) => void;
}) {
  const { study, displayModel, unitSystem } = context;
  const { constraintTypes, loadTypes, physics, terms } = STUDY_TYPES[study.type];
  const types: readonly EntryType[] = kind === "support" ? constraintTypes : loadTypes;
  if (!types.length) return null;
  const title = `Add a ${kind === "load" ? terms.load : physics === "thermal" ? "temperature or convection" : terms.support}`;
  const waiting = nextType && types.includes(nextType) ? nextType : null;
  const asks = waiting && inPointerWords(waiting === "gravity" ? "Click the body the part carries." : `Click the face the ${boundaryDefinition(waiting).noun} acts on.`);
  const [first] = pickedFaces;
  const picked = pickedName ?? (pickedFaces.length > 1 ? `${pickedFaces.length} faces` : first && faceText(first, unitSystem));
  return (
    <section className="add-entry" aria-label={title}>
      <SectionTitle>{title}</SectionTitle>
      <p className={asks ? "add-entry-asks" : "field-note"} role="status">{asks ?? (picked ? `On ${picked}.` : inPointerWords("Click a face on the part, then choose what acts on it."))}</p>
      {waiting === "gravity" ? null : <FaceMenu label={picked ? "Choose another face" : "Choose a face"} context={context} onFace={onPickFace} onName={onPickName} />}
      <div className="add-entry-types">
        {types.map((type) => {
          const { help, selection } = boundaryDefinition(type);
          const Icon = ENTRY_ICONS[type];
          const problem = first && selection === "face" ? placeProblem(study, { type, parameters: {} }, pickedFaces, displayModel) : null;
          return (
            <button key={type} type="button" className="outline-action" title={problem ?? help} aria-disabled={problem ? true : undefined} aria-pressed={type === waiting || undefined} onClick={() => entries.add(type)}><Icon size={16} aria-hidden="true" />{entryTitle(type)}</button>
          );
        })}
      </div>
    </section>
  );
}
