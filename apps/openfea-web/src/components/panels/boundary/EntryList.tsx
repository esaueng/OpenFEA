import type { ReactNode } from "react";
import { X } from "lucide-react";
import type { Load } from "@openfea/schema";
import { boundaryDefinition, missingQuantity, STUDY_TYPES } from "@openfea/study-core";
import type { EntryActions } from "../../../state/entryActions";
import { entryName, type Entry } from "../../../state/entryCommands";
import { numberTask } from "../../../state/gaps";
import type { EntryKind } from "../../../state/outline";
import { displayFacesForEntry } from "../../../supportDescriptions";
import { PanelWarning, SectionTitle } from "../PanelChrome";
import { casesText, entryEffect, entryLines, faceText, loadWarnings, restOfHole, type EntryContext } from "./entryText";

/** The supports or loads of the study. A click opens the form of one. */
export function EntryList({ kind, context, entries, onOpen }: { kind: EntryKind; context: EntryContext; entries: EntryActions; onOpen: (kind: EntryKind, id: string) => void }) {
  const { study } = context;
  const { terms, physics } = STUDY_TYPES[study.type];
  const items: readonly Entry[] = kind === "support" ? study.constraints : study.loads;
  if (!items.length) return null;
  // Of a heat study they are temperatures and convections.
  const [one, many] = kind === "load" ? [terms.load, terms.loads] : physics === "thermal" ? ["entry", "entries"] : [terms.support, terms.supports];
  return (
    <section>
      <SectionTitle>{items.length} {items.length === 1 ? one : many}</SectionTitle>
      <ul className="panel-rows entry-rows">
        {items.map((entry) => <EntryRow key={entry.id} kind={kind} entry={entry} context={context} onOpen={() => onOpen(kind, entry.id)} onRemove={() => entries.remove({ kind, id: entry.id })} />)}
      </ul>
    </section>
  );
}

function EntryRow({ kind, entry, context, onOpen, onRemove }: { kind: EntryKind; entry: Entry; context: EntryContext; onOpen: () => void; onRemove: () => void }) {
  const { study, displayModel, unitSystem } = context;
  const name = entryName(study, { kind, id: entry.id });
  const load = kind === "load" ? entry as Load : null;
  const supported = entry.type !== "unsupported";
  const { title, detail } = entryLines({ kind }, entry, context);
  const missing = missingQuantity(entry);
  const faces = displayFacesForEntry(study, displayModel, entry);
  const effect = supported ? entryEffect({ kind }, entry, context) : null;
  const rest = load ? restOfHole(load, context).length : 0;
  const text = (
    <>
      <strong><span className={load ? "load-mark" : undefined}>{name}</span>{` · ${title}`}</strong>
      <small>{supported ? [detail, load && casesText(study, load, context.unitSystem)].filter(Boolean).join(" · ") : "Kept in the project file. Remove it to solve this study here."}</small>
    </>
  );
  return (
    <li>
      {supported ? <button className="row-main" type="button" data-entry={entry.id} onClick={onOpen}>{text}</button> : <div className="row-main">{text}</div>}
      <button className="remove-glyph" type="button" aria-label={`Remove ${name}`} onClick={onRemove}><X size={16} aria-hidden="true" /></button>
      {supported && missing ? <PanelWarning>{numberTask(missing)}.</PanelWarning> : null}
      {effect ? <Note>{effect}</Note> : null}
      {faces.length > 1 ? <Note>{faces.length} faces: {faces.map((face) => faceText(face, unitSystem)).join(", ")}{boundaryDefinition(entry.type).multiFaceNote ? ` (${boundaryDefinition(entry.type).multiFaceNote!.row})` : ""}</Note> : null}
      {load && supported ? loadWarnings(load, context).map((warning) => <PanelWarning key={warning}>{warning}</PanelWarning>) : null}
      {rest ? <Note>{rest === 1 ? "Another face belongs" : `${rest} other faces belong`} to the same hole or pin.</Note> : null}
    </li>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="muted">{children}</p>;
}
