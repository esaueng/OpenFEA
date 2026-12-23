/* Fields shared by the add and edit forms of supports and loads. */
import { useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { DisplayFace, NamedSelection } from "@openfea/schema";
import { stepFaceLabelForUnits } from "../../stepFaceLabels";
import type { UnitSystem } from "../../unitDisplay";
import { PlacementReadout } from "./PanelChrome";
import { useIsomorphicLayoutEffect } from "./RightPanelProps";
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

/** A face picked while an editor is open is offered as the entry's new place, here and in the card of the face. */
export function useEntryMove(selectedFace: DisplayFace | null | undefined, ownFaceIds: readonly (string | undefined)[]): EntryMove {
  const edits = useContext(OpenEditsContext);
  const picked = selectedFace && !ownFaceIds.includes(selectedFace.id) ? selectedFace : null;
  const [targetId, setTargetId] = useState<string | null>(null);
  const choose = (move: boolean) => setTargetId(move && picked ? picked.id : null);
  useIsomorphicLayoutEffect(() => edits?.registerMove(() => flushSync(() => choose(true))));
  return { picked, target: picked && picked.id === targetId ? picked : undefined, choose };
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
            : "To move it, click another face."}
        </p>
      )}
    </>
  );
}

/**
 * Which entry's editor is open. The workspace opens one by setting `openEntryId`,
 * also for a row of the panel, which asks for it with `onOpen`; `onEntryClosed` reports
 * every close that did not come from there: Save, Cancel or removal.
 */
export function useOpenEntry(entries: ReadonlyArray<{ id: string }>, openEntryId: string | null | undefined, onOpen: ((entryId: string) => void) | undefined, onEntryClosed: (() => void) | undefined): [string | null, (entryId: string | null) => void] {
  const requestedId = openEntryId ?? null;
  const [editingId, setEditingId] = useState(requestedId);
  const [lastRequestedId, setLastRequestedId] = useState(requestedId);
  if (lastRequestedId !== requestedId) {
    setLastRequestedId(requestedId);
    // Withdrawing a request closes only the editor it opened.
    if (requestedId !== null || editingId === lastRequestedId) setEditingId(requestedId);
  }
  const openId = entries.some((entry) => entry.id === editingId) ? editingId : null;
  const previous = useRef({ openId, requestedId });
  useEffect(() => {
    const before = previous.current;
    previous.current = { openId, requestedId };
    if (before.openId !== null && before.openId !== openId && before.requestedId === requestedId) onEntryClosed?.();
  }, [onEntryClosed, openId, requestedId]);
  return [openId, (entryId) => (entryId !== null && onOpen ? onOpen(entryId) : setEditingId(entryId))];
}
