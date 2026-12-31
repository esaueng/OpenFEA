import { useRef, useState } from "react";
import { ArrowLeft, MoreHorizontal } from "lucide-react";
import type { Constraint, Load, Project, SupportComponent } from "@openfea/schema";
import { SUPPORT_COMPONENTS } from "@openfea/schema";
import { boundaryDefinition, LOAD_DEFINITIONS, missingQuantity, STUDY_TYPES, type BoundaryControl } from "@openfea/study-core";
import { bearingAxis, nearestDirectionAcross, runsAlongAxis } from "../../../bearingFaces";
import { ONE_COLUMN_QUERY, useMediaQuery } from "../../../hooks/useMediaQuery";
import { directionChoiceForVector, storedLoadDirectionVector, type LoadApplicationPoint } from "../../../loadPreview";
import { isInEmptyNumber, type EntryActions } from "../../../state/entryActions";
import { entryName, entryTypeOptions, pullableQuantity, quantityProblem, storedQuantity, type Entry, type EntryRef, type EntryType } from "../../../state/entryCommands";
import type { ViewerState } from "../../../state/workspaceState";
import { displayFacesForEntry, SYMMETRY_MODAL_NOTE, SYMMETRY_SUPPORT_TOLERANCE_NOTE } from "../../../supportDescriptions";
import { capitalize } from "../../../textCase";
import { MenuButton } from "../../ui/PopupMenu";
import { Panel, PanelWarning } from "../PanelChrome";
import { RemotePointField } from "../RemotePointField";
import type { RightPanelProps } from "../RightPanelProps";
import { StoredQuantityField } from "../StoredField";
import { DirectionField } from "./DirectionSelect";
import { EntryFaces } from "./EntryFaces";
import { casesText, entryEffect, entryTitle, forceAsWeight, loadWarnings, restOfHole, unknownEffect, withTyped, type EntryContext } from "./entryText";
import { HeldDirections } from "./HeldDirections";
import { PayloadFields } from "./PayloadFields";

interface EntryFormProps {
  entry: Entry;
  entryRef: EntryRef;
  project: Project;
  context: EntryContext;
  entries: EntryActions;
  /** Puts the cursor in the first number, once. */
  takesCursor: boolean;
  onCursorTaken: () => void;
  /** Up to which size of the load the goal is met, where that is known. */
  holdsTo?: string | null;
  /** The size of the load while its arrow is pulled. */
  pulled: ViewerState["pulled"];
  onOpenSheet: RightPanelProps["onOpenSheet"];
  onBack: () => void;
}

/** The one form of a support or load. What is chosen in it is stored at once, and what is typed when its field is left. */
export function EntryForm({ entry, entryRef, project, context, entries, takesCursor, onCursorTaken, holdsTo, pulled, onOpenSheet, onBack }: EntryFormProps) {
  const { study, displayModel, unitSystem } = context;
  const { terms } = STUDY_TYPES[study.type];
  const inPhoneFrame = useMediaQuery(ONE_COLUMN_QUERY);
  const [typed, setTyped] = useState<{ key: string; value: number | undefined } | null>(null);
  const [refused, setRefused] = useState<{ reason: string; entry: Entry } | null>(null);
  const onResult = (reason: string | null) => setRefused(reason === null ? null : { reason, entry });
  const form = useRef<HTMLDivElement>(null);
  const definition = boundaryDefinition(entry.type);
  const name = entryName(study, entryRef);
  const load = entryRef.kind === "load" ? entry as Load : null;
  const types = entryTypeOptions(study, entryRef, displayModel);
  const inCases = load && casesText(study, load, unitSystem);
  const changing = typed ?? (pulled?.ref.id === entry.id ? { key: pulled.key, value: pulled.stored } : null);
  const shown = changing ? withTyped(entry, changing.key, changing.value) : entry;
  const weight = load && forceAsWeight(shown as Load, unitSystem);
  const effect = [weight && capitalize(weight), entryEffect(entryRef, shown, context) ?? unknownEffect(shown, context)].filter(Boolean).join(". ");
  const fromStudy = typeof entry.parameters.sourceStudyId === "string";
  const [firstQuantity] = definition.quantities;
  const asked = missingQuantity(entry) ?? firstQuantity;
  const pullable = pullableQuantity(entry);

  const quantityField = (quantity: (typeof definition.quantities)[number]) => (
    <StoredQuantityField
      key={`${entry.type}:${quantity.key}`}
      name={quantity.label}
      kind={quantity.kind}
      value={pulled?.ref.id === entry.id && pulled.key === quantity.key ? pulled.stored : storedQuantity(entry, quantity.key)}
      unitSystem={unitSystem}
      example={quantity.example[unitSystem]}
      check={(value) => quantityProblem(entry, name, quantity.key, value)}
      steps={quantity.key === pullable?.key ? { onStep: (count, fine) => entries.step(entryRef, count, fine), onEnd: entries.endSteps } : undefined}
      onStore={(value) => {
        if (value === undefined) return;
        onResult(entries.setQuantity(entryRef, quantity.key, value));
        // After Enter the cursor goes on to the next number, if one is missing.
        if (form.current?.contains(document.activeElement) && missingQuantity(withTyped(entry, quantity.key, value))) entries.open(entryRef, "form");
      }}
      onTyped={(value) => setTyped(value === null ? null : { key: quantity.key, value })}
      takesCursor={takesCursor && quantity === asked}
      onCursorTaken={onCursorTaken}
    />
  );

  function control(kind: BoundaryControl) {
    switch (kind) {
      case "held_components":
        return <HeldDirections key={kind} support={entry as Constraint} displayModel={displayModel} onChange={(components, words) => onResult(entries.setHeld(entryRef, components, words))} />;
      case "displacement_component":
        return (
          <label className="field" key={kind}>
            <span>Along</span>
            <select value={String(entry.parameters.component)} onChange={(event) => onResult(entries.setComponent(entryRef, event.currentTarget.value as SupportComponent))}>
              {SUPPORT_COMPONENTS.map((component) => <option key={component} value={component}>{component.toUpperCase()}</option>)}
            </select>
          </label>
        );
      case "direction":
        return <DirectionField key={kind} load={load!} study={study} displayModel={displayModel} onChange={(direction) => onResult(entries.setDirection(entryRef, direction))} />;
      case "remote_point":
        return <RemotePointField key={kind} point={(entry.parameters.remotePoint ?? [0, 0, 0]) as LoadApplicationPoint} displayModel={displayModel} unitSystem={unitSystem} onChange={(point) => onResult(entries.setRemotePoint(entryRef, point))} />;
      case "payload_object":
        return <PayloadFields key={kind} load={load!} unitSystem={unitSystem} massField={firstQuantity && quantityField(firstQuantity)} onChange={(material, mode) => onResult(entries.setPayloadMass(entryRef, material, mode))} />;
      case "temperature_source":
      case "opposing_face":
        return null;
    }
  }

  return (
    <div
      ref={form}
      className="entry-form"
      role="group"
      aria-label={`${name} ${entryTitle(entry.type)}`}
      onKeyDown={(event) => {
        // An open help text closes first.
        if (event.key !== "Escape" || (event.target as Element).matches(".tooltip-trigger[aria-describedby]")) return;
        event.stopPropagation();
        entries.escape(entryRef, isInEmptyNumber(event));
      }}
    >
      <Panel
        step={load ? "loads" : "supports"}
        title={<><span className={load ? "load-mark" : undefined}>{name}</span> {entryTitle(entry.type)}</>}
        aside={(
          <div className="entry-form-actions">
            {/* In a wide window the card around the form leads back. */}
            {inPhoneFrame ? <button className="icon-button" type="button" aria-label={`Back to all ${load ? terms.loads : terms.supports}`} title={`All ${load ? terms.loads : terms.supports}`} onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /></button> : null}
            <MenuButton className="icon-button" label={`More for ${name}`} title="More" items={() => [{ id: "remove", label: `Remove ${name}`, destructive: true, run: () => void entries.remove(entryRef) }]}><MoreHorizontal size={16} aria-hidden="true" /></MenuButton>
          </div>
        )}
        helper={definition.help}
      >
        {definition.controls.includes("payload_object") ? null : (
          <>
            {definition.controls.includes("temperature_source") ? <TemperatureSource project={project} sourceStudyId={fromStudy ? String(entry.parameters.sourceStudyId) : undefined} onChange={(id, words) => onResult(entries.setTemperatureSource(entryRef, id, words))} /> : null}
            {definition.quantities.filter((quantity) => !fromStudy || quantity !== firstQuantity).map(quantityField)}
          </>
        )}
        {definition.controls.map(control)}
        {load && <NearestDirection load={load} context={context} onChange={(direction) => onResult(entries.setDirection(entryRef, direction))} />}
        {definition.quantities.length || effect ? <p className="boundary-effect" aria-live="polite">{effect}</p> : null}
        {holdsTo ? <p className="field-note">{holdsTo}</p> : null}
        {refused?.entry === entry ? <p className="field-error" role="alert">{refused.reason}</p> : null}
        {load ? loadWarnings(load, context).map((warning) => <PanelWarning key={warning}>{warning}</PanelWarning>) : null}
        {definition.caution ? <p className="panel-copy">{definition.caution}</p> : null}
        {entry.type === "symmetry" ? <p className="field-note">{SYMMETRY_SUPPORT_TOLERANCE_NOTE}{study.type === "modal_analysis" ? ` ${SYMMETRY_MODAL_NOTE}` : ""}</p> : null}
        {definition.selection === "face" && entry.type !== "gravity" ? <EntryFaces entry={entry} entryRef={entryRef} name={name} context={context} rest={load ? restOfHole(load, context) : []} entries={entries} onResult={onResult} /> : null}
        {types.length > 1 ? (
          <label className="field">
            <span>Type</span>
            <select value={entry.type} onChange={(event) => onResult(entries.changeType(entryRef, event.currentTarget.value as EntryType))}>
              {types.map((type) => <option key={type} value={type}>{entryTitle(type)}</option>)}
            </select>
          </label>
        ) : null}
        {inCases ? (
          <p className="load-cases-line">
            <span>{`Load cases: ${inCases}`}</span>
            <button className="text-button" type="button" onClick={() => onOpenSheet?.("loads_and_cases")}>Open the table</button>
          </p>
        ) : null}
      </Panel>
    </div>
  );
}

/** Where the temperatures of a body come from: one typed value, or what a thermal study finds. */
function TemperatureSource({ project, sourceStudyId, onChange }: { project: Project; sourceStudyId: string | undefined; onChange: (studyId: string | undefined, words: string) => void }) {
  const studies = project.studies.filter(({ type }) => STUDY_TYPES[type].physics === "thermal");
  return (
    <>
      <label className="field">
        <span>Temperature from</span>
        <select
          value={sourceStudyId ?? ""}
          onChange={(event) => {
            const study = studies.find(({ id }) => id === event.currentTarget.value);
            onChange(study?.id, study?.name ?? "one typed value");
          }}
        >
          <option value="">One value for the whole body</option>
          {studies.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          {sourceStudyId && !studies.some(({ id }) => id === sourceStudyId) ? <option value={sourceStudyId}>Deleted study</option> : null}
        </select>
      </label>
      {studies.length ? null : <p className="field-note">Add a heat study to this project to use the temperatures it finds.</p>}
    </>
  );
}

/** Offers the direction across a leaning hole or pin that is nearest to the one the load has. */
function NearestDirection({ load, context: { study, displayModel }, onChange }: { load: Load; context: EntryContext; onChange: Parameters<typeof DirectionField>[0]["onChange"] }) {
  const axis = LOAD_DEFINITIONS[load.type].acrossCylinder ? bearingAxis(displayFacesForEntry(study, displayModel, load)) : null;
  const direction = storedLoadDirectionVector(load);
  const nearest = axis && direction && runsAlongAxis(direction, axis) ? nearestDirectionAcross(direction, axis) : null;
  return nearest ? <button className="text-button" type="button" onClick={() => onChange(directionChoiceForVector(nearest, displayModel))}>Use the nearest direction across the axis</button> : null;
}
