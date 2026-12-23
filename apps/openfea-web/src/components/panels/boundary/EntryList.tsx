import type { ReactNode } from "react";
import { Anchor, Gauge, ScanLine, Thermometer, Weight, X } from "lucide-react";
import type { Load } from "@openfea/schema";
import { boundaryDefinition, loadColumns, missingQuantity, STUDY_TYPES } from "@openfea/study-core";
import type { EntryActions } from "../../../state/entryActions";
import { entryName, type Entry } from "../../../state/entryCommands";
import { numberTask } from "../../../state/gaps";
import type { EntryKind } from "../../../state/outline";
import { displayFacesForEntry } from "../../../supportDescriptions";
import { entryEffect, entryLines, faceText, loadWarnings, restOfHole, type EntryContext } from "./entryText";

/** The supports or loads of the study. A click opens the form of one. */
export function EntryList({ kind, context, entries, onOpen }: { kind: EntryKind; context: EntryContext; entries: EntryActions; onOpen: (kind: EntryKind, id: string) => void }) {
  const { study } = context;
  const { terms } = STUDY_TYPES[study.type];
  const items: readonly Entry[] = kind === "support" ? study.constraints : study.loads;
  if (!items.length) return null;
  const [one, many] = kind === "support" ? [terms.support, terms.supports] : [terms.load, terms.loads];
  return (
    <div className="editable-list">
      <h3>{items.length} {items.length === 1 ? one : many}</h3>
      {items.map((entry) => <EntryRow key={entry.id} kind={kind} entry={entry} context={context} onOpen={() => onOpen(kind, entry.id)} onRemove={() => entries.remove({ kind, id: entry.id })} />)}
    </div>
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
  const columns = load ? loadColumns(study) : [];
  const caseNames = columns.length > 1 ? columns.filter(({ factors }) => factors.has(entry.id)).map(({ name: caseName }) => caseName) : [];
  const effect = supported ? entryEffect({ kind }, entry, context) : null;
  const rest = load ? restOfHole(load, context).length : 0;
  const text = (
    <>
      <span className={load ? "item-icon load-type-icon" : "item-icon"}><EntryIcon kind={kind} type={entry.type} /></span>
      <strong><span className={load ? "load-mark" : undefined}>{name}</span>{` · ${title}`}</strong>
      <small>{supported ? [detail, caseNames.join(", ")].filter(Boolean).join(" · ") : "Kept in the project file. Remove it to solve this study here."}</small>
    </>
  );
  return (
    <div className="editable-item load-item">
      <div className="editable-summary">
        {supported ? <button className="editable-summary-trigger" type="button" data-entry={entry.id} onClick={onOpen}>{text}</button> : text}
        <button className="remove-glyph" type="button" aria-label={`Remove ${name}`} onClick={onRemove}><X size={16} /></button>
      </div>
      {supported && missing ? <Note warns>{numberTask(missing)}.</Note> : null}
      {effect ? <Note>{effect}</Note> : null}
      {faces.length > 1 ? <Note>{faces.length} faces: {faces.map((face) => faceText(face, unitSystem)).join(", ")}{boundaryDefinition(entry.type).multiFaceNote ? ` (${boundaryDefinition(entry.type).multiFaceNote!.row})` : ""}</Note> : null}
      {load && supported ? loadWarnings(load, context).map((warning) => <Note key={warning} warns>{warning}</Note>) : null}
      {rest ? <Note>{rest === 1 ? "Another face belongs" : `${rest} other faces belong`} to the same hole or pin.</Note> : null}
    </div>
  );
}

function Note({ warns, children }: { warns?: boolean; children: ReactNode }) {
  return <p className={warns ? "entry-warning" : "entry-effect"}>{children}</p>;
}

function EntryIcon({ kind, type }: { kind: EntryKind; type: Entry["type"] }) {
  const quantity = boundaryDefinition(type).quantities[0]?.kind;
  if (kind === "support") return <Anchor size={18} strokeWidth={1.8} aria-hidden="true" />;
  if (quantity === "pressure") return <Gauge size={16} aria-hidden="true" />;
  if (quantity === "mass") return <Weight size={16} aria-hidden="true" />;
  if (quantity === "temperature") return <Thermometer size={16} aria-hidden="true" />;
  return <ScanLine size={16} aria-hidden="true" />;
}
