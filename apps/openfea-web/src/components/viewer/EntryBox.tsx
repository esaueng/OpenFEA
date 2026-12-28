import { invalidate } from "@react-three/fiber";
import { Ellipsis } from "lucide-react";
import { type RefObject, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Load } from "@openfea/schema";
import { LOAD_DEFINITIONS, missingQuantity } from "@openfea/study-core";
import { ONE_COLUMN_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { isInEmptyNumber } from "../../state/entryActions";
import { entryName, entryOf, pullableQuantity, quantityAtArrow, quantityProblem, storedQuantity, type EntryRef } from "../../state/entryCommands";
import { numberTask } from "../../state/gaps";
import { isOnePlainCase } from "../../state/loadTable";
import { type Store, useStore } from "../../state/store";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { formatDisplayNumber } from "../../unitDisplay";
import { DirectionSelect } from "../panels/boundary/DirectionSelect";
import { sizeMeaning, withTyped } from "../panels/boundary/entryText";
import { StoredQuantityField } from "../panels/StoredField";
import { OpenEditsContext } from "../panels/useOpenEdit";
import type { LabelView } from "./annotations/ViewLabels";
import "../../styles/entry-box.css";

/** The number of the open entry, where its label would stand. Its form has the same field, with all the rest. That form is under the part in one column, where the box also has the direction and what the size means. */
export function EntryBox({ entryRef, element, labels }: { entryRef: EntryRef; element: RefObject<HTMLDivElement | null>; labels: Store<LabelView> }) {
  const { entries, edits, select, viewer, showForm } = useWorkspace();
  const study = useWorkspaceState(select.study);
  const inOneColumn = useMediaQuery(ONE_COLUMN_QUERY);
  const displayModel = useWorkspaceState(select.displayModelForUi);
  const holdsTo = useWorkspaceState((state) => select.holdsToText(state));
  const isPassed = useWorkspaceState((state) => select.liveAnswer(state)?.holdsTo?.isPassed === true);
  const unitSystem = useWorkspaceState(select.unitSystem);
  const shownCase = useWorkspaceState(select.shownCase);
  const wantsCursor = useWorkspaceState((state) => state.drafts.cursor === "box");
  const pulled = useWorkspaceState((state) => (state.viewer.pulled?.ref.id === entryRef.id ? state.viewer.pulled : null));
  const place = useStore(labels, ({ box }) => box);
  const notice = useWorkspaceState(select.notice);
  const [typed, setTyped] = useState<number | undefined | null>(null);
  const ownEdits = useMemo((): typeof edits => ({ ...edits, register: (edit) => edits.register({ ...edit, atArrow: true }) }), [edits]);
  useLayoutEffect(() => {
    const resized = new ResizeObserver(() => invalidate());
    resized.observe(element.current!);
    return () => {
      resized.disconnect();
      // Its label comes back.
      invalidate();
    };
  }, [element]);
  // It makes way for a notice, and takes its place again.
  useEffect(() => invalidate(), [notice]);

  const entry = study && entryOf(study, entryRef);
  const quantity = entry && quantityAtArrow(entry);
  if (!study || !entry || !quantity) return null;
  const isLoad = entryRef.kind === "load";
  const load = isLoad ? entry as Load : null;
  const name = entryName(study, entryRef);
  const value = pulled?.stored ?? storedQuantity(entry, quantity.key);
  const shown = typed === null && !pulled ? entry : withTyped(entry, quantity.key, typed ?? pulled?.stored);
  const missing = missingQuantity(shown);
  const meaning = inOneColumn && load && displayModel ? sizeMeaning(shown as Load, { study, displayModel, unitSystem }) : null;
  const factor = shownCase?.factors.get(entryRef.id) ?? 0;
  const inCase = isLoad && shownCase && factor !== 1 && !isOnePlainCase(study) ? `${factor ? `× ${formatDisplayNumber(factor)}` : "not"} in ${shownCase.name}` : null;
  return (
    <OpenEditsContext value={ownEdits}>
      <div
        ref={element}
        className={place ? "entry-box placed" : "entry-box"}
        style={place && { transform: `translate(${Math.round(place.x)}px, ${Math.round(place.y)}px)` }}
        role="group"
        aria-label={`${name} on the part`}
        data-label={`${entryRef.kind}:${entryRef.id}`}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          entries.escape(entryRef, isInEmptyNumber(event));
        }}
      >
        <strong className={isLoad ? "load-mark" : undefined}>{name}</strong>
        <StoredQuantityField
          key={`${entry.type}:${quantity.key}`}
          name={quantity.label}
          label={null}
          aria-label={`${name} ${quantity.label.toLowerCase()}`}
          kind={quantity.kind}
          value={value}
          unitSystem={unitSystem}
          example={quantity.example[unitSystem]}
          check={(next) => quantityProblem(entry, name, quantity.key, next)}
          steps={pullableQuantity(entry) ? { onStep: (count, fine) => entries.step(entryRef, count, fine), onEnd: entries.endSteps } : undefined}
          onStore={(next) => {
            if (next !== undefined) entries.setQuantity(entryRef, quantity.key, next);
            // After Enter the cursor goes on to the next number, if one is missing.
            if (element.current?.contains(document.activeElement)) viewer.setDraft({ cursor: "box" });
          }}
          onTyped={setTyped}
          takesCursor={wantsCursor}
          onCursorTaken={() => viewer.setDraft({ cursor: null })}
        />
        {inOneColumn ? load && displayModel && LOAD_DEFINITIONS[load.type].controls.includes("direction") ? <DirectionSelect load={load} study={study} displayModel={displayModel} typed={false} onChange={(direction) => entries.setDirection(entryRef, direction)} /> : null : <button className="icon-button entry-box-more" type="button" aria-label={`More of ${name}`} title={isLoad ? "Direction, faces and more" : "Faces and more"} onClick={() => {
          showForm();
          requestAnimationFrame(() => document.querySelector<HTMLElement>(".side-panel h2")?.focus());
        }}><Ellipsis size={16} aria-hidden="true" /></button>}
        {inCase ? <span className="entry-box-meaning">{inCase}</span> : null}
        {meaning || missing ? <span className="entry-box-meaning">{meaning ?? numberTask(missing!)}</span> : null}
        {inOneColumn && holdsTo ? <span className="entry-box-limit" data-passed={isPassed || undefined}>{holdsTo}</span> : null}
      </div>
    </OpenEditsContext>
  );
}
