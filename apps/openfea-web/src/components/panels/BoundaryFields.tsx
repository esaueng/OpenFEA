/* Fields shared by the add and edit forms of supports and loads. */
import { useContext, useEffect, useRef, useState } from "react";
import type { DisplayFace, NamedSelection } from "@openfea/schema";
import { stepFaceLabelForUnits } from "../../stepFaceLabels";
import type { UnitSystem } from "../../unitDisplay";
import { HelpLabel, PlacementReadout } from "./PanelChrome";
import { OpenEditsContext } from "./useOpenEdit";
import "../../styles/forms.css";

/** What the solver does with the entry. The line keeps its height, so picking a face does not move the form. */
export function EffectLine({ text }: { text: string | null }) {
  return text ? <p className="boundary-effect">{text}</p> : null;
}

export interface EntryMove {
  /** The face that is selected in the viewer, when the entry is not on it. */
  picked: DisplayFace | null;
  /** The picked face, once saving moves the entry to it. */
  target: DisplayFace | undefined;
  choose: (move: boolean) => void;
}

/** A face picked while an editor is open becomes the entry's new place. One that was selected before is only offered. */
export function useEntryMove(selectedFace: DisplayFace | null | undefined, ownFaceIds: readonly (string | undefined)[]): EntryMove {
  const picked = selectedFace && !ownFaceIds.includes(selectedFace.id) ? selectedFace : null;
  const [declinedId, setDeclinedId] = useState(selectedFace?.id ?? null);
  if (declinedId !== null && declinedId !== (selectedFace?.id ?? null)) setDeclinedId(null);
  return {
    picked,
    target: picked && picked.id !== declinedId ? picked : undefined,
    choose: (move) => setDeclinedId(move ? null : selectedFace?.id ?? null)
  };
}

/** The entry's place, and the face picked in the viewer that it moves to. The line below is there before a pick, so the form does not move. */
export function EntryPlacement({ selection, label, otherPlaces = 0, move, unitSystem }: { selection: NamedSelection | undefined; label: string | undefined; /** Places the entry acts on beside `selection`, which a move leaves alone. */ otherPlaces?: number; move: EntryMove | null; unitSystem: UnitSystem }) {
  // The stored face label carries the importer's mm² suffix; show it in the project's units.
  const pickedLabel = move?.picked ? stepFaceLabelForUnits(move.picked.label, move.picked.area, unitSystem) : null;
  const moving = Boolean(move?.target);
  const effect = otherPlaces ? `takes the place of ${label ?? "its first face"} when saved; the other ${otherPlaces === 1 ? "face stays" : `${otherPlaces} faces stay`}` : "moves here when saved";
  return (
    <>
      <div role="status"><PlacementReadout selectedRef={selection} label={moving ? `${pickedLabel} (${effect})` : label} /></div>
      {move && (
        <p className="field-note move-to-picked">
          {pickedLabel
            ? <button className="text-button" type="button" onClick={() => move.choose(!moving)}>{moving ? `Keep it on ${label ?? "its face"}` : `Move it to ${pickedLabel}`}</button>
            : "To move it, pick another face in the viewer."}
        </p>
      )}
    </>
  );
}

/**
 * Which entry's editor is open. The study outline opens one by setting
 * `openEntryId`; `onEntryClosed` reports every close that did not come from
 * there: Save, Cancel, removal, or another entry opened in the panel. The
 * editor that is open is stored before another one takes its place.
 */
export function useOpenEntry(entries: ReadonlyArray<{ id: string }>, openEntryId: string | null | undefined, onEntryClosed: (() => void) | undefined): [string | null, (entryId: string | null) => void] {
  const edits = useContext(OpenEditsContext);
  const requestedId = openEntryId ?? null;
  const [editingId, setEditingId] = useState(requestedId);
  const [lastRequestedId, setLastRequestedId] = useState(requestedId);
  if (lastRequestedId !== requestedId) {
    setLastRequestedId(requestedId);
    // Withdrawing a request closes only the editor it opened.
    if (requestedId !== null || editingId === lastRequestedId) setEditingId(requestedId);
  }
  const openId = entries.some((entry) => entry.id === editingId) ? editingId : null;
  // The workspace knows only of an editor it opened itself, not of one opened from its row.
  useEffect(() => (openId === null ? undefined : edits?.registerEditor(() => setEditingId(null))), [edits, openId]);
  const previous = useRef({ openId, requestedId });
  useEffect(() => {
    const before = previous.current;
    previous.current = { openId, requestedId };
    if (before.openId !== null && before.openId !== openId && before.requestedId === requestedId) onEntryClosed?.();
  }, [onEntryClosed, openId, requestedId]);
  return [openId, (entryId) => {
    if (entryId === null || openId === null || entryId === openId || edits?.commit() !== false) setEditingId(entryId);
  }];
}
