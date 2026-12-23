/* The Supports and Loads steps. Types, labels, help text, quantities and units come
   from the study, constraint and load registries in @openfea/study-core.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { useEffect, useId, useMemo, useReducer, useRef, useState, type ReactNode } from "react";

import { Gauge, Plus, ScanLine, Thermometer, Weight, X } from "lucide-react";

import { massKgForPayloadMaterial, payloadMaterialForId, payloadMaterials, type PayloadMaterialCategory } from "@openfea/materials";

import { assertNever, isSupportedConstraintType, isSupportedLoadType, SUPPORT_COMPONENTS, type Constraint, type DisplayFace, type DisplayModel, type Load, type LoadCase, type LoadCombination, type NamedSelection, type Project, type Study, type SupportComponent, type SupportedConstraintType, type SupportedLoadType } from "@openfea/schema";
import { CONSTRAINT_DEFINITIONS, LOAD_DEFINITIONS, parameterProblems, selectionRefsFor, STUDY_TYPES, type BoundaryControl, type BoundaryDefinition } from "@openfea/study-core";

import { axisCrossesFace, componentsForFields, createViewerLoadMarkers, directionChoiceForVector, directionForLoadType, directionLabelForVector, directionParametersFor, directionVectorFor, equivalentForceForLoad, LOAD_DIRECTION_LABELS, loadMagnitudeError, loadMarkerOrdinalLabel, payloadObjectForLoad, storedLoadDirectionVector, typedLoadDirection, unitsForLoadType, type LoadApplicationPoint, type LoadDirection, type LoadDirectionChoice, type LoadDirectionLabel, type LoadType, type PayloadLoadMetadata, type PayloadMassMode } from "../../loadPreview";
import { type PayloadObjectSelection } from "../../workspaceViewTypes";
import { NEW_LOAD } from "../../state/workspaceState";

import { supportBlocking } from "../../supportEntries";
import { nextSupportLabel, storedEntryLabel, supportDisplayLabels } from "../../supportLabels";
import { displayFacesForEntry, displayFacesWithFirst, facesInGlobalAxes, ELASTIC_SUPPORT_DEVELOPMENT_NOTE, fixedSupportParameters, isPartialFixedSupport, SUPPORT_COMPONENT_DEVELOPMENT_NOTE, supportDescriptionInGlobalAxes, swapComponentFrame, symmetryCheckForFaces, SYMMETRY_MODAL_NOTE, SYMMETRY_SUPPORT_TOLERANCE_NOTE, type SymmetryFaceCheck } from "../../supportDescriptions";

import { formatDensity, formatDisplayNumber, formatMass, formatVolume, loadValueForUnits, storedLoadValue, type UnitSystem } from "../../unitDisplay";
import { stepFaceLabelForUnits } from "../../stepFaceLabels";
import { bearingAxis, bearingProblem, nearestDirectionAcross, otherFacesOfCylinder, runsAlongAxis } from "../../bearingFaces";
import { facesAreaMm2, fixedDirectionText, loadEffect, pressureActionOnFaces, pressureDirectionText, supportEffect } from "../../boundaryEffects";
import { sampleSolidVolumeMm3 } from "../../modelPanelState";
import { handleRadioGroupKeyDown, radioTabIndex } from "../radioGroupKeyboard";

import type { RightPanelProps } from "./RightPanelProps";
import { WorkingSelectionBar } from "./NamedSelectionsDialog";
import { isManagedNamedSelection, selectionFaceIds } from "../../namedSelections";
import { selectionDisplayName } from "../../selectionLabels";
import { loadMovedToFace, loadOnHoleFaces } from "../../state/loadCommands";
import { QuantityField } from "./QuantityField";
import { RemotePointField, remotePointProblem } from "./RemotePointField";
import { EffectLine, EntryPlacement, useEntryMove, useOpenEntry } from "./BoundaryFields";
import { DirectionField, typedDirectionProblem, type FaceSides } from "./DirectionField";
import { focusRowOfClosedForm, useEntryForm, useNewEntryEdit } from "./useOpenEdit";
import { SettingNumberField } from "./solver/SettingNumberField";
import { noopDraftPayloadPreviewChange } from "./RightPanelProps";
import { Panel, sameLoadDirection, structuralLoadCasesForPanel } from "./PanelChrome";
import { Callout, Collapsible, HelpLabel, Info, PlacementReadout, SectionTitle, SupportIcon, defaultValueForLoadType, directionPhrase, formatEquivalentForce, loadTypeLabel, selectionForFace } from "./PanelChrome";

type EntryParameters = Record<string, unknown>;

const ORIGIN: LoadApplicationPoint = [0, 0, 0];

export function SupportsPanel({ project, displayModel, selectedFace, study, draftSupportTemperature, onDraftSupportTemperatureChange, onAddSupport, onUpdateSupport, onRemoveSupport, additionalSelectionRefs, onToggleAdditionalSelectionRef, namedSelectionManager, openEntryId, onEntryClosed }: RightPanelProps) {
  const unitSystem = project.unitSystem;
  const { constraintTypes, terms, physics } = STUDY_TYPES[study.type];
  const [editingId, setEditingId] = useOpenEntry(study.constraints.filter(({ type }) => isSupportedConstraintType(type)), openEntryId, onEntryClosed);
  const [chosenType, setChosenType] = useState<SupportedConstraintType | null>(null);
  const type = chosenType && constraintTypes.includes(chosenType) ? chosenType : constraintTypes[0];
  // One draft per type, so trying another type does not lose what was typed.
  const [drafts, setDrafts] = useState<Partial<Record<SupportedConstraintType, EntryParameters>>>({});
  // Multi-face BCs (Decision 2): the viewer pick seeds the first face;
  // additional faces toggle on from the selection list below. The checklist
  // clears once a support is added, so the next Add starts from one face.
  const [extraSelectionRefs, toggleExtraRef] = useAdditionalFaces(study.constraints.length, additionalSelectionRefs, onToggleAdditionalSelectionRef);
  const definition = CONSTRAINT_DEFINITIONS[type ?? "unsupported"];
  const list = (
    <SupportEditorList editingId={editingId} onEditingIdChange={setEditingId} study={study} displayModel={displayModel} unitSystem={unitSystem} retargetFace={selectedFace} onUpdateSupport={onUpdateSupport} onRemoveSupport={onRemoveSupport} />
  );
  // The draft temperature lives in the workspace so a viewer pick uses the
  // typed value too (2026-09 review D12).
  const parameters: EntryParameters = {
    ...definition.defaultParameters(),
    ...(type && drafts[type]),
    ...(type === "prescribed_temperature" && draftSupportTemperature !== undefined ? { value: draftSupportTemperature } : {})
  };
  function changeParameters(next: EntryParameters) {
    setDrafts((current) => ({ ...current, [type as string]: next }));
    if (type === "prescribed_temperature") onDraftSupportTemperatureChange?.(Number(next.value));
  }
  const selectedFromViewport = selectedFace ? selectionForFace(study, selectedFace.id) : undefined;
  const faceOptions = definition.multiFace ? additionalFaceOptions(study).filter((selection) => selection.id !== selectedFromViewport?.id) : [];
  // A face checked here and then picked in the viewer is the primary face, not an extra.
  const extraRefsForAdd = definition.multiFace ? extraSelectionRefs.filter((ref) => ref !== selectedFromViewport?.id) : [];
  const faceCount = extraRefsForAdd.length + (selectedFromViewport ? 1 : 0);
  const newSupport = useNewEntryEdit(study.constraints.length, { noun: definition.noun, button: `Add ${definition.noun}` }, editingId === null && facesNotUsedYet(study, study.constraints, selectedFace, extraRefsForAdd));
  // The panel button used to stack a second support on a face that already
  // had one; the viewer-click path already refused that (2026-09 review D2).
  const existingOnSelection = selectedFromViewport && type ? supportBlocking(study.constraints, selectedFromViewport.id, { ...parameters, type }) : undefined;
  const feedback = useDuplicateFeedback(study.constraints, JSON.stringify([selectedFromViewport?.id, type, parameters]), existingOnSelection?.id);
  const justAddedNotice = selectedFromViewport && feedback === "just_added"
    ? `Added to ${selectionDisplayName(study, displayModel, selectedFromViewport.id, unitSystem)}. Pick another face to add another ${terms.support}.`
    : null;
  const duplicateSupportError = feedback === "duplicate"
    ? `A ${terms.support} already exists on ${selectedFromViewport?.name ?? "this face"}. Edit or remove it above.`
    : null;
  // A symmetry face is pre-checked on the display normal; the solve repeats
  // the check on the solver mesh, which is authoritative.
  const faces = selectedFace ? displayFacesWithFirst(study, displayModel, selectedFace, extraRefsForAdd) : [];
  const symmetryCheck = type === "symmetry" ? symmetryCheckForFaces(facesInGlobalAxes(faces, displayModel)) : undefined;
  const faceError = duplicateSupportError ?? symmetryError(symmetryCheck);
  if (!type) return <UnsupportedStudyPanel study={study} step="supports">{list}</UnsupportedStudyPanel>;
  const parameterErrors = parameterErrorsByKey(definition, parameters, nextSupportLabel(study.constraints, type));
  const formError = faceError ?? otherParameterError(definition, parameterErrors);
  const addError = faceError ?? Object.values(parameterErrors)[0];
  const draftIsComplete = Boolean(selectedFromViewport) && !addError;
  return (
    <Panel
      title={terms.supportsTitle}
      helper={physics === "thermal"
        ? "Keep faces at a set temperature. A steady study needs at least one."
        : "Hold the part where it is fixed or guided. Choose a type, then select a face."}
    >
      {list}
      <div hidden={editingId !== null} {...newSupport}>
        <SectionTitle>Add a {terms.support}</SectionTitle>
        <TypeField helpId="supportType" label={supportTypeLabel(study)} value={type} options={constraintTypes} definitions={CONSTRAINT_DEFINITIONS} onChange={setChosenType} />
        <PlacementReadout selectedRef={selectedFromViewport} label={selectedFromViewport ? selectionDisplayName(study, displayModel, selectedFromViewport.id, unitSystem) : undefined} fallbackLabel={selectedFace ? stepFaceLabelForUnits(selectedFace.label, selectedFace.area, unitSystem) : undefined} helpId="supportPlacement" />
        {namedSelectionManager && definition.multiFace ? <WorkingSelectionBar study={study} manager={namedSelectionManager} /> : null}
        <SupportParameterFields key={type} type={type} parameters={parameters} displayModel={displayModel} unitSystem={unitSystem} errors={parameterErrors} modal={study.type === "modal_analysis"} onChange={changeParameters} />
        <EffectLine text={supportEffect({ type, parameters }, faces, displayModel, unitSystem) ?? pendingSupportEffect(type, faces)} />
        {faceOptions.length > 0 && (
          <AdditionalFacesPicker
            options={faceOptions.map((selection) => ({ id: selection.id, name: selectionDisplayName(study, displayModel, selection.id, unitSystem) }))}
            selectedRefs={extraSelectionRefs}
            onToggle={toggleExtraRef}
          />
        )}
        {formError && <p className="field-error" role="alert">{formError}</p>}
        <button
          className="outline-action wide"
          disabled={!draftIsComplete}
          aria-disabled={justAddedNotice ? true : undefined}
          title={addError ?? justAddedNotice ?? undefined}
          onClick={() => {
            if (!selectedFromViewport || !draftIsComplete || justAddedNotice) return;
            const { units: _units, ...values } = parameters;
            onAddSupport(selectedFromViewport.id, { ...values, type }, extraRefsForAdd.length ? { selectionRefs: extraRefsForAdd } : undefined);
          }}
        ><Plus size={18} />Add {definition.noun}{faceCount > 1 ? ` (${faceCount} faces)` : ""}</button>
        {draftIsComplete && justAddedNotice && <p className="field-note" role="status">{justAddedNotice}</p>}
      </div>
      {(type === "symmetry" || isPartialFixedSupport({ type, parameters }) || study.constraints.some((support) => support.type === "symmetry" || isPartialFixedSupport(support))) && (
        <p className="field-note new-support-note">{SUPPORT_COMPONENT_DEVELOPMENT_NOTE}</p>
      )}
      {(type === "elastic_support" || study.constraints.some((support) => support.type === "elastic_support")) && (
        <p className="field-note new-support-note">{ELASTIC_SUPPORT_DEVELOPMENT_NOTE}</p>
      )}
    </Panel>
  );
}

function symmetryError(check: SymmetryFaceCheck | undefined): string | null {
  return check && !check.ok ? check.message : null;
}

/** A study made by a newer version: its entries stay listed and can be removed, and nothing can be added. */
function UnsupportedStudyPanel({ study, step, children }: { study: Study; step: "supports" | "loads"; children: ReactNode }) {
  const { terms, description } = STUDY_TYPES[study.type];
  return (
    <Panel title={step === "supports" ? terms.supportsTitle : terms.loadsTitle} helper={description}>
      {children}
    </Panel>
  );
}

function supportTypeLabel(study: Pick<Study, "type">): string {
  return STUDY_TYPES[study.type].physics === "thermal" ? "Boundary type" : "Support type";
}

/** The type leads the form, with one plain sentence on what the chosen type does. */
function TypeField<T extends SupportedConstraintType | SupportedLoadType>({ helpId, label, value, options, definitions, onChange }: {
  helpId: "supportType" | "loadType";
  label: string;
  value: T;
  options: readonly T[];
  definitions: Record<T, BoundaryDefinition>;
  onChange: (type: T) => void;
}) {
  const helpTextId = useId();
  return (
    <label className="field">
      <HelpLabel helpId={helpId}>{label}</HelpLabel>
      <select aria-label={label} aria-describedby={helpTextId} value={value} onChange={(event) => onChange(event.currentTarget.value as T)}>
        {options.map((option) => <option key={option} value={option}>{definitions[option].label}</option>)}
      </select>
      <span id={helpTextId} className="field-note">{definitions[value].help}</span>
    </label>
  );
}

/** What is wrong with an entry's parameters, by the parameter it is about. */
function parameterErrorsByKey(definition: BoundaryDefinition, parameters: EntryParameters, entryName: string): Record<string, string> {
  return Object.fromEntries(parameterProblems(definition, parameters).map((problem) => [problem.key, problem.message(entryName)]));
}

/** The error no quantity field shows. */
function otherParameterError(definition: BoundaryDefinition, errors: Record<string, string>): string | undefined {
  return Object.entries(errors).find(([key]) => !definition.quantities.some((quantity) => quantity.key === key))?.[1];
}

/** Holds the place of an effect that needs a face area and a value. */
function pendingSupportEffect(type: SupportedConstraintType, faces: readonly DisplayFace[]): string | null {
  const result = type === "elastic_support" ? "total stiffness" : type === "convection" ? "heat loss" : null;
  return result && pendingEffect(result, faces);
}

function pendingEffect(result: string, faces: readonly DisplayFace[]): string {
  if (!faces.length) return `Pick a face to see the ${result}.`;
  if (facesAreaMm2(faces) === undefined) return `This model does not give the face area, so the ${result} is not shown.`;
  return `Enter a value to see the ${result}.`;
}

/** The fields of one support type, shared by the add and edit forms. */
function SupportParameterFields({ type, parameters, errors, displayModel, unitSystem, modal, onChange }: {
  type: SupportedConstraintType;
  parameters: EntryParameters;
  displayModel: DisplayModel;
  errors: Record<string, string>;
  unitSystem: UnitSystem;
  modal: boolean;
  onChange: (parameters: EntryParameters) => void;
}) {
  const definition = CONSTRAINT_DEFINITIONS[type];
  return (
    <>
      {definition.quantities.map((quantity) => (
        <QuantityField
          key={quantity.key}
          label={quantity.label}
          kind={quantity.kind}
          value={Number(parameters[quantity.key] ?? quantity.defaultValue)}
          unitSystem={unitSystem}
          error={errors[quantity.key]}
          onChange={(value) => onChange({ ...parameters, [quantity.key]: value })}
        />
      ))}
      {definition.controls.map((control) => <SupportControl key={control} control={control} parameters={parameters} displayModel={displayModel} onChange={onChange} />)}
      {definition.caution && <p className="field-note">{definition.caution}</p>}
      {type === "symmetry" && (
        <p className="field-note">
          {SYMMETRY_SUPPORT_TOLERANCE_NOTE}{modal ? ` ${SYMMETRY_MODAL_NOTE}` : ""}
        </p>
      )}
    </>
  );
}

function SupportControl({ control, parameters, displayModel, onChange }: { control: BoundaryControl; parameters: EntryParameters; displayModel: DisplayModel; onChange: (parameters: EntryParameters) => void }) {
  switch (control) {
    case "held_components":
      // Absent components hold all three; an empty list is a choice still to be made.
      return (
        <FixedComponentsField
          components={Array.isArray(parameters.components) ? swapComponentFrame(parameters.components as SupportComponent[], displayModel) : SUPPORT_COMPONENTS}
          onChange={(components) => onChange({ ...parameters, components: swapComponentFrame(components, displayModel) })}
        />
      );
    case "displacement_component":
      return (
        <label className="field">Component
          <select value={String(parameters.component)} onChange={(event) => onChange({ ...parameters, component: event.currentTarget.value })}>
            {SUPPORT_COMPONENTS.map((component) => <option key={component} value={component}>{component.toUpperCase()}</option>)}
          </select>
        </label>
      );
    case "direction":
    case "payload_object":
    case "remote_point":
    case "opposing_face":
    case "temperature_source":
      return null;
    default:
      return assertNever(control, "support control");
  }
}

/**
 * The directions a fixed support holds (plan 036 R1.4). "All" keeps the
 * classic clamp; "Chosen" holds a subset of the global X, Y and Z components
 * and leaves the others free, e.g. an antisymmetry plane or a slider.
 */
export function FixedComponentsField({ components, onChange }: { components: readonly SupportComponent[]; onChange: (components: SupportComponent[]) => void }) {
  const [chosen, setChosen] = useState(components.length < SUPPORT_COMPONENTS.length);
  const mode = chosen ? "chosen" : "all";
  const options = [
    { id: "all", label: "All (X, Y, Z)", title: "Hold every displacement component of the face" },
    { id: "chosen", label: "Chosen components", title: "Hold only the global components you tick; the others stay free" }
  ] as const;
  return (
    <div className="field fixed-components-field">
      <span id="fixed-components-label">Held directions</span>
      <div className="segmented" role="radiogroup" aria-labelledby="fixed-components-label" onKeyDown={handleRadioGroupKeyDown}>
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={mode === option.id}
            tabIndex={radioTabIndex(mode === option.id)}
            className={mode === option.id ? "active" : ""}
            title={option.title}
            onClick={() => {
              if (option.id === "all") {
                setChosen(false);
                onChange([...SUPPORT_COMPONENTS]);
              } else {
                setChosen(true);
              }
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
      {chosen && (
        <fieldset className="component-checkboxes">
          <legend>Components held</legend>
          {SUPPORT_COMPONENTS.map((component) => (
            <label className="toggle" key={component}>
              <input
                type="checkbox"
                aria-invalid={components.length === 0 || undefined}
                checked={components.includes(component)}
                onChange={() => onChange(components.includes(component)
                  ? components.filter((candidate) => candidate !== component)
                  : SUPPORT_COMPONENTS.filter((candidate) => candidate === component || components.includes(candidate)))}
              />
              <span>{component.toUpperCase()}</span>
            </label>
          ))}
        </fieldset>
      )}
      {chosen && components.length === 0 && <p className="field-error" role="alert">Choose at least one component to hold.</p>}
    </div>
  );
}

/**
 * Extra faces for a multi-face support or load. A bounded, scrolling list so a
 * model with many faces cannot push the Add button off the panel.
 */
function AdditionalFacesPicker({ options, selectedRefs, note, onToggle }: { options: ReadonlyArray<{ id: string; name: string }>; selectedRefs: readonly string[]; note?: string | null; onToggle: (ref: string) => void }) {
  const selectedCount = options.filter((option) => selectedRefs.includes(option.id)).length;
  // Stays open once it was: closing with the last tick would hide the box that has the focus.
  const [opened, setOpened] = useState(false);
  if (selectedCount > 0 && !opened) setOpened(true);
  return (
    <Collapsible title="Additional faces" subtitle={selectedCount ? `${selectedCount} selected` : "Optional"} defaultOpen={opened}>
      <div className="face-picker-list" role="group" aria-label="Additional faces">
        {options.map((selection) => (
          <label className="face-picker-row" key={selection.id}>
            <input type="checkbox" checked={selectedRefs.includes(selection.id)} onChange={() => onToggle(selection.id)} />
            <span>{selection.name}</span>
          </label>
        ))}
      </div>
      {note && <p className="field-note">{note}</p>}
    </Collapsible>
  );
}

type AdditionalFacesState = { refs: string[]; entryCount: number };
type AdditionalFacesAction = { type: "toggle"; ref: string } | { type: "entries"; count: number };

/**
 * The "Additional faces" checklist. It clears when the panel's list of supports
 * or loads grows, i.e. after an Add succeeded (from the panel or a viewer
 * click), so the next Add does not silently reuse the previous extra faces.
 * Removing an entry keeps the draft.
 */
export function additionalFacesReducer(state: AdditionalFacesState, action: AdditionalFacesAction): AdditionalFacesState {
  if (action.type === "toggle") {
    return {
      ...state,
      refs: state.refs.includes(action.ref) ? state.refs.filter((candidate) => candidate !== action.ref) : [...state.refs, action.ref]
    };
  }
  if (action.count === state.entryCount) return state;
  return { refs: action.count > state.entryCount ? [] : state.refs, entryCount: action.count };
}

/**
 * The checklist state. When the workspace supplies `controlledRefs` and
 * `onToggle` (plan 036 R1.2), viewer Ctrl/Cmd-click and the checklist share
 * one list owned by the workspace; otherwise the panel keeps its own.
 */
function useAdditionalFaces(entryCount: number, controlledRefs?: readonly string[], onToggle?: (ref: string) => void): [readonly string[], (ref: string) => void] {
  const [state, dispatch] = useReducer(additionalFacesReducer, entryCount, (count): AdditionalFacesState => ({ refs: [], entryCount: count }));
  useEffect(() => dispatch({ type: "entries", count: entryCount }), [entryCount]);
  if (controlledRefs && onToggle) return [controlledRefs, onToggle];
  return [state.refs, (ref: string) => dispatch({ type: "toggle", ref })];
}

/**
 * Whether faces are picked that no one entry acts on. They stay picked after an
 * Add, and the entry that was added then covers them.
 */
function facesNotUsedYet(study: Study, entries: ReadonlyArray<{ selectionRef: string; selectionRefs?: string[] }>, pickedFace: DisplayFace | null, extraRefs: readonly string[]): boolean {
  if (!pickedFace) return false;
  const picked = [pickedFace.id, ...extraRefs.flatMap((ref) => selectionFaceIds(study, ref))];
  return !entries.some((entry) => {
    const used = new Set(selectionRefsFor(entry).flatMap((ref) => selectionFaceIds(study, ref)));
    return picked.every((faceId) => used.has(faceId));
  });
}

/**
 * The faces offered as "Additional faces": the automatic per-face selections.
 * Managed named selections are reused whole through the manager, not ticked
 * here face by face.
 */
function additionalFaceOptions(study: Study) {
  return study.namedSelections.filter((selection) => selection.entityType === "face" && !isManagedNamedSelection(selection));
}

/**
 * Every face a support or load acts on, primary first. Same refs, order and
 * de-duplication the adapter (and the report's selectionLabels) use.
 */
function entryFaceNames(study: Study, displayModel: DisplayModel, entry: { selectionRef: string; selectionRefs?: string[] }, unitSystem: UnitSystem): string[] {
  const names = selectionRefsFor(entry).flatMap((ref) => {
    const selection = study.namedSelections.find((candidate) => candidate.id === ref);
    if (!selection || !isManagedNamedSelection(selection)) return [selectionDisplayName(study, displayModel, ref, unitSystem)];
    // A reused named selection acts on every face in it.
    return selection.geometryRefs.filter((geometryRef) => geometryRef.entityType === "face").map((geometryRef) => {
      const face = displayModel.faces.find((candidate) => candidate.id === geometryRef.entityId);
      return stepFaceLabelForUnits(geometryRef.label, face?.area, unitSystem);
    });
  });
  return names.length ? names : ["selected face"];
}

/** The managed named selection a support or load reuses, named in its row ("Bolt holes · …"). */
function entryNamedSelectionPrefix(study: Study, entry: { selectionRef: string; selectionRefs?: string[] }): string {
  const names = selectionRefsFor(entry)
    .map((ref) => study.namedSelections.find((candidate) => candidate.id === ref))
    .filter((selection) => isManagedNamedSelection(selection))
    .map((selection) => selection!.name);
  return names.length ? `${names.join(", ")} · ` : "";
}

function additionalFaceCountLabel(names: readonly string[]): string {
  const extra = names.length - 1;
  return extra > 0 ? ` +${extra} face${extra === 1 ? "" : "s"}` : "";
}

/**
 * How a multi-face load reaches the solver. The adapter unions the faces'
 * facets into one surface set; Core then applies a total force by facet area
 * over that combined set, and a pressure or traction at full value on each face.
 */
export function multiFaceLoadNote(type: LoadType, faceCount: number): string | null {
  return faceCount < 2 ? null : LOAD_DEFINITIONS[type].multiFaceNote?.form(faceCount) ?? null;
}

/** The entry this panel just added, and the draft that added it. */
export type JustAdded = { entryId: string; draftKey: string } | null;

/**
 * Tracks the entry an Add just created. A single new id marks it; any change of
 * the draft (face, type, magnitude, direction) forgets it, so a draft that later
 * returns to an existing entry is refused as a duplicate again.
 */
export function justAddedAfterChange(previousIds: readonly string[], nextIds: readonly string[], draftKey: string, current: JustAdded): JustAdded {
  const added = nextIds.filter((id) => !previousIds.includes(id));
  if (nextIds.length > previousIds.length && added.length === 1) return { entryId: added[0]!, draftKey };
  if (current && (current.draftKey !== draftKey || !nextIds.includes(current.entryId))) return null;
  return current;
}

export function duplicateFeedback(duplicateId: string | undefined, justAdded: JustAdded, draftKey: string): "duplicate" | "just_added" | null {
  if (!duplicateId) return null;
  return justAdded?.entryId === duplicateId && justAdded.draftKey === draftKey ? "just_added" : "duplicate";
}

/** Right after an Add the face is still selected, so the new entry blocks its own draft. That is no error. */
function useDuplicateFeedback(entries: ReadonlyArray<{ id: string }>, draftKey: string, duplicateId: string | undefined): ReturnType<typeof duplicateFeedback> {
  const ids = entries.map((entry) => entry.id);
  const [tracking, setTracking] = useState<{ ids: string[]; draftKey: string; justAdded: JustAdded }>(() => ({ ids, draftKey, justAdded: null }));
  const justAdded = justAddedAfterChange(tracking.ids, ids, draftKey, tracking.justAdded);
  // Updated during render, not in an effect, so the error never flashes for one frame.
  if (tracking.draftKey !== draftKey || tracking.ids.join("\n") !== ids.join("\n")) setTracking({ ids, draftKey, justAdded });
  return duplicateFeedback(duplicateId, justAdded, draftKey);
}

const AXIS_DIRECTION_LABELS: readonly LoadDirectionLabel[] = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"];

function isLoadDirectionLabel(value: unknown): value is LoadDirectionLabel {
  return typeof value === "string" && (LOAD_DIRECTION_LABELS as readonly string[]).includes(value);
}

function sameDirection(left: readonly number[], right: readonly number[]): boolean {
  const leftLength = Math.hypot(...left);
  const rightLength = Math.hypot(...right);
  if (!(leftLength > 0) || !(rightLength > 0)) return false;
  return (left[0]! * right[0]! + left[1]! * right[1]! + left[2]! * right[2]!) / (leftLength * rightLength) > 0.999;
}

/**
 * The direction the user chose for a load: the components that were typed, or
 * its stored directionMode when that still matches the stored vector, else the
 * label derived from the vector (legacy loads carry no mode). Deriving alone
 * named an Add made with "Along axis -Z" as "into the face" whenever -Z was also
 * the face's inward normal, contradicting the form that created it.
 */
export function storedLoadDirection(load: Load, displayModel: DisplayModel, face?: DisplayFace): LoadDirectionChoice {
  const typed = typedLoadDirection(load, displayModel);
  if (typed) return typed;
  const mode = load.parameters.directionMode;
  const vector = load.parameters.direction;
  const derived = directionChoiceForVector(vector, displayModel, face);
  if (!isLoadDirectionLabel(mode)) return derived;
  if (!Array.isArray(vector) || vector.length !== 3 || !vector.every((component) => typeof component === "number")) return mode;
  if ((mode === "Normal" || mode === "Opposite normal") && !face) return mode;
  const expectedFace: DisplayFace = face ?? { id: "direction-check", label: "", color: "#fff", center: [0, 0, 0], normal: [0, 0, 1], stressValue: 0 };
  return sameDirection(directionVectorFor(mode, expectedFace, displayModel), vector as number[]) ? mode : derived;
}

/**
 * Row text for a load's direction, led by the chosen label. When the vector is
 * both a global axis and the face's normal (or its opposite) the other reading
 * follows in brackets, so "along global -Z" and "into the face" never disagree.
 */
export function loadDirectionDescription(load: Load, displayModel: DisplayModel, face?: DisplayFace): string {
  const primary = storedLoadDirection(load, displayModel, face);
  if (typeof primary !== "string") return directionPhrase(primary);
  const faceRelative = face ? directionLabelForVector(load.parameters.direction, displayModel, face) : undefined;
  const axis = directionLabelForVector(load.parameters.direction, displayModel);
  const alternative = AXIS_DIRECTION_LABELS.includes(primary)
    ? faceRelative === "Normal" || faceRelative === "Opposite normal" ? faceRelative : undefined
    : axis && AXIS_DIRECTION_LABELS.includes(axis) ? axis : undefined;
  return alternative && alternative !== primary ? `${directionPhrase(primary)} (${directionPhrase(alternative)})` : directionPhrase(primary);
}

/** The complete face list under a multi-face row; a single-face row shows nothing extra. */
function EntryFaceList({ names, note }: { names: readonly string[]; note?: string }) {
  if (names.length < 2) return null;
  return <small className="entry-face-list">Faces ({names.length}): {names.join(" + ")}{note ? ` (${note})` : ""}</small>;
}

/**
 * One support or load in its list. The summary is a real button, sibling to
 * Remove and to the load-case select: a div[role=button] wrapping them would
 * nest interactive content inside a control. Without `onEdit` the row is
 * read-only.
 */
function EntryRow({ name, icon, mark, title, detail, effect, editing, triggerRef, onEdit, onRemove, assignment, children }: {
  name: string;
  icon: ReactNode;
  /** L1 or S1, as it is written beside the arrow or the symbol in the view. */
  mark: ReactNode;
  title: string;
  detail: string;
  /** What the solver does with it. */
  effect?: string | null;
  editing: boolean;
  triggerRef: (node: HTMLButtonElement | null) => void;
  onEdit?: () => void;
  onRemove: () => void;
  assignment?: ReactNode;
  children?: ReactNode;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  // An editor opened from the study outline may be below the fold.
  useEffect(() => {
    if (editing) rowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [editing]);
  const summary = <>{icon}<strong>{mark}{` · ${title}`}</strong><small>{detail}</small></>;
  return (
    <div className="editable-item load-item" ref={rowRef}>
      <div className="editable-summary">
        {onEdit
          ? <button className="editable-summary-trigger" type="button" ref={triggerRef} aria-label={`Edit ${name}`} aria-expanded={editing} disabled={editing} onClick={onEdit}>{summary}</button>
          : summary}
        {assignment}
        <button className="remove-glyph" type="button" aria-label={`Remove ${name}`} onClick={onRemove}><X size={16} /></button>
      </div>
      {effect && !editing ? <small className="entry-effect">{effect}</small> : null}
      {children}
    </div>
  );
}

/** Holds the place of an effect that needs a face area and a value. */
function pendingLoadEffect({ type, parameters }: LoadEntry, faces: readonly DisplayFace[]): string | null {
  // The value is there, so it is the face or the direction that gives no pressure.
  if (type === "bearing_load" && Number(parameters.value) > 0 && facesAreaMm2(faces) !== undefined) return null;
  const results: Partial<Record<LoadType, string>> = { force: "average pressure", bearing_load: "highest pressure", pressure: "total force", surface_traction: "total force", heat_flux: "total heat" };
  const result = results[type];
  return result ? pendingEffect(result, faces) : null;
}

/** Only a pressure can follow a closed bore; any other load needs one direction. */
function directionProblem({ alongFaceNormal, acrossCylinder, controls }: BoundaryDefinition, choice: LoadDirectionChoice | null, direction: LoadDirection | undefined, faces: readonly DisplayFace[], partFaces: readonly DisplayFace[]): string | null {
  if (alongFaceNormal || !controls.includes("direction")) return null;
  // Text that is no number gives no direction to check, so this comes first.
  const typed = typedDirectionProblem(choice);
  if (typed) return typed;
  if (!direction) return null;
  if (acrossCylinder) return bearingProblem(faces, direction, partFaces);
  return Math.hypot(...direction) === 0
    ? "The sides of this face point different ways and cancel out, so it has no single direction. Choose Along axis."
    : null;
}

/** The wrong place for a load, which no direction can put right. */
function needsOtherFaces({ acrossCylinder }: BoundaryDefinition, faces: readonly DisplayFace[]): boolean {
  return acrossCylinder === true && bearingAxis(faces) === null;
}

function faceSidesFor({ alongFaceNormal, acrossCylinder }: BoundaryDefinition): FaceSides {
  return alongFaceNormal ? "only" : acrossCylinder ? "none" : "offered";
}

/** Offers the direction across a leaning hole or pin that is nearest to the one that was given. */
function NearestDirectionButton({ faces, direction, displayModel, onChange }: { faces: readonly DisplayFace[]; direction: LoadDirection | undefined; displayModel: DisplayModel; onChange: (direction: LoadDirectionChoice) => void }) {
  const axis = bearingAxis(faces);
  const nearest = axis && direction && runsAlongAxis(direction, axis) ? nearestDirectionAcross(direction, axis) : null;
  if (!nearest) return null;
  return <button className="text-button" type="button" onClick={() => onChange(choiceForForm(directionChoiceForVector(nearest, displayModel)))}>Use the nearest direction across the axis</button>;
}

/** The selections that complete the hole or pin of a bearing load. */
function restOfHole(definition: BoundaryDefinition, study: Study, displayModel: DisplayModel, faces: readonly DisplayFace[]): NamedSelection[] {
  const missingIds = new Set(definition.acrossCylinder ? otherFacesOfCylinder(faces, displayModel.faces).map(({ id }) => id) : []);
  return additionalFaceOptions(study).filter(({ geometryRefs }) => geometryRefs.some(({ entityId }) => missingIds.has(entityId)));
}

function restOfHoleText(count: number): string {
  return `${count === 1 ? "Another face belongs" : `${count} other faces belong`} to the same hole or pin.`;
}

/** Offers the rest of a split hole or pin. With `added` the button takes it away again, so the keyboard keeps its place. */
function RestOfHoleOffer({ count, added = false, onToggle }: { count: number; added?: boolean; onToggle: () => void }) {
  if (!count) return null;
  const them = count === 1 ? "it" : "them";
  return (
    <p className="field-note">
      <span role="status">{added ? `Saving adds the ${count === 1 ? "other face" : `${count} other faces`} of this hole or pin.` : restOfHoleText(count)}</span>{" "}
      <button className="text-button" type="button" onClick={onToggle}>{added ? `Leave ${them} out` : `Add ${them}`}</button>
    </p>
  );
}

type LoadEntry = Pick<Load, "type" | "parameters">;

function samePressureSide(left: LoadEntry, right: LoadEntry, faces: readonly DisplayFace[]): boolean {
  const [first, second] = [pressureActionOnFaces(left, faces), pressureActionOnFaces(right, faces)];
  return first.kind === "normal" && second.kind === "normal" && first.sense === second.sense;
}

const UNSUPPORTED_ENTRY_NOTE = "Kept in the project file. Remove it to solve this study here.";

export function LoadsPanel({
  project,
  displayModel,
  selectedFace,
  study,
  draftLoadType,
  draftLoadValue,
  draftLoadDirection,
  selectedLoadPoint,
  selectedPayloadObject,
  onDraftLoadTypeChange,
  onDraftLoadValueChange,
  onDraftLoadDirectionChange,
  onDraftPayloadPreviewChange = noopDraftPayloadPreviewChange,
  onAddLoad,
  onUpdateLoad,
  onPreviewLoadEdit,
  onRemoveLoad,
  onLoadCasesChange,
  additionalSelectionRefs,
  onToggleAdditionalSelectionRef,
  namedSelectionManager,
  openEntryId,
  onEntryClosed
}: RightPanelProps) {
  const unitSystem = project.unitSystem;
  const { loadTypes, terms, physics } = STUDY_TYPES[study.type];
  const offeredTypes: readonly SupportedLoadType[] = loadTypes;
  const [editingLoadId, setEditingLoadId] = useOpenEntry(study.loads.filter(({ type }) => isSupportedLoadType(type)), openEntryId, onEntryClosed);
  const loadType = offeredTypes.find((type) => type === draftLoadType) ?? offeredTypes[0];
  const definition = LOAD_DEFINITIONS[loadType ?? "unsupported"];
  const carriesPayload = definition.controls.includes("payload_object");
  const noun = carriesPayload ? definition.noun : terms.load;
  const quantity = definition.quantities[0];
  const directed = definition.controls.includes("direction");
  const alongFaceNormal = definition.alongFaceNormal === true;
  const direction = directionForLoadType(loadType ?? "unsupported", draftLoadDirection, selectedFace, displayModel);
  const needsRemotePoint = definition.controls.includes("remote_point");
  const needsOpposingFace = definition.controls.includes("opposing_face");
  const actsOnBody = definition.selection === "body";
  const selectedFromViewport = selectedFace ? selectionForFace(study, selectedFace.id) : undefined;
  const bodySelection = study.namedSelections.find((selection) => selection.entityType === "body");
  const placementSelection = carriesPayload ? undefined : actsOnBody ? bodySelection : selectedFromViewport;
  const units = unitsForLoadType(loadType ?? "unsupported");
  const [payloadMaterialId, setPayloadMaterialId] = useState("payload-steel");
  const [payloadMassMode, setPayloadMassMode] = useState<PayloadMassMode>("material");
  // A typed point stays until another one is picked in the viewer.
  const [typedRemotePoint, setTypedRemotePoint] = useState<{ point: LoadApplicationPoint; pick: LoadApplicationPoint | null } | null>(null);
  const remotePoint = typedRemotePoint && typedRemotePoint.pick === selectedLoadPoint ? typedRemotePoint.point : selectedLoadPoint ?? selectedFace?.center ?? ORIGIN;
  const secondaryFaceOptions = useMemo(
    () => study.namedSelections.filter((selection) => selection.entityType === "face" && selection.id !== selectedFromViewport?.id),
    [selectedFromViewport?.id, study.namedSelections]
  );
  // Multi-face loads (Decision 2): extra faces share the same magnitude and
  // direction. The checklist clears once a load is added.
  const [extraLoadRefs, toggleExtraLoadRef] = useAdditionalFaces(study.loads.length, additionalSelectionRefs, onToggleAdditionalSelectionRef);
  const faceOptions = definition.multiFace ? additionalFaceOptions(study).filter((selection) => selection.id !== placementSelection?.id) : [];
  const extraLoadRefsForAdd = definition.multiFace ? extraLoadRefs.filter((ref) => ref !== placementSelection?.id) : [];
  const draftMultiFaceNote = multiFaceLoadNote(loadType ?? "unsupported", extraLoadRefsForAdd.length + 1);
  const [secondarySelectionRef, setSecondarySelectionRef] = useState(secondaryFaceOptions[0]?.id ?? "");
  const payloadVolumeM3 = selectedPayloadObject?.volumeM3;
  const calculatedPayloadMass = payloadVolumeM3 ? massKgForPayloadMaterial(payloadMaterialId, payloadVolumeM3) : 0;
  const effectiveDraftValue = carriesPayload && payloadMassMode === "material" && calculatedPayloadMass > 0 ? calculatedPayloadMass : draftLoadValue;
  const displayDraftLoad = loadValueForUnits(effectiveDraftValue, units, unitSystem);
  const canAddPayloadMass = payloadMassMode === "manual" ? draftLoadValue > 0 : calculatedPayloadMass > 0;
  const [extraDrafts, setExtraDrafts] = useState<Partial<Record<LoadType, LoadExtras>>>({});
  const extras = { ...defaultLoadExtras(definition), ...(loadType ? extraDrafts[loadType] : undefined) };
  const thermalStudies = thermalStudiesOf(project);
  const magnitudeError = loadMagnitudeError(effectiveDraftValue, loadType ?? "unsupported");
  const extrasErrors = loadExtrasErrors(definition, effectiveDraftValue, extras);
  const draftFaces = selectedFace && !carriesPayload && !actsOnBody ? displayFacesWithFirst(study, displayModel, selectedFace, extraLoadRefsForAdd) : [];
  const missingFaces = restOfHole(definition, study, displayModel, draftFaces);
  const directionParameters = directed && selectedFace ? directionParametersFor(direction, selectedFace, displayModel) : undefined;
  const directionVector = directionParameters?.direction;
  const directionError = directionProblem(definition, direction, directionVector, draftFaces, displayModel.faces);
  const draftLoad: Pick<Load, "type" | "parameters"> = {
    type: loadType ?? "unsupported",
    parameters: { value: effectiveDraftValue, units, ...directionParameters }
  };
  const draftEffect = loadEffect(draftLoad, draftFaces, unitSystem, sampleSolidVolumeMm3(displayModel.coreCloudGeometry), displayModel.faces) ?? pendingLoadEffect(draftLoad, draftFaces);
  const hasDraftPlacement = carriesPayload
    ? Boolean(selectedPayloadObject) && canAddPayloadMass
    : actsOnBody ? Boolean(bodySelection) : Boolean(selectedFace) && (!needsOpposingFace || Boolean(secondarySelectionRef));
  const structuralStudy = study.type === "static_stress" || study.type === "dynamic_structural" ? study : null;
  const loadCases = structuralStudy ? structuralLoadCasesForPanel(structuralStudy) : [];
  // Unless one is chosen, a load goes to a case that waits for its first one.
  const [chosenCaseId, setChosenCaseId] = useState<string | null>(null);
  const targetCase = loadCases.find(({ id }) => id === chosenCaseId) ?? loadCases.find(({ enabled, loadIds }) => enabled && !loadIds.length) ?? loadCases[0];
  // The same load in another case is no duplicate, and does not stand in for one still to be added: the cases are solved apart.
  const loadsOfTargetCase = targetCase ? study.loads.filter((load) => targetCase.loadIds.includes(load.id)) : study.loads;
  // A load that is added to the pick, moved to it, or given the case that waited for it takes the pick, but leaves it
  // picked while the form goes on to aim at another case. That load still counts: in any case it was added or moved
  // in, and otherwise in the case it was given.
  const pickedId = carriesPayload ? selectedPayloadObject?.id : selectedFace?.id;
  const [taken, setTaken] = useState<{ pickedId: string | undefined; by: Array<{ loadId: string; caseId?: string }> } | null>(null);
  if (taken && taken.pickedId !== pickedId) setTaken(null);
  const takePick = (loadId: string, caseId?: string) => setTaken((current) => ({ pickedId, by: [...(current?.by ?? []), { loadId, caseId }] }));
  const tookPick = (load: Load) => Boolean(taken?.by.some(({ loadId, caseId }) => loadId === load.id
    && (caseId === undefined || loadCases.some(({ id, loadIds }) => id === caseId && loadIds.includes(loadId)))));
  const loadsForPick = study.loads.filter((load) => loadsOfTargetCase.includes(load) || tookPick(load));
  const notPlacedYet = carriesPayload
    ? selectedPayloadObject !== null && !loadsForPick.some((load) => payloadObjectForLoad(load)?.id === selectedPayloadObject.id)
    : !actsOnBody && facesNotUsedYet(study, loadsForPick, selectedFace, extraLoadRefsForAdd);
  const newLoad = useNewEntryEdit(study.loads.length, { noun, button: `Add ${noun}` }, editingLoadId === null && notPlacedYet);
  // A second click on Add stacked an identical load on the same face and
  // silently doubled the applied force (2026-09 review D2). Refuse the exact
  // duplicate and point at the edit form instead.
  const duplicateLoad = placementSelection
    ? loadsOfTargetCase.find((load) => (load.selectionRef === placementSelection.id || load.selectionRef === namedSelectionManager?.boundSelectionId) && load.type === loadType
        && (!directionVector || (alongFaceNormal ? samePressureSide(load, draftLoad, draftFaces) : sameLoadDirection(load.parameters.direction, directionVector)))
        && Number(load.parameters.value) === effectiveDraftValue)
    : undefined;
  const feedback = useDuplicateFeedback(study.loads, [placementSelection?.id ?? "", loadType, effectiveDraftValue, direction].join("|"), duplicateLoad?.id);
  const duplicateLoadError = feedback === "duplicate"
    ? `A ${definition.noun} of ${formatDisplayNumber(displayDraftLoad.value)} ${displayDraftLoad.units} is already applied to ${placementSelection?.name ?? "this face"}. Edit it to change the magnitude.`
    : null;
  const justAddedNotice = feedback === "just_added"
    ? `Added to ${placementSelection ? selectionDisplayName(study, displayModel, placementSelection.id, unitSystem) : "this face"}. Pick another face, or change the magnitude${directed ? " or direction" : ""}, to add another ${definition.noun}.`
    : null;
  const formError = (needsRemotePoint ? remotePointProblem(remotePoint) : null) ?? directionError ?? duplicateLoadError;
  const draftAddError = magnitudeError ?? Object.values(extrasErrors)[0] ?? formError;
  const draftIsComplete = hasDraftPlacement && !draftAddError;
  const canAddDraftLoad = draftIsComplete && !justAddedNotice;
  const payloadMetadata: PayloadLoadMetadata = carriesPayload
    ? {
      payloadMaterialId,
      ...(payloadVolumeM3 ? { payloadVolumeM3 } : {}),
      payloadMassMode
    }
    : {};
  // The draft is shared by every study: a type this study does not take moves to its first one.
  useEffect(() => {
    if (!loadType || loadType === draftLoadType) return;
    onDraftLoadTypeChange(loadType);
    onDraftLoadValueChange(defaultValueForLoadType(loadType));
    onDraftLoadDirectionChange(NEW_LOAD.loadDirection);
  }, [draftLoadType, loadType, onDraftLoadDirectionChange, onDraftLoadTypeChange, onDraftLoadValueChange]);
  useEffect(() => {
    onDraftPayloadPreviewChange(
      carriesPayload
        ? { value: effectiveDraftValue, metadata: payloadMetadata }
        : null
    );
  }, [carriesPayload, effectiveDraftValue, onDraftPayloadPreviewChange, payloadMassMode, payloadMaterialId, payloadVolumeM3]);
  useEffect(() => {
    if (!secondaryFaceOptions.some((selection) => selection.id === secondarySelectionRef)) {
      setSecondarySelectionRef(secondaryFaceOptions[0]?.id ?? "");
    }
  }, [secondaryFaceOptions, secondarySelectionRef]);
  const loadCombinations = study.type === "static_stress" ? study.loadCombinations ?? [] : [];
  function assignLoadToCase(loadId: string, caseId: string) {
    if (!onLoadCasesChange) return;
    if (notPlacedYet && caseId === targetCase?.id) takePick(loadId, caseId);
    onLoadCasesChange(loadCases.map((loadCase) => ({
      ...loadCase,
      loadIds: loadCase.id === caseId
        ? [...loadCase.loadIds.filter((id) => id !== loadId), loadId]
        : loadCase.loadIds.filter((id) => id !== loadId)
    })), loadCombinations);
  }
  function addDraftLoad() {
    if (!canAddDraftLoad || !loadType) return;
    // selectionRefs and loadCaseId travel in payloadMetadata and are split out by the workspace handler.
    const addedId = onAddLoad(
      loadType,
      effectiveDraftValue,
      placementSelection?.id,
      direction,
      {
        ...payloadMetadata,
        ...extras,
        ...(needsRemotePoint ? { remotePoint } : {}),
        ...(needsOpposingFace ? { secondarySelectionRef } : {}),
        ...(loadCases.length > 1 && targetCase ? { loadCaseId: targetCase.id } : {}),
        ...(extraLoadRefsForAdd.length ? { selectionRefs: extraLoadRefsForAdd } : {})
      }
    );
    if (addedId) takePick(addedId);
  }
  function updateLoad(load: Load, targetFace?: DisplayFace) {
    if (targetFace) takePick(load.id);
    onUpdateLoad(load, targetFace);
  }
  const list = (
    <LoadEditorList thermalStudies={thermalStudies} editingId={editingLoadId} onEditingIdChange={setEditingLoadId} study={study} displayModel={displayModel} unitSystem={unitSystem} loadCases={loadCases} retargetFace={selectedFace} onAssignLoadToCase={assignLoadToCase} onUpdateLoad={updateLoad} onPreviewLoadEdit={onPreviewLoadEdit} onRemoveLoad={onRemoveLoad} />
  );
  if (!loadType) return <UnsupportedStudyPanel study={study} step="loads">{list}</UnsupportedStudyPanel>;
  const placementHelp = carriesPayload
    ? "Choose the object the part carries, then add its weight as a load."
    : actsOnBody ? "This load acts on the whole body." : `Select a face on the model, then add the ${terms.load}.`;
  return (
    <Panel title={terms.loadsTitle} helper={`${physics === "thermal" ? "Heat going in or out of the part." : "What pushes, pulls or weighs on the part."} ${placementHelp}`}>
      {list}
      <div hidden={editingLoadId !== null} {...newLoad}>
      <SectionTitle>Add a {terms.load}</SectionTitle>
      <TypeField
        helpId="loadType"
        label="Load type"
        value={loadType}
        options={offeredTypes}
        definitions={LOAD_DEFINITIONS}
        onChange={(type) => {
          onDraftLoadTypeChange(type);
          if (type !== loadType) onDraftLoadValueChange(defaultValueForLoadType(type));
        }}
      />
      <PlacementReadout
        helpId="loadPlacement"
        selectedRef={placementSelection}
        label={placementSelection ? selectionDisplayName(study, displayModel, placementSelection.id, unitSystem) : undefined}
        fallbackLabel={selectedPayloadObject?.label ?? (selectedFace ? stepFaceLabelForUnits(selectedFace.label, selectedFace.area, unitSystem) : undefined)}
        detail={selectedPayloadObject ? "object selected" : selectedLoadPoint ? "point picked" : undefined}
      />
      {namedSelectionManager && definition.multiFace ? <WorkingSelectionBar study={study} manager={namedSelectionManager} /> : null}
      {carriesPayload ? (
        <PayloadMassControls
          unitSystem={unitSystem}
          payloadObject={selectedPayloadObject}
          payloadMaterialId={payloadMaterialId}
          payloadMassMode={payloadMassMode}
          manualMassKg={draftLoadValue}
          calculatedMassKg={calculatedPayloadMass}
          massKg={effectiveDraftValue}
          error={magnitudeError}
          onPayloadMaterialChange={setPayloadMaterialId}
          onPayloadMassModeChange={setPayloadMassMode}
          onManualMassChange={onDraftLoadValueChange}
        />
      ) : quantity ? (
        <LoadQuantityFields definition={definition} value={effectiveDraftValue} extras={extras} thermalStudies={thermalStudies} unitSystem={unitSystem} error={magnitudeError} extrasErrors={extrasErrors} onValueChange={onDraftLoadValueChange} onExtrasChange={(next) => setExtraDrafts((current) => ({ ...current, [loadType]: next }))} />
      ) : null}
      {directed && <DirectionField faceSides={faceSidesFor(definition)} value={direction} invalid={directionError !== null && !needsOtherFaces(definition, draftFaces)} isAxisUsable={(axis) => !definition.acrossCylinder || axisCrossesFace(axis, selectedFace, displayModel)} onChange={onDraftLoadDirectionChange} />}
      {definition.acrossCylinder && <NearestDirectionButton faces={draftFaces} direction={directionVector} displayModel={displayModel} onChange={onDraftLoadDirectionChange} />}
      <EffectLine text={draftEffect} />
      {needsRemotePoint && <RemotePointField point={remotePoint} displayModel={displayModel} unitSystem={unitSystem} onChange={(point) => setTypedRemotePoint({ point, pick: selectedLoadPoint })} />}
      {needsOpposingFace && <OpposingFaceField value={secondarySelectionRef} options={secondaryFaceOptions} onChange={setSecondarySelectionRef} />}
      <RestOfHoleOffer count={missingFaces.length} onToggle={() => missingFaces.forEach(({ id }) => toggleExtraLoadRef(id))} />
      {definition.caution && <Callout>{definition.caution}</Callout>}
      {faceOptions.length > 0 && (
        <AdditionalFacesPicker
          options={faceOptions.map((selection) => ({ id: selection.id, name: selectionDisplayName(study, displayModel, selection.id, unitSystem) }))}
          selectedRefs={extraLoadRefs}
          note={draftMultiFaceNote}
          onToggle={toggleExtraLoadRef}
        />
      )}
      {loadCases.length > 1 && targetCase && (
        <label className="field">Load case
          <select value={targetCase.id} onChange={(event) => {
            setChosenCaseId(event.currentTarget.value);
            setTaken(null);
          }}>
            {loadCases.map((loadCase) => <option key={loadCase.id} value={loadCase.id}>{loadCase.name}</option>)}
          </select>
        </label>
      )}
      {hasDraftPlacement && formError && <p className="field-error" role="alert">{formError}</p>}
      {/* Not disabled right after an Add, or the keyboard would lose its place. */}
      <button className="outline-action wide" disabled={!draftIsComplete} aria-disabled={justAddedNotice ? true : undefined} title={draftAddError ?? justAddedNotice ?? undefined} onClick={addDraftLoad}><Plus size={18} />Add {noun}{extraLoadRefsForAdd.length ? ` (${extraLoadRefsForAdd.length + 1} faces)` : ""}</button>
      {draftIsComplete && justAddedNotice && <p className="field-note" role="status">{justAddedNotice}</p>}
      </div>
      {structuralStudy && (
        <Collapsible
          title="Load cases"
          subtitle={`${loadCases.length} case${loadCases.length === 1 ? "" : "s"}${loadCombinations.length ? ` · ${loadCombinations.length} combination${loadCombinations.length === 1 ? "" : "s"}` : ""}`}
          helpId="loadCases"
          defaultOpen={loadCases.length > 1 || loadCombinations.length > 0}
        >
          <LoadCasesEditor
            studyType={structuralStudy.type}
            loadCases={loadCases}
            loadCombinations={loadCombinations}
            onChange={(cases, combinations) => onLoadCasesChange?.(cases, combinations)}
          />
        </Collapsible>
      )}
    </Panel>
  );
}

function OpposingFaceField({ value, options, invalid, onChange }: { value: string; options: Study["namedSelections"]; invalid?: boolean; onChange: (selectionRef: string) => void }) {
  return (
    <label className="field">Opposing face
      <select value={value} aria-invalid={invalid || undefined} onChange={(event) => onChange(event.currentTarget.value)}>
        <option value="">Choose a different face</option>
        {options.map((selection) => <option key={selection.id} value={selection.id}>{selection.name}</option>)}
      </select>
    </label>
  );
}

const PAYLOAD_CATEGORY_ORDER: PayloadMaterialCategory[] = ["metal", "plastic", "composite", "resin", "ceramic-glass", "semiconductor", "rubber", "wood", "concrete-stone", "liquid", "misc"];

function PayloadMassControls({
  unitSystem,
  payloadObject,
  payloadMaterialId,
  payloadMassMode,
  manualMassKg,
  calculatedMassKg,
  massKg,
  error,
  onPayloadMaterialChange,
  onPayloadMassModeChange,
  onManualMassChange
}: {
  unitSystem: UnitSystem;
  payloadObject: PayloadObjectSelection | null;
  payloadMaterialId: string;
  payloadMassMode: PayloadMassMode;
  manualMassKg: number;
  /** Density times model volume; 0 while no closed object is selected. */
  calculatedMassKg: number;
  /** The mass the load applies. */
  massKg: number;
  error: string | null;
  onPayloadMaterialChange: (materialId: string) => void;
  onPayloadMassModeChange: (mode: PayloadMassMode) => void;
  onManualMassChange: (massKg: number) => void;
}) {
  const materialListId = useId();
  const selectedPayloadMaterial = payloadMaterialForId(payloadMaterialId);
  const [materialQuery, setMaterialQuery] = useState(selectedPayloadMaterial.name);
  const volumeSource = payloadObject?.volumeStatus === "estimated" ? "estimated from bounds" : payloadObject?.volumeSource ?? "not available";

  useEffect(() => {
    setMaterialQuery(selectedPayloadMaterial.name);
  }, [selectedPayloadMaterial.name]);

  function handleMaterialInput(value: string) {
    setMaterialQuery(value);
    const exactMaterial = payloadMaterials.find((material) => material.name.toLowerCase() === value.trim().toLowerCase());
    if (exactMaterial && exactMaterial.id !== payloadMaterialId) {
      onPayloadMaterialChange(exactMaterial.id);
    }
  }

  return (
    <>
      <label className="field">
        <HelpLabel helpId="loadMagnitude">Payload material</HelpLabel>
        <input
          list={materialListId}
          value={materialQuery}
          onChange={(event) => handleMaterialInput(event.currentTarget.value)}
          onBlur={() => setMaterialQuery(payloadMaterialForId(payloadMaterialId).name)}
        />
        <datalist id={materialListId}>
          {PAYLOAD_CATEGORY_ORDER.flatMap((category) =>
            payloadMaterials
              .filter((material) => material.category === category)
              .map((material) => (
                <option key={material.id} value={material.name} />
              ))
          )}
        </datalist>
      </label>
      <Info label="Payload volume" value={payloadObject?.volumeM3 ? `${formatVolume(payloadObject.volumeM3, "m^3", unitSystem)} · ${volumeSource}` : "Select a closed object or use manual mass"} />
      <Callout>Disconnected payload objects are carried weight, not bonded structure. Add each rod or carried part separately; unselected objects do not add weight to the solve.</Callout>
      <label className="toggle material-print-toggle">
        <input
          type="checkbox"
          checked={payloadMassMode === "manual"}
          onChange={(event) => onPayloadMassModeChange(event.currentTarget.checked ? "manual" : "material")}
        />
        <span>
          <strong>Manual mass override</strong>
          <small>Use a measured mass instead of material density times model volume.</small>
        </span>
      </label>
      {payloadMassMode === "manual" && <QuantityField label={<HelpLabel helpId="loadMagnitude">Payload mass</HelpLabel>} kind="mass" value={manualMassKg} unitSystem={unitSystem} error={error} onChange={onManualMassChange} />}
      <Info label="Selected density" value={formatDensity(selectedPayloadMaterial.density, "kg/m^3", unitSystem)} />
      <Info label="Calculated mass" value={formatMass(calculatedMassKg, "kg", unitSystem)} />
      <Callout>{formatEquivalentForce(equivalentForceForLoad({ type: "gravity", parameters: { value: massKg } }), unitSystem)} equivalent weight.</Callout>
    </>
  );
}

function LoadCasesEditor({ studyType, loadCases, loadCombinations, onChange }: {
  studyType: "static_stress" | "dynamic_structural";
  loadCases: LoadCase[];
  loadCombinations: LoadCombination[];
  onChange: (loadCases: LoadCase[], loadCombinations: LoadCombination[]) => void;
}) {
  const referencedCaseIds = new Set(loadCombinations.flatMap((combination) => combination.factors.map((factor) => factor.caseId)));
  const updateCase = (caseId: string, patch: Partial<LoadCase>) => onChange(
    loadCases.map((loadCase) => loadCase.id === caseId ? { ...loadCase, ...patch } : loadCase),
    loadCombinations
  );
  const updateCombination = (combinationId: string, patch: Partial<LoadCombination>) => onChange(
    loadCases,
    loadCombinations.map((combination) => combination.id === combinationId ? { ...combination, ...patch } : combination)
  );
  return (
    <section className="load-case-editor" aria-label="Load cases">
      {loadCases.map((loadCase) => {
        const canDelete = loadCases.length > 1 && loadCase.loadIds.length === 0 && !referencedCaseIds.has(loadCase.id);
        return (
          <div className="load-case-row" key={loadCase.id}>
            <input aria-label={`Load case name ${loadCase.name}`} value={loadCase.name} onChange={(event) => updateCase(loadCase.id, { name: event.currentTarget.value || "Untitled case" })} />
            {/* An enabled empty case blocks the run; say so where it was made, not only on Run. */}
            <small className={loadCase.enabled && loadCase.loadIds.length === 0 ? "load-case-empty" : undefined} title={loadCase.enabled && loadCase.loadIds.length === 0 ? "Enabled cases need at least one load. Assign a load or turn the case off." : undefined}>{loadCase.loadIds.length} load{loadCase.loadIds.length === 1 ? "" : "s"}</small>
            <label className="toggle compact-toggle">
              <input type="checkbox" aria-label={`Enable load case ${loadCase.name}`} checked={loadCase.enabled} onChange={(event) => updateCase(loadCase.id, { enabled: event.currentTarget.checked })} />
              <span>Enabled</span>
            </label>
            <button type="button" className="remove-glyph" aria-label={`Delete load case ${loadCase.name}`} disabled={!canDelete} onClick={() => onChange(loadCases.filter((candidate) => candidate.id !== loadCase.id), loadCombinations)}><X size={15} /></button>
          </div>
        );
      })}
      <button className="outline-action wide" type="button" onClick={() => onChange([
        ...loadCases,
        { id: `case-${crypto.randomUUID()}`, name: `Case ${loadCases.length + 1}`, enabled: true, loadIds: [] }
      ], loadCombinations)}><Plus size={16} />Add load case</button>
      {studyType === "static_stress" && (
        <>
          <SectionTitle helpId="loadCombinations">Combinations</SectionTitle>
          {loadCombinations.map((combination) => (
            <div className="load-combination-row" key={combination.id}>
              <input aria-label={`Combination name ${combination.name}`} value={combination.name} onChange={(event) => updateCombination(combination.id, { name: event.currentTarget.value || "Untitled combination" })} />
              <label className="toggle compact-toggle">
                <input type="checkbox" aria-label={`Enable combination ${combination.name}`} checked={combination.enabled} onChange={(event) => updateCombination(combination.id, { enabled: event.currentTarget.checked })} />
                <span>Enabled</span>
              </label>
              {combination.factors.map((factor) => (
                <SettingNumberField
                  key={factor.caseId}
                  className="combination-factor"
                  label={loadCases.find((loadCase) => loadCase.id === factor.caseId)?.name ?? factor.caseId}
                  value={factor.factor}
                  limits={{}}
                  step={0.1}
                  onCommit={(value) => updateCombination(combination.id, {
                    factors: combination.factors.map((candidate) => candidate.caseId === factor.caseId ? { ...candidate, factor: value ?? candidate.factor } : candidate)
                  })}
                />
              ))}
              <button type="button" className="text-button danger-text load-combination-delete" onClick={() => onChange(loadCases, loadCombinations.filter((candidate) => candidate.id !== combination.id))}>Delete combination</button>
            </div>
          ))}
          <button className="outline-action wide" type="button" disabled={!loadCases.length} onClick={() => onChange(loadCases, [
            ...loadCombinations,
            {
              id: `combination-${crypto.randomUUID()}`,
              name: `Combination ${loadCombinations.length + 1}`,
              enabled: true,
              factors: loadCases.slice(0, 2).map((loadCase) => ({ caseId: loadCase.id, factor: 1 }))
            }
          ])}><Plus size={16} />Add combination</button>
        </>
      )}
    </section>
  );
}

function LoadEditorList({ thermalStudies, editingId, onEditingIdChange, study, displayModel, unitSystem, loadCases, retargetFace, onAssignLoadToCase, onUpdateLoad, onPreviewLoadEdit, onRemoveLoad }: { thermalStudies: readonly Study[]; editingId: string | null; onEditingIdChange: (loadId: string | null) => void; study: Study; displayModel: DisplayModel; unitSystem: UnitSystem; loadCases: LoadCase[]; retargetFace?: DisplayFace | null; onAssignLoadToCase: (loadId: string, caseId: string) => void; onUpdateLoad: (load: Load, targetFace?: DisplayFace) => void; onPreviewLoadEdit: (load: Load | null) => void; onRemoveLoad: (loadId: string) => void }) {
  const loadItemRefs = useRef(new Map<string, HTMLButtonElement>());
  if (!study.loads.length) return null;
  const { terms } = STUDY_TYPES[study.type];
  const loadLabelsById = new Map(createViewerLoadMarkers({ study, displayModel }).map((marker) => [marker.id, loadMarkerOrdinalLabel(marker)]));

  function finishEditing(loadId: string) {
    onEditingIdChange(null);
    focusRowOfClosedForm(() => loadItemRefs.current.get(loadId));
  }

  return (
    <div className="editable-list">
      <h3>{study.loads.length} {study.loads.length === 1 ? terms.load : terms.loads}</h3>
      {study.loads.map((load, index) => {
        const editing = editingId === load.id;
        const definition = LOAD_DEFINITIONS[load.type];
        const supported = isSupportedLoadType(load.type);
        const units = String(load.parameters.units ?? unitsForLoadType(load.type));
        const displayLoad = loadValueForUnits(Number(load.parameters.value ?? 0), units, unitSystem);
        const selection = study.namedSelections.find((candidate) => candidate.id === load.selectionRef);
        const selectedFace = displayModel.faces.find((candidate) => candidate.id === selection?.geometryRefs[0]?.entityId);
        const faces = displayFacesForEntry(study, displayModel, load);
        const fixedPressureDirection = definition.alongFaceNormal && faces.length > 0 && pressureActionOnFaces(load, faces).kind === "traction";
        // Multi-face loads list every face, not only the first (Decision 2).
        const faceNames = entryFaceNames(study, displayModel, load, unitSystem);
        const placement = `${entryNamedSelectionPrefix(study, load)}${faceNames[0]}${additionalFaceCountLabel(faceNames)}`;
        const payloadObject = payloadObjectForLoad(load);
        const payloadMaterial = load.type === "gravity" && typeof load.parameters.payloadMaterialId === "string" ? payloadMaterialForId(load.parameters.payloadMaterialId).name : "";
        // A face force's picked point is only where its arrow is drawn; the solve
        // spreads the total over the face, so it is not described as a point load.
        const pointLabel = payloadObject
          ? ` · ${payloadObject.label}${payloadMaterial ? ` · ${payloadMaterial}` : ""}`
          : definition.controls.includes("remote_point") ? " · via remote point" : "";
        const direction = definition.alongFaceNormal
          ? ` · ${pressureDirectionText(load, faces, displayModel)}`
          : definition.controls.includes("direction") ? ` · ${loadDirectionDescription(load, displayModel, definition.acrossCylinder ? undefined : selectedFace)}` : "";
        const bearingWarning = definition.acrossCylinder ? bearingProblem(faces, storedLoadDirectionVector(load), displayModel.faces) : null;
        const missingFaceCount = restOfHole(definition, study, displayModel, faces).length;
        const equivalentForce = load.type === "gravity" ? ` · ${formatEquivalentForce(equivalentForceForLoad(load), unitSystem)} weight` : "";
        const loadLabel = loadLabelsById.get(load.id) ?? storedEntryLabel(load) ?? `L${index + 1}`;
        const loadCaseId = loadCases.find((loadCase) => loadCase.loadIds.includes(load.id))?.id ?? loadCases[0]?.id ?? "";
        return (
          <EntryRow
            key={load.id}
            name={`${loadLabel} ${definition.noun}${supported && !definition.noun.endsWith("load") ? " load" : ""}`}
            icon={<span className="item-icon load-type-icon"><LoadTypeIcon type={load.type} /></span>}
            mark={<span className="load-mark">{loadLabel}</span>}
            title={supported && definition.quantities.length === 1 ? `${loadTypeLabel(load.type)} · ${formatDisplayNumber(displayLoad.value)} ${displayLoad.units}` : definition.describe(load, { unitSystem, formatNumber: formatDisplayNumber })}
            detail={supported ? `${placement}${pointLabel}${direction}${equivalentForce}` : UNSUPPORTED_ENTRY_NOTE}
            effect={supported ? loadEffect(load, faces, unitSystem, sampleSolidVolumeMm3(displayModel.coreCloudGeometry), displayModel.faces) : null}
            editing={editing}
            triggerRef={(node) => {
              if (node) loadItemRefs.current.set(load.id, node);
              else loadItemRefs.current.delete(load.id);
            }}
            onEdit={supported ? () => onEditingIdChange(load.id) : undefined}
            onRemove={() => onRemoveLoad(load.id)}
            assignment={loadCases.length > 1 && (
              <label className="load-case-assignment">
                <span>Case</span>
                <select value={loadCaseId} onChange={(event) => onAssignLoadToCase(load.id, event.currentTarget.value)}>
                  {loadCases.map((loadCase) => <option key={loadCase.id} value={loadCase.id}>{loadCase.name}</option>)}
                </select>
              </label>
            )}
          >
            <EntryFaceList names={faceNames} note={definition.multiFaceNote?.row} />
            {fixedPressureDirection && !editing ? <p className="entry-warning">This direction is fixed and not square to the face, so the solver applies it as a traction. Edit it to press into the face.</p> : null}
            {bearingWarning && !editing ? <p className="entry-warning">{bearingWarning}</p> : null}
            {missingFaceCount && !editing ? <p className="entry-effect">{restOfHoleText(missingFaceCount)} Edit the load to add {missingFaceCount === 1 ? "it" : "them"}.</p> : null}
            {editing ? (
              <LoadEditForm
                // Undo while the form is open shows what the load is now.
                key={JSON.stringify(load)}
                load={load}
                study={study}
                displayModel={displayModel}
                unitSystem={unitSystem}
                accessibleName={`${loadLabel} load editor`}
                thermalStudies={thermalStudies}
                retargetFace={retargetFace}
                onPreviewChange={onPreviewLoadEdit}
                onCancel={() => finishEditing(load.id)}
                onSave={(nextLoad, targetFace) => {
                  onPreviewLoadEdit(null);
                  onUpdateLoad(nextLoad, targetFace);
                  finishEditing(load.id);
                }}
              />
            ) : null}
          </EntryRow>
        );
      })}
    </div>
  );
}

/** Types an existing load can become where it is: same kind of selection, and no object to pick first. */
function editableLoadTypes(study: Study, load: Load, bodySelected: boolean): SupportedLoadType[] {
  const offered: readonly SupportedLoadType[] = STUDY_TYPES[study.type].loadTypes;
  const types = offered.filter((type) => {
    const { selection, controls } = LOAD_DEFINITIONS[type];
    return type === load.type || (selection === (bodySelected ? "body" : "face") && !controls.includes("payload_object"));
  });
  return isSupportedLoadType(load.type) && !types.includes(load.type) ? [load.type, ...types] : types;
}

export function LoadEditForm({ load, study, thermalStudies = [], displayModel, unitSystem, accessibleName, retargetFace, onSave, onCancel, onPreviewChange }: { load: Load; study: Study; thermalStudies?: readonly Study[]; displayModel: DisplayModel; unitSystem: UnitSystem; accessibleName: string; retargetFace?: DisplayFace | null; onSave: (load: Load, targetFace?: DisplayFace) => void; onCancel: () => void; onPreviewChange: (load: Load | null) => void }) {
  const [type, setType] = useState<LoadType>(load.type);
  const definition = LOAD_DEFINITIONS[type];
  const quantity = definition.quantities[0];
  const directed = definition.controls.includes("direction");
  const alongFaceNormal = definition.alongFaceNormal === true;
  const carriesPayload = definition.controls.includes("payload_object");
  const needsRemotePoint = definition.controls.includes("remote_point");
  const needsOpposingFace = definition.controls.includes("opposing_face");
  const [value, setValue] = useState(() => storedLoadValue(Number(load.parameters.value ?? defaultValueForLoadType(load.type)), load.parameters.units));
  const [extras, setExtras] = useState<LoadExtras>(() => ({ ...defaultLoadExtras(LOAD_DEFINITIONS[load.type]), ...storedLoadExtras(load.parameters) }));
  const selectedRef = study.namedSelections.find((selection) => selection.id === load.selectionRef);
  const selectionIsBody = selectedRef?.entityType === "body";
  const selectedFace = selectedRef?.geometryRefs[0];
  const selectedDisplayFace = displayModel.faces.find((face) => face.id === selectedFace?.entityId);
  // Null keeps what is stored, which may be a direction no choice describes.
  const [chosenDirection, setChosenDirection] = useState<LoadDirectionChoice | null>(null);
  const [payloadMaterialId, setPayloadMaterialId] = useState(String(load.parameters.payloadMaterialId ?? "payload-steel"));
  const [payloadMassMode, setPayloadMassMode] = useState<PayloadMassMode>(load.parameters.payloadMassMode === "manual" ? "manual" : "material");
  const [remotePoint, setRemotePoint] = useState<LoadApplicationPoint>(() => finiteVector3(load.parameters.remotePoint) ?? selectedDisplayFace?.center ?? ORIGIN);
  const secondaryFaceOptions = useMemo(
    () => study.namedSelections.filter((selection) => selection.entityType === "face" && selection.id !== load.selectionRef),
    [load.selectionRef, study.namedSelections]
  );
  const [secondarySelectionRef, setSecondarySelectionRef] = useState(typeof load.parameters.secondarySelectionRef === "string" ? load.parameters.secondarySelectionRef : secondaryFaceOptions[0]?.id ?? "");
  const payloadObject = payloadObjectForLoad(load) ?? null;
  const payloadVolumeM3 = positiveNumber(load.parameters.payloadVolumeM3) ? load.parameters.payloadVolumeM3 : payloadObject?.volumeM3;
  const calculatedPayloadMass = payloadVolumeM3 ? massKgForPayloadMaterial(payloadMaterialId, payloadVolumeM3) : 0;
  const editedValue = carriesPayload && payloadMassMode === "material" && calculatedPayloadMass > 0 ? calculatedPayloadMass : value;
  // Memoized on scalar inputs: a fresh object here would retrigger the preview effect every render and loop with the parent setState.
  const metadata = useMemo<PayloadLoadMetadata>(() => ({
    ...(carriesPayload ? { payloadMaterialId, ...(payloadVolumeM3 ? { payloadVolumeM3 } : {}), payloadMassMode } : {}),
    ...(needsRemotePoint ? { remotePoint } : {}),
    ...(needsOpposingFace ? { secondarySelectionRef } : {})
  }), [carriesPayload, needsOpposingFace, needsRemotePoint, payloadMassMode, payloadMaterialId, payloadVolumeM3, remotePoint, secondarySelectionRef]);
  const move = useEntryMove(retargetFace, [selectedFace?.entityId, ...displayFacesForEntry(study, displayModel, load).map((face) => face.id), ...(needsOpposingFace ? selectionFaceIds(study, secondarySelectionRef) : [])]);
  const canMove = !selectionIsBody && !carriesPayload;
  const targetFace = canMove ? move.target : undefined;
  const directionFace: DisplayFace = useMemo(() => targetFace ?? selectedDisplayFace ?? ({
    id: selectedFace?.entityId ?? "selected-face",
    label: selectedFace?.label ?? "selected face",
    color: "#fff",
    center: [0, 0, 0],
    normal: [0, 1, 0],
    stressValue: 0
  }), [selectedDisplayFace, selectedFace?.entityId, selectedFace?.label, targetFace]);
  // The face whose hole was completed: that choice is not about the hole of another face.
  const [completedFaceId, setCompletedFaceId] = useState<string | null>(null);
  const completesHole = completedFaceId === directionFace.id;
  const { placedLoad, faces, missingFaces } = useMemo(() => {
    const facesOf = ({ selectionRef, selectionRefs }: Load) => targetFace
      ? displayFacesWithFirst(study, displayModel, targetFace, selectionRefs)
      : displayFacesForEntry(study, displayModel, { selectionRef, selectionRefs });
    if (!definition.acrossCylinder) return { placedLoad: load, faces: facesOf(load), missingFaces: [] };
    const onHole = (addedRefs: string[]) => loadOnHoleFaces(load, targetFace !== undefined, addedRefs);
    const missingFaces = restOfHole(definition, study, displayModel, facesOf(onHole([])));
    const placedLoad = onHole(completesHole ? missingFaces.map(({ id }) => id) : []);
    return { placedLoad, faces: facesOf(placedLoad), missingFaces };
  }, [completesHole, definition, displayModel, load, study, targetFace]);
  const directionParameters = useMemo(() => {
    const stored = editedLoadDirection(load, study, displayModel, selectedDisplayFace);
    if (type === load.type && chosenDirection === null && (!targetFace || !stored.followsFace)) {
      const { direction, directionMode } = load.parameters;
      return { direction, ...(directionMode === undefined ? {} : { directionMode }) };
    }
    return directionParametersFor(directionForLoadType(type, chosenDirection ?? stored.choice, directionFace, displayModel), directionFace, displayModel);
  }, [chosenDirection, directionFace, displayModel, load, selectedDisplayFace, study, targetFace, type]);
  const previewLoad = useMemo<Load>(() => ({
    ...placedLoad,
    type,
    parameters: {
      ...(type === load.type ? withoutEditedParameters(load) : parametersForNewLoadType(load.parameters)),
      ...extras,
      value: editedValue,
      units: unitsForLoadType(type),
      ...(directed ? directionParameters : {}),
      ...metadata
    }
  }), [directed, directionParameters, editedValue, extras, load, metadata, placedLoad, type]);
  const pressureAction = alongFaceNormal ? pressureActionOnFaces(previewLoad, faces) : null;
  const shownDirection: LoadDirectionChoice | null = !pressureAction
    // Components show as typed, not at the length they are stored at.
    ? Array.isArray(chosenDirection) ? chosenDirection : choiceForForm(storedLoadDirection(previewLoad, displayModel, definition.acrossCylinder ? undefined : directionFace))
    : pressureAction.kind === "traction" ? null : pressureAction.sense > 0 ? "Opposite normal" : "Normal";
  // Rounded for the fields: storing them would change a load that nobody changed.
  const [openedComponents] = useState(() => Array.isArray(shownDirection) ? String(shownDirection) : null);
  const magnitudeError = loadMagnitudeError(editedValue, type);
  const extrasErrors = loadExtrasErrors(definition, editedValue, extras);
  const directionVector = directed ? storedLoadDirectionVector(previewLoad) : undefined;
  const directionError = directionProblem(definition, shownDirection, directionVector, faces, displayModel.faces);
  const opposingFaceError = needsOpposingFace && (!secondarySelectionRef || secondarySelectionRef === load.selectionRef)
    ? "Choose a different opposing face."
    : null;
  const remotePointError = needsRemotePoint ? remotePointProblem(remotePoint) : null;
  const formError = opposingFaceError ?? remotePointError ?? directionError;
  const saveBlockedBy = magnitudeError ?? Object.values(extrasErrors)[0] ?? formError;

  useEffect(() => {
    onPreviewChange(targetFace && selectionForFace(study, targetFace.id) ? loadMovedToFace(study, previewLoad, targetFace).load : previewLoad);
    return () => onPreviewChange(null);
  }, [onPreviewChange, previewLoad, study, targetFace]);

  function changeOpposingFace(selectionRef: string) {
    // The face selected in the viewer may be the one that was opposing: it was no new place then, so it is none now.
    if (!move.target) move.choose(false);
    setSecondarySelectionRef(selectionRef);
  }

  const save = () => onSave(previewLoad, targetFace);
  const [openedLoad] = useState(previewLoad);
  const form = useEntryForm({ changed: Boolean(targetFace) || !sameEntry(previewLoad, openedLoad), problem: saveBlockedBy, save, close: onCancel });

  return (
    <div className="edit-form" role="group" aria-label={accessibleName} {...form}>
      {isSupportedLoadType(type) && (
        <TypeField
          helpId="loadType"
          label="Load type"
          value={type}
          options={editableLoadTypes(study, load, selectionIsBody)}
          definitions={LOAD_DEFINITIONS}
          onChange={(next) => {
            // A number means nothing in another unit: 500 N is not 500 kPa.
            if (LOAD_DEFINITIONS[next].quantities[0]?.kind !== quantity?.kind) setValue(defaultValueForLoadType(next));
            setExtras(defaultLoadExtras(LOAD_DEFINITIONS[next]));
            setType(next);
          }}
        />
      )}
      {carriesPayload ? (
        <PayloadMassControls
          unitSystem={unitSystem}
          payloadObject={payloadObject}
          payloadMaterialId={payloadMaterialId}
          payloadMassMode={payloadMassMode}
          manualMassKg={value}
          calculatedMassKg={calculatedPayloadMass}
          massKg={editedValue}
          error={magnitudeError}
          onPayloadMaterialChange={setPayloadMaterialId}
          onPayloadMassModeChange={setPayloadMassMode}
          onManualMassChange={setValue}
        />
      ) : quantity ? (
        <LoadQuantityFields definition={definition} value={value} extras={extras} thermalStudies={thermalStudies} unitSystem={unitSystem} error={magnitudeError} extrasErrors={extrasErrors} onValueChange={setValue} onExtrasChange={setExtras} />
      ) : null}
      {directed && <DirectionField faceSides={faceSidesFor(definition)} value={shownDirection} invalid={directionError !== null && !needsOtherFaces(definition, faces)} isAxisUsable={(axis) => !definition.acrossCylinder || axisCrossesFace(axis, directionFace, displayModel)} onChange={(choice) => setChosenDirection(String(choice) === openedComponents ? null : choice)} />}
      {definition.acrossCylinder && <NearestDirectionButton faces={faces} direction={directionVector} displayModel={displayModel} onChange={setChosenDirection} />}
      {pressureAction?.kind === "traction" && (
        <Callout>This pressure keeps the fixed direction {fixedDirectionText(pressureAction.direction, displayModel)}, which is not square to its face. The solver applies it as a traction in that direction. Choose a side above to make it act square to the face.</Callout>
      )}
      <EffectLine text={loadEffect(previewLoad, faces, unitSystem, sampleSolidVolumeMm3(displayModel.coreCloudGeometry), displayModel.faces) ?? pendingLoadEffect(previewLoad, faces)} />
      {needsRemotePoint && <RemotePointField point={remotePoint} displayModel={displayModel} unitSystem={unitSystem} onChange={setRemotePoint} />}
      {needsOpposingFace && <OpposingFaceField value={secondarySelectionRef} options={secondaryFaceOptions} invalid={opposingFaceError !== null} onChange={changeOpposingFace} />}
      {definition.caution && <Callout>{definition.caution}</Callout>}
      <EntryPlacement selection={selectedRef} label={selectedRef ? selectionDisplayName(study, displayModel, selectedRef.id, unitSystem) : undefined} otherPlaces={definition.acrossCylinder ? 0 : load.selectionRefs?.length} move={canMove ? move : null} unitSystem={unitSystem} />
      <RestOfHoleOffer count={missingFaces.length} added={completesHole} onToggle={() => setCompletedFaceId(completesHole ? null : directionFace.id)} />
      {formError && <p className="field-error" role="alert">{formError}</p>}
      <div className="edit-actions">
        <button
          className="primary"
          type="button"
          disabled={Boolean(saveBlockedBy)}
          title={saveBlockedBy ?? undefined}
          onClick={() => !saveBlockedBy && save()}
        >
          Save
        </button>
        <button className="secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Whether a form still holds what it opened with. */
function sameEntry(left: Load | Constraint, right: Load | Constraint): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function choiceForForm(choice: LoadDirectionChoice): LoadDirectionChoice {
  return typeof choice === "string" ? choice : componentsForFields(choice);
}

/** A load's stored direction, and whether that direction moves with the face. */
function editedLoadDirection(load: Load, study: Study, displayModel: DisplayModel, face: DisplayFace | undefined): { choice: LoadDirectionChoice; followsFace: boolean } {
  if (!LOAD_DEFINITIONS[load.type].alongFaceNormal) {
    const choice = storedLoadDirection(load, displayModel, LOAD_DEFINITIONS[load.type].acrossCylinder ? undefined : face);
    return { choice, followsFace: choice === "Normal" || choice === "Opposite normal" };
  }
  const action = pressureActionOnFaces(load, displayFacesForEntry(study, displayModel, load));
  return action.kind === "traction"
    ? { choice: storedLoadDirection(load, displayModel, face), followsFace: false }
    : { choice: action.sense > 0 ? "Opposite normal" : "Normal", followsFace: true };
}

/** What a load asks for besides its magnitude: more quantities, and where temperatures come from. */
type LoadExtras = Pick<PayloadLoadMetadata, "referenceTemperature" | "sourceStudyId">;

function defaultLoadExtras(definition: BoundaryDefinition): LoadExtras {
  return Object.fromEntries(definition.quantities.slice(1).map(({ key, defaultValue }) => [key, defaultValue]));
}

function storedLoadExtras({ referenceTemperature, sourceStudyId }: EntryParameters): LoadExtras {
  return {
    ...(typeof referenceTemperature === "number" ? { referenceTemperature } : {}),
    ...(typeof sourceStudyId === "string" ? { sourceStudyId } : {})
  };
}

/** Optional parameters the form writes again; one it leaves out must not stay behind. */
function withoutEditedParameters({ type, parameters }: Load): EntryParameters {
  const { referenceTemperature: _reference, sourceStudyId: _source, directionMode, ...kept } = parameters;
  return LOAD_DEFINITIONS[type].controls.includes("direction") || directionMode === undefined ? kept : { ...kept, directionMode };
}

function loadExtrasErrors(definition: BoundaryDefinition, value: number, extras: LoadExtras): Record<string, string> {
  return definition.quantities.length > 1 ? parameterErrorsByKey(definition, { value, ...extras }, "load") : {};
}

function thermalStudiesOf(project: Project): Study[] {
  return project.studies.filter((candidate) => STUDY_TYPES[candidate.type].physics === "thermal");
}

function LoadQuantityFields({ definition, value, extras, thermalStudies, unitSystem, error, extrasErrors, onValueChange, onExtrasChange }: {
  definition: BoundaryDefinition;
  value: number;
  extras: LoadExtras;
  thermalStudies: readonly Study[];
  unitSystem: UnitSystem;
  error: string | null;
  extrasErrors: Record<string, string>;
  onValueChange: (value: number) => void;
  onExtrasChange: (extras: LoadExtras) => void;
}) {
  const [magnitude, ...others] = definition.quantities;
  const choosesSource = definition.controls.includes("temperature_source");
  return (
    <>
      {choosesSource && (
        <label className="field">
          Temperature from
          <select
            value={extras.sourceStudyId ?? ""}
            onChange={(event) => {
              const { sourceStudyId: _source, ...rest } = extras;
              // The field is hidden while a study gives the temperatures, so it cannot keep an unreadable value.
              if (!Number.isFinite(value) && magnitude) onValueChange(magnitude.defaultValue);
              onExtrasChange(event.currentTarget.value ? { ...rest, sourceStudyId: event.currentTarget.value } : rest);
            }}
          >
            <option value="">One value for the whole body</option>
            {thermalStudies.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
            {extras.sourceStudyId && !thermalStudies.some((candidate) => candidate.id === extras.sourceStudyId) && <option value={extras.sourceStudyId}>Deleted study</option>}
          </select>
          {!thermalStudies.length && <span className="field-note">Add a thermal study to this project to use the temperatures it finds.</span>}
        </label>
      )}
      {magnitude && !extras.sourceStudyId && (
        <QuantityField label={<HelpLabel helpId="loadMagnitude">{magnitude.label}</HelpLabel>} kind={magnitude.kind} value={value} unitSystem={unitSystem} error={error ?? extrasErrors[magnitude.key]} onChange={onValueChange} />
      )}
      {others.map((quantity) => (
        <QuantityField
          key={quantity.key}
          label={quantity.label}
          kind={quantity.kind}
          value={Number(extras[quantity.key as keyof LoadExtras] ?? quantity.defaultValue)}
          unitSystem={unitSystem}
          error={extrasErrors[quantity.key]}
          onChange={(next) => onExtrasChange({ ...extras, [quantity.key]: next })}
        />
      ))}
    </>
  );
}

/** What survives a change of type: the label and where the arrow is drawn, not another type's own fields. */
function parametersForNewLoadType({ label, applicationPoint }: EntryParameters): EntryParameters {
  return { ...(label === undefined ? {} : { label }), ...(applicationPoint === undefined ? {} : { applicationPoint }) };
}

function positiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function finiteVector3(value: unknown): LoadApplicationPoint | null {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === "number" && Number.isFinite(item))
    ? [value[0], value[1], value[2]]
    : null;
}

function SupportEditorList({ editingId, onEditingIdChange, study, displayModel, unitSystem, retargetFace, onUpdateSupport, onRemoveSupport }: { editingId: string | null; onEditingIdChange: (supportId: string | null) => void; study: Study; displayModel: DisplayModel; unitSystem: UnitSystem; retargetFace?: DisplayFace | null; onUpdateSupport: (support: Constraint, targetFace?: DisplayFace) => void; onRemoveSupport: (supportId: string) => void }) {
  // Mirrors the load rows: closing the form must return focus to the control
  // that opened it, or the form's unmount drops focus to <body>.
  const editButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  if (!study.constraints.length) return null;
  const { terms } = STUDY_TYPES[study.type];
  const labels = supportDisplayLabels(study.constraints);

  function finishEditing(supportId: string) {
    onEditingIdChange(null);
    focusRowOfClosedForm(() => editButtonRefs.current.get(supportId));
  }

  return (
    <div className="editable-list">
      <h3>{study.constraints.length} {study.constraints.length === 1 ? terms.support : terms.supports}</h3>
      {study.constraints.map((support) => {
        const editing = editingId === support.id;
        const supported = isSupportedConstraintType(support.type);
        const displayLabel = labels.get(support.id) ?? support.id;
        // Multi-face supports list every face, not only the first (Decision 2).
        const faceNames = entryFaceNames(study, displayModel, support, unitSystem);
        const faces = displayFacesForEntry(study, displayModel, support);
        return (
          <EntryRow
            key={support.id}
            name={`${displayLabel} ${CONSTRAINT_DEFINITIONS[support.type].noun}`}
            icon={<span className="item-icon"><SupportIcon /></span>}
            mark={displayLabel}
            title={supportDescriptionInGlobalAxes(support, faces, displayModel, unitSystem)}
            detail={supported ? `${entryNamedSelectionPrefix(study, support)}${faceNames[0]}${additionalFaceCountLabel(faceNames)}` : UNSUPPORTED_ENTRY_NOTE}
            effect={supported ? supportEffect(support, faces, displayModel, unitSystem) : null}
            editing={editing}
            triggerRef={(node) => {
              if (node) editButtonRefs.current.set(support.id, node);
              else editButtonRefs.current.delete(support.id);
            }}
            onEdit={supported ? () => onEditingIdChange(support.id) : undefined}
            onRemove={() => onRemoveSupport(support.id)}
          >
            <EntryFaceList names={faceNames} />
            {editing ? (
              <SupportEditForm
                key={JSON.stringify(support)}
                support={support}
                study={study}
                displayModel={displayModel}
                unitSystem={unitSystem}
                retargetFace={retargetFace}
                onCancel={() => finishEditing(support.id)}
                onSave={(nextSupport, targetFace) => {
                  onUpdateSupport(nextSupport, targetFace);
                  finishEditing(support.id);
                }}
              />
            ) : null}
          </EntryRow>
        );
      })}
    </div>
  );
}

function LoadTypeIcon({ type }: { type: LoadType }) {
  const kind = LOAD_DEFINITIONS[type].quantities[0]?.kind;
  if (kind === "pressure") return <Gauge size={16} />;
  if (kind === "mass") return <Weight size={16} />;
  if (kind === "temperature") return <Thermometer size={16} />;
  return <ScanLine size={16} />;
}

export function SupportEditForm({ support, study, displayModel, unitSystem, retargetFace, onSave, onCancel }: { support: Constraint; study: Study; displayModel: DisplayModel; unitSystem: UnitSystem; retargetFace?: DisplayFace | null; onSave: (support: Constraint, targetFace?: DisplayFace) => void; onCancel: () => void }) {
  const offered: readonly SupportedConstraintType[] = STUDY_TYPES[study.type].constraintTypes;
  const [type, setType] = useState<Constraint["type"]>(support.type);
  const [parameters, setParameters] = useState<EntryParameters>(() => ({ ...CONSTRAINT_DEFINITIONS[support.type].defaultParameters(), ...support.parameters }));
  const definition = CONSTRAINT_DEFINITIONS[type];
  const selectedRef = study.namedSelections.find((selection) => selection.id === support.selectionRef);
  const move = useEntryMove(retargetFace, displayFacesForEntry(study, displayModel, support).map((face) => face.id));
  const targetFace = move.target;
  const faces = targetFace
    ? displayFacesWithFirst(study, displayModel, targetFace, support.selectionRefs)
    : displayFacesForEntry(study, displayModel, support);
  const faceError = type === "symmetry" ? symmetryError(symmetryCheckForFaces(facesInGlobalAxes(faces, displayModel))) : null;
  const parameterErrors = parameterErrorsByKey(definition, parameters, supportDisplayLabels(study.constraints).get(support.id) ?? "");
  const formError = faceError ?? otherParameterError(definition, parameterErrors);
  const error = formError ?? Object.values(parameterErrors)[0];
  function savedParameters(): EntryParameters {
    // Holding all three components stores no list, exactly like a pre-R1.4 support.
    return type === "fixed" && Array.isArray(parameters.components)
      ? fixedSupportParameters(parameters, parameters.components as SupportComponent[])
      : parameters;
  }
  function changeType(next: SupportedConstraintType) {
    setType(next);
    const { label } = support.parameters;
    setParameters(next === support.type
      ? { ...CONSTRAINT_DEFINITIONS[next].defaultParameters(), ...support.parameters }
      : { ...(label === undefined ? {} : { label }), ...CONSTRAINT_DEFINITIONS[next].defaultParameters() });
  }
  const editedSupport: Constraint = { ...support, type, parameters: savedParameters() };
  const save = () => onSave(editedSupport, targetFace);
  const [openedSupport] = useState(editedSupport);
  const form = useEntryForm({ changed: Boolean(targetFace) || !sameEntry(editedSupport, openedSupport), problem: error, save, close: onCancel });
  return (
    <div className="edit-form" {...form}>
      {isSupportedConstraintType(type) && isSupportedConstraintType(support.type) && (
        <>
          <TypeField helpId="supportType" label={supportTypeLabel(study)} value={type} options={offered.includes(support.type) ? offered : [support.type, ...offered]} definitions={CONSTRAINT_DEFINITIONS} onChange={changeType} />
          <SupportParameterFields key={type} type={type} parameters={parameters} displayModel={displayModel} unitSystem={unitSystem} errors={parameterErrors} modal={study.type === "modal_analysis"} onChange={setParameters} />
          <EffectLine text={supportEffect({ type, parameters }, faces, displayModel, unitSystem) ?? pendingSupportEffect(type, faces)} />
        </>
      )}
      <EntryPlacement selection={selectedRef} label={selectedRef ? selectionDisplayName(study, displayModel, selectedRef.id, unitSystem) : undefined} otherPlaces={support.selectionRefs?.length} move={move} unitSystem={unitSystem} />
      {formError && <p className="field-error" role="alert">{formError}</p>}
      <div className="edit-actions">
        <button className="primary" type="button" disabled={Boolean(error)} title={error ?? undefined} onClick={() => !error && save()}>Save</button>
        <button className="secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
