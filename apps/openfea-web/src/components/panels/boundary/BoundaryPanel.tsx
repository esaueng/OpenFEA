/* The Supports and the Loads section: the form of the open entry, or the list and what can be added. */
import { holdsOneLoad, STUDY_TYPES } from "@openfea/study-core";
import { managedNamedSelections } from "../../../namedSelections";
import { entryOf } from "../../../state/entryCommands";
import type { EntryKind } from "../../../state/outline";
import { Collapsible, Panel } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";
import { AddEntry } from "./AddEntry";
import { EntryForm } from "./EntryForm";
import { EntryList } from "./EntryList";
import { loadCasesOf } from "./entryText";
import { LoadCasesEditor } from "./LoadCasesEditor";
import "../../../styles/forms.css";

export function BoundaryPanel({ kind, project, study, displayModel, openEntry, entries, entryCursor, onEntryCursorTaken, nextType, pickedFaces, pickedNameId, onPickFace, onPickNamedSelection, onOpenEntry, onStepSelect, onLoadCasesChange }: RightPanelProps & { kind: EntryKind }) {
  const context = { study, displayModel, unitSystem: project.unitSystem };
  const ref = openEntry?.kind === kind ? openEntry : null;
  const entry = ref && entryOf(study, ref);
  const openId = entry && entry.type !== "unsupported" ? entry.id : null;

  if (ref && entry && openId) {
    return (
      <EntryForm key={openId} entry={entry} entryRef={ref} project={project} context={context} entries={entries} takesCursor={entryCursor === "form"} onCursorTaken={onEntryCursorTaken} onBack={() => onStepSelect(kind === "support" ? "supports" : "loads")} />
    );
  }

  const { terms, physics, description, constraintTypes, loadTypes } = STUDY_TYPES[study.type];
  const offers = kind === "support" ? constraintTypes.length : loadTypes.length;
  const cases = kind === "load" ? loadCasesOf(study) : [];
  const shownCases = cases.filter((loadCase) => !holdsOneLoad(loadCase));
  const combinations = study.type === "static_stress" ? study.loadCombinations ?? [] : [];
  return (
    <Panel title={kind === "support" ? terms.supportsTitle : terms.loadsTitle} helper={offers ? HELPERS[kind][physics === "thermal" ? "thermal" : "structural"] : description}>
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
      {cases.length && (study.type === "static_stress" || study.type === "dynamic_structural") ? (
        <Collapsible
          title="Load cases"
          subtitle={`${shownCases.length} case${shownCases.length === 1 ? "" : "s"}${combinations.length ? ` · ${combinations.length} combination${combinations.length === 1 ? "" : "s"}` : ""}`}
          helpId="loadCases"
          defaultOpen={shownCases.length > 1 || combinations.length > 0}
        >
          <LoadCasesEditor studyType={study.type} loadCases={cases} loadCombinations={combinations} onChange={(nextCases, nextCombinations) => onLoadCasesChange?.(nextCases, nextCombinations)} />
        </Collapsible>
      ) : null}
    </Panel>
  );
}

const HELPERS: Record<EntryKind, Record<"structural" | "thermal", string>> = {
  support: { structural: "Hold the part where it is fixed or guided.", thermal: "Keep faces at a set temperature. A steady study needs at least one." },
  load: { structural: "What pushes, pulls or weighs on the part.", thermal: "Heat going in or out of the part." }
};
