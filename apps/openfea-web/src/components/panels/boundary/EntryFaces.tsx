import { Plus, X } from "lucide-react";
import type { DisplayFace } from "@openfea/schema";
import { boundaryDefinition } from "@openfea/study-core";
import { COARSE_POINTER_QUERY, inPointerWords, useMediaQuery } from "../../../hooks/useMediaQuery";
import { displayFacesForEntry } from "../../../supportDescriptions";
import { selectionFaceIds } from "../../../namedSelections";
import type { EntryActions } from "../../../state/entryActions";
import type { Entry, EntryRef } from "../../../state/entryCommands";
import { SectionTitle } from "../PanelChrome";
import { addFaceHint } from "../../viewer/viewerText";
import { faceText, usedNames, type EntryContext } from "./entryText";
import { FaceMenu } from "./FaceMenu";

/** The faces an entry acts on. They are changed here, or with a click on the part. */
export function EntryFaces({ entry, entryRef, name, context, rest, entries, onResult }: {
  entry: Entry;
  entryRef: EntryRef;
  name: string;
  context: EntryContext;
  /** Faces that belong to the same hole or pin. */
  rest: readonly DisplayFace[];
  entries: EntryActions;
  onResult: (refused: string | null) => void;
}) {
  const { study, displayModel, unitSystem } = context;
  const coarsePointer = useMediaQuery(COARSE_POINTER_QUERY);
  const { controls, multiFace, multiFaceNote } = boundaryDefinition(entry.type);
  const faces = displayFacesForEntry(study, displayModel, entry);
  const faceIds = faces.map(({ id }) => id);
  const names = usedNames(study, entry);
  const [opposingId] = typeof entry.parameters.secondarySelectionRef === "string" ? selectionFaceIds(study, entry.parameters.secondarySelectionRef) : [];
  const opposing = displayModel.faces.find(({ id }) => id === opposingId);
  const canTakeOff = multiFace && faces.length > 1;
  const it = rest.length === 1 ? "it" : "them";
  return (
    <section className="entry-faces" aria-label={`Faces of ${name}`}>
      <SectionTitle>{multiFace ? "Faces" : "Face"}</SectionTitle>
      {names.length ? <p className="field-note">Named {names.join(", ")}.</p> : null}
      <ul className="face-chips">
        {faces.map((face) => (
          <li key={face.id}>
            <span>{faceText(face, unitSystem)}</span>
            {canTakeOff ? <button type="button" aria-label={`Take ${face.label} off ${name}`} title="Take off" onClick={() => onResult(entries.toggleFace(entryRef, face))}><X size={14} aria-hidden="true" /></button> : null}
          </li>
        ))}
      </ul>
      <div className="entry-face-actions">
        {multiFace
          ? <FaceMenu label="Add a face" context={context} except={faceIds} onFace={(face) => onResult(entries.addFaces(entryRef, [face]))}><Plus size={14} aria-hidden="true" /></FaceMenu>
          : <FaceMenu label="Choose another face" context={context} except={faceIds} onFace={(face) => onResult(entries.move(entryRef, face))} />}
        <span className="field-note">{multiFace ? addFaceHint(name, coarsePointer) : inPointerWords("Or click a face on the part.")}</span>
      </div>
      {controls.includes("opposing_face") ? (
        <div className="opposing-face">
          <SectionTitle>Opposing face</SectionTitle>
          {opposing ? <ul className="face-chips"><li><span>{faceText(opposing, unitSystem)}</span></li></ul> : null}
          <div className="entry-face-actions">
            <FaceMenu label={opposing ? "Choose another opposing face" : "Choose the opposing face"} context={context} except={[...faceIds, ...(opposing ? [opposing.id] : [])]} onFace={(face) => onResult(entries.setOpposingFace(entryRef, face))} />
            {coarsePointer ? null : <span className="field-note">Or Ctrl/Cmd-click it on the part.</span>}
          </div>
        </div>
      ) : null}
      {multiFaceNote && faces.length > 1 ? <p className="field-note">{multiFaceNote.form(faces.length)}</p> : null}
      {rest.length ? (
        <p className="field-note">
          {rest.length === 1 ? "Another face belongs" : `${rest.length} other faces belong`} to the same hole or pin.{" "}
          <button className="text-button" type="button" onClick={() => onResult(entries.addFaces(entryRef, rest))}>Add {it}</button>
        </p>
      ) : null}
    </section>
  );
}
