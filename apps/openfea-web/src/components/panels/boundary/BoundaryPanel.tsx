/* The Supports and the Loads section: the form of the open entry, or the list and what can be added. */
import { loadColumns, STUDY_TYPES } from "@openfea/study-core";
import { managedNamedSelections } from "../../../namedSelections";
import { entryOf } from "../../../state/entryCommands";
import { isOnePlainCase, loadTableRules } from "../../../state/loadTable";
import type { EntryKind } from "../../../state/outline";
import { Panel } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";
import { AddEntry } from "./AddEntry";
import { EntryForm } from "./EntryForm";
import { EntryList } from "./EntryList";
import "../../../styles/forms.css";

export function BoundaryPanel({ kind, project, study, displayModel, openEntry, entries, entryCursor, onEntryCursorTaken, pulled = null, holdsTo = null, nextType, pickedFaces, pickedNameId, onPickFace, onPickNamedSelection, onOpenEntry, onStepSelect, newLoadCase, onOpenSheet }: RightPanelProps & { kind: EntryKind }) {
  const context = { study, displayModel, unitSystem: project.unitSystem };
  const ref = openEntry?.kind === kind ? openEntry : null;
  const entry = ref && entryOf(study, ref);
  const openId = entry && entry.type !== "unsupported" ? entry.id : null;

  if (ref && entry && openId) {
    return (
      <EntryForm key={openId} entry={entry} entryRef={ref} project={project} context={context} entries={entries} takesCursor={entryCursor === "form"} onCursorTaken={onEntryCursorTaken} pulled={pulled} holdsTo={holdsTo} onOpenSheet={onOpenSheet} onBack={() => onStepSelect(kind === "support" ? "supports" : "loads")} />
    );
  }

  const { terms, physics, description, constraintTypes, loadTypes } = STUDY_TYPES[study.type];
  const offers = kind === "support" ? constraintTypes.length : loadTypes.length;
  const cases = loadColumns(study);
  return (
    <Panel step={kind === "support" ? "supports" : "loads"} title={kind === "support" ? terms.supportsTitle : terms.loadsTitle} helper={offers ? HELPERS[kind][physics === "thermal" ? "thermal" : "structural"] : description}>
      {kind === "load" && loadTableRules(study).hasColumns && (cases.length > 1 || study.loads.length > 1) ? (
        <p className="load-cases-line">
          <span>{isOnePlainCase(study) ? "All loads act together." : `${cases.length} load case${cases.length > 1 ? "s" : ""}. New loads go into ${newLoadCase}.`}</span>
          <button className="text-button" type="button" onClick={() => onOpenSheet?.("loads_and_cases")}>Open the table</button>
        </p>
      ) : null}
      <EntryList kind={kind} context={context} entries={entries} onOpen={onOpenEntry} />
      <AddEntry
        kind={kind}
        context={context}
        pickedFaces={pickedFaces}
        pickedName={managedNamedSelections(study).find(({ id }) => id === pickedNameId)?.name ?? null}
        nextType={nextType}
        entries={entries}
        onPickFace={onPickFace}
        onPickName={onPickNamedSelection}
      />
    </Panel>
  );
}

const HELPERS: Record<EntryKind, Record<"structural" | "thermal", string>> = {
  support: { structural: "Hold the part where it is fixed or guided.", thermal: "Keep a face at a set temperature, or let air or water cool it. The study needs at least one of the two." },
  load: { structural: "What pushes, pulls or weighs on the part.", thermal: "Heat going in or out of the part." }
};
