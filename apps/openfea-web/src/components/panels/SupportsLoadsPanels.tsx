/* The Supports and Loads steps. Types, labels, help text, quantities and units come
   from the study, constraint and load registries in @openfea/study-core.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { useEffect, useId, useMemo, useReducer, useRef, useState, type ReactNode } from "react";

import { Gauge, Plus, ScanLine, Thermometer, Weight, X } from "lucide-react";

import { massKgForPayloadMaterial, payloadMaterialForId, payloadMaterials, type PayloadMaterialCategory } from "@openfea/materials";

import { assertNever, isSupportedConstraintType, isSupportedLoadType, SUPPORT_COMPONENTS, type Constraint, type DisplayFace, type DisplayModel, type Load, type LoadCase, type LoadCombination, type Project, type Study, type SupportComponent, type SupportedConstraintType, type SupportedLoadType } from "@openfea/schema";
import { CONSTRAINT_DEFINITIONS, LOAD_DEFINITIONS, parameterProblems, selectionRefsFor, STUDY_TYPES, type BoundaryControl, type BoundaryDefinition } from "@openfea/study-core";

import { createViewerLoadMarkers, directionLabelForLoad, directionLabelForVector, directionVectorForLabel, equivalentForceForLoad, LOAD_DIRECTION_LABELS, loadMagnitudeError, loadMarkerOrdinalLabel, payloadObjectForLoad, unitsForLoadType, type LoadApplicationPoint, type LoadDirectionLabel, type LoadType, type PayloadLoadMetadata, type PayloadMassMode } from "../../loadPreview";
import { type PayloadObjectSelection } from "../../workspaceViewTypes";

import { supportBlocking } from "../../supportEntries";
import { nextSupportLabel, storedEntryLabel, supportDisplayLabels } from "../../supportLabels";
import { displayFacesForEntry, ELASTIC_SUPPORT_DEVELOPMENT_NOTE, fixedSupportParameters, isPartialFixedSupport, SUPPORT_COMPONENT_DEVELOPMENT_NOTE, supportDescription, symmetryCheckForFaces, SYMMETRY_MODAL_NOTE, SYMMETRY_SUPPORT_TOLERANCE_NOTE, type SymmetryFaceCheck } from "../../supportDescriptions";

import { formatDensity, formatMass, formatVolume, lengthForUnits, loadValueForUnits, storedLoadValue, type UnitSystem } from "../../unitDisplay";
import { stepFaceLabelForUnits } from "../../stepFaceLabels";
import { handleRadioGroupKeyDown, radioTabIndex } from "../radioGroupKeyboard";

import type { RightPanelProps } from "./RightPanelProps";
import { WorkingSelectionBar } from "./NamedSelectionsDialog";
import { isManagedNamedSelection, selectionFaceIds } from "../../namedSelections";
import { QuantityField } from "./QuantityField";
import { noopDraftPayloadPreviewChange } from "./RightPanelProps";
import { Panel, sameLoadDirection, structuralLoadCasesForPanel } from "./PanelChrome";
import { Callout, Collapsible, HelpLabel, Info, PlacementReadout, SectionTitle, SupportIcon, defaultValueForLoadType, directionOptionLabel, directionPhrase, formatEquivalentForce, formatNumber, loadTypeLabel, selectionForFace } from "./PanelChrome";

type EntryParameters = Record<string, unknown>;

export function SupportsPanel({ project, displayModel, selectedFace, study, draftSupportTemperature, onDraftSupportTemperatureChange, onAddSupport, onUpdateSupport, onRemoveSupport, additionalSelectionRefs, onToggleAdditionalSelectionRef, namedSelectionManager }: RightPanelProps) {
  const unitSystem = project.unitSystem;
  const { constraintTypes, terms, physics } = STUDY_TYPES[study.type];
  const [editingId, setEditingId] = useState<string | null>(null);
  const [chosenType, setChosenType] = useState<SupportedConstraintType | null>(null);
  const type = chosenType && constraintTypes.includes(chosenType) ? chosenType : constraintTypes[0];
  // One draft per type, so trying another type does not lose what was typed.
  const [drafts, setDrafts] = useState<Partial<Record<SupportedConstraintType, EntryParameters>>>({});
  // Multi-face BCs (Decision 2): the viewer pick seeds the first face;
  // additional faces toggle on from the selection list below. The checklist
  // clears once a support is added, so the next Add starts from one face.
  const [extraSelectionRefs, toggleExtraRef] = useAdditionalFaces(study.constraints.length, additionalSelectionRefs, onToggleAdditionalSelectionRef);
  const list = (
    <SupportEditorList editingId={editingId} onEditingIdChange={setEditingId} study={study} displayModel={displayModel} unitSystem={unitSystem} retargetFace={selectedFace} onUpdateSupport={onUpdateSupport} onRemoveSupport={onRemoveSupport} />
  );
  if (!type) return <UnsupportedStudyPanel study={study} step="supports">{list}</UnsupportedStudyPanel>;

  const definition = CONSTRAINT_DEFINITIONS[type];
  // The draft temperature lives in the workspace so a viewer pick uses the
  // typed value too (2026-09 review D12).
  const parameters: EntryParameters = {
    ...definition.defaultParameters(),
    ...drafts[type],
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
  // The panel button used to stack a second support on a face that already
  // had one; the viewer-click path already refused that (2026-09 review D2).
  const existingOnSelection = selectedFromViewport ? supportBlocking(study.constraints, selectedFromViewport.id, { ...parameters, type }) : undefined;
  const duplicateSupportError = existingOnSelection
    ? `A ${terms.support} already exists on ${selectedFromViewport?.name ?? "this face"}. Edit or remove it above.`
    : null;
  // A symmetry face is pre-checked on the display normal; the solve repeats
  // the check on the solver mesh, which is authoritative.
  const symmetryCheck = type === "symmetry" && selectedFace
    ? symmetryCheckForFaces([selectedFace, ...displayFacesForEntry(study, displayModel, { selectionRef: "", selectionRefs: extraRefsForAdd })])
    : undefined;
  const faceError = duplicateSupportError ?? symmetryError(symmetryCheck);
  const parameterError = parameterProblems(definition, parameters)[0]?.message(nextSupportLabel(study.constraints, type));
  const addDisabled = !selectedFromViewport || Boolean(faceError) || Boolean(parameterError);
  return (
    <Panel
      title={terms.supportsTitle}
      step="supports"
      helper={physics === "thermal"
        ? "Keep faces at a set temperature. A steady study needs at least one."
        : "Hold the part where it is fixed or guided. Choose a type, then select a face."}
      study={study}
    >
      {list}
      <div hidden={editingId !== null}>
        <SectionTitle>Add a {terms.support}</SectionTitle>
        <TypeField helpId="supportType" label={supportTypeLabel(study)} value={type} options={constraintTypes} definitions={CONSTRAINT_DEFINITIONS} onChange={setChosenType} />
        <PlacementReadout selectedRef={selectedFromViewport} label={selectedFromViewport ? selectionDisplayName(study, displayModel, selectedFromViewport.id, unitSystem) : undefined} fallbackLabel={selectedFace ? stepFaceLabelForUnits(selectedFace.label, selectedFace.area, unitSystem) : undefined} helpId="supportPlacement" />
        {namedSelectionManager && definition.multiFace ? <WorkingSelectionBar study={study} manager={namedSelectionManager} /> : null}
        <SupportParameterFields key={type} type={type} parameters={parameters} unitSystem={unitSystem} symmetryCheck={symmetryCheck} modal={study.type === "modal_analysis"} onChange={changeParameters} />
        {faceOptions.length > 0 && (
          <AdditionalFacesPicker
            options={faceOptions.map((selection) => ({ id: selection.id, name: selectionDisplayName(study, displayModel, selection.id, unitSystem) }))}
            selectedRefs={extraSelectionRefs}
            onToggle={toggleExtraRef}
          />
        )}
        {(faceError ?? parameterError) && <p className="field-error" role="alert">{faceError ?? parameterError}</p>}
        <button
          className="outline-action wide"
          disabled={addDisabled}
          title={faceError ?? parameterError ?? undefined}
          onClick={() => {
            if (!selectedFromViewport || addDisabled) return;
            const { units: _units, ...values } = parameters;
            onAddSupport(selectedFromViewport.id, { ...values, type }, extraRefsForAdd.length ? { selectionRefs: extraRefsForAdd } : undefined);
          }}
        ><Plus size={18} />Add {definition.noun}{faceCount > 1 ? ` (${faceCount} faces)` : ""}</button>
      </div>
      {(type === "symmetry" || isPartialFixedSupport({ type, parameters }) || study.constraints.some((support) => support.type === "symmetry" || isPartialFixedSupport(support))) && (
        <p className="field-note">{SUPPORT_COMPONENT_DEVELOPMENT_NOTE}</p>
      )}
      {(type === "elastic_support" || study.constraints.some((support) => support.type === "elastic_support")) && (
        <p className="field-note">{ELASTIC_SUPPORT_DEVELOPMENT_NOTE}</p>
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
    <Panel title={step === "supports" ? terms.supportsTitle : terms.loadsTitle} step={step} helper={description} study={study}>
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

/** The fields of one support type, shared by the add and edit forms. */
function SupportParameterFields({ type, parameters, unitSystem, symmetryCheck, modal, onChange }: {
  type: SupportedConstraintType;
  parameters: EntryParameters;
  unitSystem: UnitSystem;
  symmetryCheck?: SymmetryFaceCheck;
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
          onChange={(value) => onChange({ ...parameters, [quantity.key]: value })}
        />
      ))}
      {definition.controls.map((control) => <SupportControl key={control} control={control} parameters={parameters} onChange={onChange} />)}
      {definition.caution && <p className="field-note">{definition.caution}</p>}
      {type === "symmetry" && (
        <p className="field-note">
          {symmetryCheck?.ok ? `Holds ${symmetryCheck.component.toUpperCase()}, the face normal. ` : ""}{SYMMETRY_SUPPORT_TOLERANCE_NOTE}{modal ? ` ${SYMMETRY_MODAL_NOTE}` : ""}
        </p>
      )}
    </>
  );
}

function SupportControl({ control, parameters, onChange }: { control: BoundaryControl; parameters: EntryParameters; onChange: (parameters: EntryParameters) => void }) {
  switch (control) {
    case "held_components":
      // Absent components hold all three; an empty list is a choice still to be made.
      return (
        <FixedComponentsField
          components={Array.isArray(parameters.components) ? parameters.components as SupportComponent[] : SUPPORT_COMPONENTS}
          onChange={(components) => onChange({ ...parameters, components })}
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
  return (
    <Collapsible title="Additional faces" subtitle={selectedCount ? `${selectedCount} selected` : "Optional"} defaultOpen={selectedCount > 0}>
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
 * The faces offered as "Additional faces": the automatic per-face selections.
 * Managed named selections are reused whole through the manager, not ticked
 * here face by face.
 */
function additionalFaceOptions(study: Study) {
  return study.namedSelections.filter((selection) => selection.entityType === "face" && !isManagedNamedSelection(selection));
}

/** One selection's display name: its face label, with a STEP area suffix in project units. */
function selectionDisplayName(study: Study, displayModel: DisplayModel, selectionRef: string, unitSystem: UnitSystem): string {
  const selection = study.namedSelections.find((candidate) => candidate.id === selectionRef);
  if (!selection) return "selected face";
  if (isManagedNamedSelection(selection)) {
    const count = selectionFaceIds(study, selection.id).length;
    return `${selection.name} (${count} face${count === 1 ? "" : "s"})`;
  }
  const geometryRef = selection.geometryRefs[0];
  const label = geometryRef?.label ?? selection.name;
  const face = geometryRef?.entityType === "face" ? displayModel.faces.find((candidate) => candidate.id === geometryRef.entityId) : undefined;
  return stepFaceLabelForUnits(label, face?.area, unitSystem);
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

/** The load this panel just added, and the draft that added it. */
export type JustAddedLoad = { loadId: string; draftKey: string } | null;

/**
 * Tracks the load an Add just created. A single new load id marks it; any
 * change of the draft (face, type, magnitude, direction) forgets it, so a draft
 * that later returns to an existing load is refused as a duplicate again.
 */
export function justAddedLoadAfterChange(previousIds: readonly string[], nextIds: readonly string[], draftKey: string, current: JustAddedLoad): JustAddedLoad {
  const added = nextIds.filter((id) => !previousIds.includes(id));
  if (nextIds.length > previousIds.length && added.length === 1) return { loadId: added[0]!, draftKey };
  if (current && (current.draftKey !== draftKey || !nextIds.includes(current.loadId))) return null;
  return current;
}

export function duplicateLoadFeedback(duplicateLoadId: string | undefined, justAdded: JustAddedLoad, draftKey: string): "duplicate" | "just_added" | null {
  if (!duplicateLoadId) return null;
  return justAdded?.loadId === duplicateLoadId && justAdded.draftKey === draftKey ? "just_added" : "duplicate";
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
 * The direction the user chose for a load: its stored directionMode when that
 * still matches the stored vector, else the label derived from the vector
 * (legacy loads carry no mode). Deriving alone named an Add made with
 * "Along axis -Z" as "into the face" whenever -Z was also the face's inward
 * normal, contradicting the form that created it.
 */
export function storedLoadDirectionLabel(load: Load, displayModel: DisplayModel, face?: DisplayFace): LoadDirectionLabel {
  const mode = load.parameters.directionMode;
  const vector = load.parameters.direction;
  const derived = directionLabelForLoad(load, displayModel, face);
  if (!isLoadDirectionLabel(mode)) return derived;
  if (!Array.isArray(vector) || vector.length !== 3 || !vector.every((component) => typeof component === "number")) return mode;
  if ((mode === "Normal" || mode === "Opposite normal") && !face) return mode;
  const expectedFace: DisplayFace = face ?? { id: "direction-check", label: "", color: "#fff", center: [0, 0, 0], normal: [0, 0, 1], stressValue: 0 };
  return sameDirection(directionVectorForLabel(mode, expectedFace, displayModel), vector as number[]) ? mode : derived;
}

/**
 * Row text for a load's direction, led by the chosen label. When the vector is
 * both a global axis and the face's normal (or its opposite) the other reading
 * follows in brackets, so "along global -Z" and "into the face" never disagree.
 */
export function loadDirectionDescription(load: Load, displayModel: DisplayModel, face?: DisplayFace): string {
  const primary = storedLoadDirectionLabel(load, displayModel, face);
  const faceRelative = face ? directionLabelForVector(load.parameters.direction, displayModel, face) : undefined;
  const axis = directionLabelForVector(load.parameters.direction, displayModel);
  const alternative = AXIS_DIRECTION_LABELS.includes(primary)
    ? faceRelative === "Normal" || faceRelative === "Opposite normal" ? faceRelative : undefined
    : AXIS_DIRECTION_LABELS.includes(axis) ? axis : undefined;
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
function EntryRow({ name, icon, title, detail, editing, triggerRef, onEdit, onRemove, assignment, children }: {
  name: string;
  icon: ReactNode;
  title: string;
  detail: string;
  editing: boolean;
  triggerRef: (node: HTMLButtonElement | null) => void;
  onEdit?: () => void;
  onRemove: () => void;
  assignment?: ReactNode;
  children?: ReactNode;
}) {
  const summary = <>{icon}<strong>{title}</strong><small>{detail}</small></>;
  return (
    <div className="editable-item load-item">
      <div className="editable-summary">
        {onEdit
          ? <button className="editable-summary-trigger" type="button" ref={triggerRef} aria-label={`Edit ${name}`} aria-expanded={editing} disabled={editing} onClick={onEdit}>{summary}</button>
          : summary}
        {assignment}
        <button className="remove-glyph" type="button" aria-label={`Remove ${name}`} onClick={onRemove}><X size={16} /></button>
      </div>
      {children}
    </div>
  );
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
  namedSelectionManager
}: RightPanelProps) {
  const unitSystem = project.unitSystem;
  const { loadTypes, terms, physics } = STUDY_TYPES[study.type];
  const offeredTypes: readonly SupportedLoadType[] = loadTypes;
  const [editingLoadId, setEditingLoadId] = useState<string | null>(null);
  const loadType = offeredTypes.find((type) => type === draftLoadType) ?? offeredTypes[0];
  const definition = LOAD_DEFINITIONS[loadType ?? "unsupported"];
  const quantity = definition.quantities[0];
  const directed = definition.controls.includes("direction");
  const carriesPayload = definition.controls.includes("payload_object");
  const needsRemotePoint = definition.controls.includes("remote_point");
  const needsOpposingFace = definition.controls.includes("opposing_face");
  const actsOnBody = definition.selection === "body";
  const selectedFromViewport = selectedFace ? selectionForFace(study, selectedFace.id) : undefined;
  const bodySelection = study.namedSelections.find((selection) => selection.entityType === "body");
  const placementSelection = carriesPayload ? undefined : actsOnBody ? bodySelection : selectedFromViewport;
  const units = unitsForLoadType(loadType ?? "unsupported");
  const [payloadMaterialId, setPayloadMaterialId] = useState("payload-steel");
  const [payloadMassMode, setPayloadMassMode] = useState<PayloadMassMode>("material");
  const [remotePoint, setRemotePoint] = useState<LoadApplicationPoint>(() => selectedLoadPoint ?? selectedFace?.center ?? [0, 0, 0]);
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
  const draftMagnitudeError = loadMagnitudeError(effectiveDraftValue, loadType ?? "unsupported") ?? loadExtrasError(definition, effectiveDraftValue, extras);
  const hasDraftPlacement = carriesPayload
    ? Boolean(selectedPayloadObject) && canAddPayloadMass
    : actsOnBody ? Boolean(bodySelection) : Boolean(selectedFace) && (!needsOpposingFace || Boolean(secondarySelectionRef));
  // A second click on Add stacked an identical load on the same face and
  // silently doubled the applied force (2026-09 review D2). Refuse the exact
  // duplicate and point at the edit form instead.
  const duplicateLoad = placementSelection
    ? study.loads.find((load) => load.selectionRef === placementSelection.id && load.type === loadType
        && (!directed || !selectedFace || sameLoadDirection(load.parameters.direction, directionVectorForLabel(draftLoadDirection, selectedFace, displayModel)))
        && Number(load.parameters.value) === effectiveDraftValue)
    : undefined;
  // Right after a successful Add the face is still selected and the draft
  // still matches, so the guard above would flag the load just created as a
  // duplicate. Say it was added instead; the guard (and the disabled Add) stay,
  // and the red error returns once the draft changes and comes back to it.
  const draftKey = [placementSelection?.id ?? "", loadType, effectiveDraftValue, draftLoadDirection].join("|");
  // Updated during render (not in an effect) so the red error never flashes
  // for one frame between the Add and the bookkeeping.
  const loadIds = study.loads.map((load) => load.id);
  const [loadTracking, setLoadTracking] = useState<{ ids: string[]; draftKey: string; justAdded: JustAddedLoad }>(() => ({ ids: loadIds, draftKey, justAdded: null }));
  if (loadTracking.draftKey !== draftKey || loadTracking.ids.join("\n") !== loadIds.join("\n")) {
    setLoadTracking({ ids: loadIds, draftKey, justAdded: justAddedLoadAfterChange(loadTracking.ids, loadIds, draftKey, loadTracking.justAdded) });
  }
  const duplicateFeedback = duplicateLoadFeedback(duplicateLoad?.id, justAddedLoadAfterChange(loadTracking.ids, loadIds, draftKey, loadTracking.justAdded), draftKey);
  const duplicateLoadError = duplicateFeedback === "duplicate"
    ? `A ${definition.noun} of ${formatNumber(displayDraftLoad.value)} ${displayDraftLoad.units} is already applied to ${placementSelection?.name ?? "this face"}. Edit it to change the magnitude.`
    : null;
  const justAddedNotice = duplicateFeedback === "just_added"
    ? `Added to ${placementSelection ? selectionDisplayName(study, displayModel, placementSelection.id, unitSystem) : "this face"}. Pick another face, or change the magnitude${directed ? " or direction" : ""}, to add another load.`
    : null;
  const draftAddError = draftMagnitudeError ?? duplicateLoadError;
  const canAddDraftLoad = hasDraftPlacement && !draftAddError && !justAddedNotice;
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
  }, [draftLoadType, loadType, onDraftLoadTypeChange, onDraftLoadValueChange]);
  useEffect(() => {
    onDraftPayloadPreviewChange(
      carriesPayload
        ? { value: effectiveDraftValue, metadata: payloadMetadata }
        : null
    );
  }, [carriesPayload, effectiveDraftValue, onDraftPayloadPreviewChange, payloadMassMode, payloadMaterialId, payloadVolumeM3]);
  useEffect(() => {
    if (needsRemotePoint && selectedLoadPoint) setRemotePoint(selectedLoadPoint);
  }, [needsRemotePoint, selectedLoadPoint]);
  useEffect(() => {
    if (!secondaryFaceOptions.some((selection) => selection.id === secondarySelectionRef)) {
      setSecondarySelectionRef(secondaryFaceOptions[0]?.id ?? "");
    }
  }, [secondaryFaceOptions, secondarySelectionRef]);
  const structuralStudy = study.type === "static_stress" || study.type === "dynamic_structural" ? study : null;
  const loadCases = structuralStudy ? structuralLoadCasesForPanel(structuralStudy) : [];
  const loadCombinations = study.type === "static_stress" ? study.loadCombinations ?? [] : [];
  function assignLoadToCase(loadId: string, caseId: string) {
    if (!onLoadCasesChange) return;
    onLoadCasesChange(loadCases.map((loadCase) => ({
      ...loadCase,
      loadIds: loadCase.id === caseId
        ? [...loadCase.loadIds.filter((id) => id !== loadId), loadId]
        : loadCase.loadIds.filter((id) => id !== loadId)
    })), loadCombinations);
  }
  const list = (
    <LoadEditorList thermalStudies={thermalStudies} editingId={editingLoadId} onEditingIdChange={setEditingLoadId} study={study} displayModel={displayModel} unitSystem={unitSystem} loadCases={loadCases} retargetFace={selectedFace} onAssignLoadToCase={assignLoadToCase} onUpdateLoad={onUpdateLoad} onPreviewLoadEdit={onPreviewLoadEdit} onRemoveLoad={onRemoveLoad} />
  );
  if (!loadType) return <UnsupportedStudyPanel study={study} step="loads">{list}</UnsupportedStudyPanel>;
  const placementHelp = carriesPayload
    ? "Choose the object the part carries, then add its weight as a load."
    : actsOnBody ? "This load acts on the whole body." : `Select a face on the model, then add the ${terms.load}.`;
  return (
    <Panel title={terms.loadsTitle} step="loads" helper={`${physics === "thermal" ? "Heat going in or out of the part." : "What pushes, pulls or weighs on the part."} ${placementHelp}`} study={study}>
      {list}
      <div hidden={editingLoadId !== null}>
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
          onPayloadMaterialChange={setPayloadMaterialId}
          onPayloadMassModeChange={setPayloadMassMode}
          onManualMassChange={onDraftLoadValueChange}
        />
      ) : quantity ? (
        <LoadQuantityFields definition={definition} value={effectiveDraftValue} extras={extras} thermalStudies={thermalStudies} unitSystem={unitSystem} onValueChange={onDraftLoadValueChange} onExtrasChange={(next) => setExtraDrafts((current) => ({ ...current, [loadType]: next }))} />
      ) : null}
      {needsRemotePoint && <RemotePointField point={remotePoint} unitSystem={unitSystem} onChange={setRemotePoint} />}
      {needsOpposingFace && <OpposingFaceField value={secondarySelectionRef} options={secondaryFaceOptions} onChange={setSecondarySelectionRef} />}
      {definition.caution && <Callout>{definition.caution}</Callout>}
      {directed && <DirectionChoice value={draftLoadDirection} onChange={onDraftLoadDirectionChange} />}
      {faceOptions.length > 0 && (
        <AdditionalFacesPicker
          options={faceOptions.map((selection) => ({ id: selection.id, name: selectionDisplayName(study, displayModel, selection.id, unitSystem) }))}
          selectedRefs={extraLoadRefs}
          note={draftMultiFaceNote}
          onToggle={toggleExtraLoadRef}
        />
      )}
      {hasDraftPlacement && draftAddError && <p className="field-error" role="alert">{draftAddError}</p>}
      {hasDraftPlacement && !draftAddError && justAddedNotice && <p className="panel-copy" role="status">{justAddedNotice}</p>}
      <button className="outline-action wide" disabled={!canAddDraftLoad} title={draftAddError ?? justAddedNotice ?? undefined} onClick={() => canAddDraftLoad && onAddLoad(
        loadType,
        effectiveDraftValue,
        placementSelection?.id,
        draftLoadDirection,
        {
          ...payloadMetadata,
          ...extras,
          ...(needsRemotePoint ? { remotePoint } : {}),
          ...(needsOpposingFace ? { secondarySelectionRef } : {}),
          ...(extraLoadRefsForAdd.length ? { selectionRefs: extraLoadRefsForAdd } : {})
        }
      )}>{/* selectionRefs travel in payloadMetadata and are split out by the workspace handler. */}<Plus size={18} />Add {carriesPayload ? definition.noun : terms.load}{extraLoadRefsForAdd.length ? ` (${extraLoadRefsForAdd.length + 1} faces)` : ""}</button>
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

/**
 * The remote point lives in the viewer's display frame (a viewport pick or a
 * face centre). The adapter maps it onto the solver mesh by the part's extents,
 * so it is not a physical length and is labelled by frame rather than mm/in.
 */
const REMOTE_POINT_UNIT_LABEL = "viewer frame";

function remotePointFrameNote(unitSystem: UnitSystem): string {
  return `Viewer-frame coordinates, as picked on the model; they are mapped onto the part for the solve and are not ${lengthForUnits(1, "mm", unitSystem).units} values.`;
}

function RemotePointField({ point, unitSystem, onChange }: { point: LoadApplicationPoint; unitSystem: UnitSystem; onChange: (point: LoadApplicationPoint) => void }) {
  return (
    <fieldset className="field">
      <legend>Remote point coordinates ({REMOTE_POINT_UNIT_LABEL})</legend>
      <div className="vector-inputs">
        {(["X", "Y", "Z"] as const).map((axis, index) => (
          <label key={axis}>{axis}<input type="number" aria-label={`Remote point ${axis} (${REMOTE_POINT_UNIT_LABEL})`} value={point[index]} onChange={(event) => {
            const next = [...point] as LoadApplicationPoint;
            next[index] = Number(event.currentTarget.value);
            onChange(next);
          }} /></label>
        ))}
      </div>
      <small>{remotePointFrameNote(unitSystem)}</small>
    </fieldset>
  );
}

function OpposingFaceField({ value, options, onChange }: { value: string; options: Study["namedSelections"]; onChange: (selectionRef: string) => void }) {
  return (
    <label className="field">Opposing face
      <select value={value} onChange={(event) => onChange(event.currentTarget.value)}>
        <option value="">Choose a different face</option>
        {options.map((selection) => <option key={selection.id} value={selection.id}>{selection.name}</option>)}
      </select>
    </label>
  );
}

const AXIS_DIRECTIONS = LOAD_DIRECTION_LABELS.filter((label) => label !== "Normal" && label !== "Opposite normal");

/**
 * Direction as three plain choices. These are display labels only: the stored
 * directionMode values ("Opposite normal", "Normal", ±X/±Y/±Z) and the vectors
 * directionVectorForLabel builds from them are unchanged. "Normal" is the face's
 * outward normal, so "Opposite normal" is the one that pushes into the face.
 */
function DirectionChoice({ value, onChange }: { value: LoadDirectionLabel; onChange: (direction: LoadDirectionLabel) => void }) {
  const mode = value === "Opposite normal" ? "into" : value === "Normal" ? "out" : "axis";
  const choices = [
    { id: "into", label: "Into face", title: "Pushes into the selected face (opposite its outward normal)", direction: "Opposite normal" as const },
    { id: "out", label: "Out of face", title: "Pulls away from the selected face (along its outward normal)", direction: "Normal" as const },
    { id: "axis", label: "Along axis", title: "Acts along a global axis", direction: (AXIS_DIRECTIONS as readonly LoadDirectionLabel[]).includes(value) ? value : "-Z" as const }
  ];
  return (
    <div className="field direction-field">
      <HelpLabel helpId="loadDirection">Direction</HelpLabel>
      <div className="segmented direction-choice" role="radiogroup" aria-label="Direction" onKeyDown={handleRadioGroupKeyDown}>
        {choices.map((choice) => (
          <button
            key={choice.id}
            type="button"
            role="radio"
            aria-checked={mode === choice.id}
            tabIndex={radioTabIndex(mode === choice.id)}
            className={mode === choice.id ? "active" : ""}
            title={choice.title}
            onClick={() => { if (mode !== choice.id) onChange(choice.direction); }}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {mode === "axis" ? (
        <select aria-label="Axis direction" value={value} onChange={(event) => onChange(event.currentTarget.value as LoadDirectionLabel)}>
          {AXIS_DIRECTIONS.map((option) => <option key={option} value={option}>{directionOptionLabel(option)}</option>)}
        </select>
      ) : null}
    </div>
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
      {payloadMassMode === "manual" && <QuantityField label={<HelpLabel helpId="loadMagnitude">Payload mass</HelpLabel>} kind="mass" value={manualMassKg} unitSystem={unitSystem} onChange={onManualMassChange} />}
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
                <label className="combination-factor" key={factor.caseId}>
                  <span>{loadCases.find((loadCase) => loadCase.id === factor.caseId)?.name ?? factor.caseId}</span>
                  <input
                    type="number"
                    step="0.1"
                    value={factor.factor}
                    onChange={(event) => updateCombination(combination.id, {
                      factors: combination.factors.map((candidate) => candidate.caseId === factor.caseId
                        ? { ...candidate, factor: Number.isFinite(Number(event.currentTarget.value)) ? Number(event.currentTarget.value) : 0 }
                        : candidate)
                    })}
                  />
                </label>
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
    window.requestAnimationFrame(() => loadItemRefs.current.get(loadId)?.focus());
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
        const direction = definition.controls.includes("direction") ? ` · ${loadDirectionDescription(load, displayModel, selectedFace)}` : "";
        const equivalentForce = load.type === "gravity" ? ` · ${formatEquivalentForce(equivalentForceForLoad(load), unitSystem)} weight` : "";
        const loadLabel = loadLabelsById.get(load.id) ?? storedEntryLabel(load) ?? `L${index + 1}`;
        const loadCaseId = loadCases.find((loadCase) => loadCase.loadIds.includes(load.id))?.id ?? loadCases[0]?.id ?? "";
        return (
          <EntryRow
            key={load.id}
            name={`${loadLabel} ${definition.noun}${supported ? " load" : ""}`}
            icon={<span className={`item-icon load-type-icon ${load.type}`}><LoadTypeIcon type={load.type} /></span>}
            title={`${loadLabel} · ${supported && definition.quantities.length === 1 ? `${loadTypeLabel(load.type)} · ${formatNumber(displayLoad.value)} ${displayLoad.units}` : definition.describe(load, { unitSystem, formatNumber })}`}
            detail={supported ? `${placement}${pointLabel}${direction}${equivalentForce}` : UNSUPPORTED_ENTRY_NOTE}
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
            {editing ? (
              <LoadEditForm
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
  const carriesPayload = definition.controls.includes("payload_object");
  const needsRemotePoint = definition.controls.includes("remote_point");
  const needsOpposingFace = definition.controls.includes("opposing_face");
  // Re-targeting (2026-09 review D3): a face picked while editing can become
  // the new target; the direction preview follows it.
  const [moveToPicked, setMoveToPicked] = useState(false);
  const [value, setValue] = useState(() => storedLoadValue(Number(load.parameters.value ?? defaultValueForLoadType(load.type)), load.parameters.units));
  const [extras, setExtras] = useState<LoadExtras>(() => ({ ...defaultLoadExtras(LOAD_DEFINITIONS[load.type]), ...storedLoadExtras(load.parameters) }));
  const selectedRef = study.namedSelections.find((selection) => selection.id === load.selectionRef);
  const selectionIsBody = selectedRef?.entityType === "body";
  const selectedFace = selectedRef?.geometryRefs[0];
  const selectedDisplayFace = displayModel.faces.find((face) => face.id === selectedFace?.entityId);
  const [direction, setDirection] = useState<LoadDirectionLabel>(() => storedLoadDirectionLabel(load, displayModel, selectedDisplayFace));
  const [payloadMaterialId, setPayloadMaterialId] = useState(String(load.parameters.payloadMaterialId ?? "payload-steel"));
  const [payloadMassMode, setPayloadMassMode] = useState<PayloadMassMode>(load.parameters.payloadMassMode === "manual" ? "manual" : "material");
  const [remotePoint, setRemotePoint] = useState<LoadApplicationPoint>(() => finiteVector3(load.parameters.remotePoint) ?? selectedDisplayFace?.center ?? [0, 0, 0]);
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
  const pickedElsewhere = retargetFace && !selectionIsBody && retargetFace.id !== selectedFace?.entityId ? retargetFace : null;
  // The stored face label carries the importer's mm² suffix; show it in the project's units.
  const pickedFaceLabel = pickedElsewhere ? stepFaceLabelForUnits(pickedElsewhere.label, pickedElsewhere.area, unitSystem) : "";
  const targetFace = moveToPicked && pickedElsewhere ? pickedElsewhere : undefined;
  const directionFace: DisplayFace = useMemo(() => targetFace ?? selectedDisplayFace ?? ({
    id: selectedFace?.entityId ?? "selected-face",
    label: selectedFace?.label ?? "selected face",
    color: "#fff",
    center: [0, 0, 0],
    normal: [0, 1, 0],
    stressValue: 0
  }), [selectedDisplayFace, selectedFace?.entityId, selectedFace?.label, targetFace]);
  const previewLoad = useMemo<Load>(() => ({
    ...load,
    type,
    parameters: {
      ...(type === load.type ? withoutLoadExtras(load.parameters) : parametersForNewLoadType(load.parameters)),
      ...extras,
      value: editedValue,
      units: unitsForLoadType(type),
      ...(directed ? { direction: directionVectorForLabel(direction, directionFace, displayModel), directionMode: direction } : {}),
      ...metadata
    }
  }), [directed, direction, directionFace, displayModel, editedValue, extras, load, metadata, type]);
  const magnitudeError = loadMagnitudeError(editedValue, type) ?? loadExtrasError(definition, editedValue, extras);
  const opposingFaceError = needsOpposingFace && (!secondarySelectionRef || secondarySelectionRef === load.selectionRef)
    ? "Choose a different opposing face."
    : null;
  const remotePointError = needsRemotePoint && !remotePoint.every((component) => Number.isFinite(component))
    ? "Remote point coordinates must be numbers."
    : null;
  const saveBlockedBy = magnitudeError ?? opposingFaceError ?? remotePointError;
  const magnitudeErrorId = `${load.id}-magnitude-error`;

  useEffect(() => {
    onPreviewChange(previewLoad);
    return () => onPreviewChange(null);
  }, [onPreviewChange, previewLoad]);

  return (
    <div className="edit-form" role="group" aria-label={accessibleName}>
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
          onPayloadMaterialChange={setPayloadMaterialId}
          onPayloadMassModeChange={setPayloadMassMode}
          onManualMassChange={setValue}
        />
      ) : quantity ? (
        <LoadQuantityFields definition={definition} value={value} extras={extras} thermalStudies={thermalStudies} unitSystem={unitSystem} onValueChange={setValue} onExtrasChange={setExtras} errorId={magnitudeError ? magnitudeErrorId : undefined} />
      ) : null}
      {magnitudeError && <p className="field-error" id={magnitudeErrorId} role="alert">{magnitudeError}</p>}
      <PlacementReadout selectedRef={selectedRef} label={selectedRef ? selectionDisplayName(study, displayModel, selectedRef.id, unitSystem) : undefined} />
      {needsRemotePoint && <RemotePointField point={remotePoint} unitSystem={unitSystem} onChange={setRemotePoint} />}
      {needsOpposingFace && <OpposingFaceField value={secondarySelectionRef} options={secondaryFaceOptions} onChange={setSecondarySelectionRef} />}
      {definition.caution && <Callout>{definition.caution}</Callout>}
      {directed && <DirectionChoice value={direction} onChange={setDirection} />}
      {pickedElsewhere && (
        <label className="toggle">
          <input type="checkbox" aria-label={`Move to ${pickedFaceLabel}`} checked={moveToPicked} onChange={(event) => setMoveToPicked(event.currentTarget.checked)} />
          <span>Move to {pickedFaceLabel} (picked in the viewer)</span>
        </label>
      )}
      <div className="edit-actions">
        <button
          className="primary"
          type="button"
          disabled={Boolean(saveBlockedBy)}
          title={saveBlockedBy ?? undefined}
          onClick={() => !saveBlockedBy && onSave(previewLoad, targetFace)}
        >
          Save
        </button>
        <button className="secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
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

function withoutLoadExtras({ referenceTemperature: _reference, sourceStudyId: _source, ...parameters }: EntryParameters): EntryParameters {
  return parameters;
}

function loadExtrasError(definition: BoundaryDefinition, value: number, extras: LoadExtras): string | null {
  return definition.quantities.length > 1 ? parameterProblems(definition, { value, ...extras })[0]?.message("load") ?? null : null;
}

function thermalStudiesOf(project: Project): Study[] {
  return project.studies.filter((candidate) => STUDY_TYPES[candidate.type].physics === "thermal");
}

function LoadQuantityFields({ definition, value, extras, thermalStudies, unitSystem, onValueChange, onExtrasChange, errorId }: {
  definition: BoundaryDefinition;
  value: number;
  extras: LoadExtras;
  thermalStudies: readonly Study[];
  unitSystem: UnitSystem;
  onValueChange: (value: number) => void;
  onExtrasChange: (extras: LoadExtras) => void;
  errorId?: string;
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
        <QuantityField label={<HelpLabel helpId="loadMagnitude">{magnitude.label}</HelpLabel>} kind={magnitude.kind} value={value} unitSystem={unitSystem} onChange={onValueChange} errorId={errorId} />
      )}
      {others.map((quantity) => (
        <QuantityField
          key={quantity.key}
          label={quantity.label}
          kind={quantity.kind}
          value={Number(extras[quantity.key as keyof LoadExtras] ?? quantity.defaultValue)}
          unitSystem={unitSystem}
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
    window.requestAnimationFrame(() => editButtonRefs.current.get(supportId)?.focus());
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
        return (
          <EntryRow
            key={support.id}
            name={`${displayLabel} ${CONSTRAINT_DEFINITIONS[support.type].noun}`}
            icon={<span className="item-icon warning"><SupportIcon /></span>}
            title={`${displayLabel} · ${supportDescription(support, displayFacesForEntry(study, displayModel, support), unitSystem)}`}
            detail={supported ? `${entryNamedSelectionPrefix(study, support)}${faceNames[0]}${additionalFaceCountLabel(faceNames)}` : UNSUPPORTED_ENTRY_NOTE}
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
  // Re-targeting (2026-09 review D3): a face picked while editing can become
  // the new target; before, the pick added a second support instead.
  const [moveToPicked, setMoveToPicked] = useState(false);
  const pickedElsewhere = retargetFace && !selectedRef?.geometryRefs.some((ref) => ref.entityId === retargetFace.id) ? retargetFace : null;
  const pickedFaceLabel = pickedElsewhere ? stepFaceLabelForUnits(pickedElsewhere.label, pickedElsewhere.area, unitSystem) : "";
  const targetFace = moveToPicked && pickedElsewhere ? pickedElsewhere : undefined;
  const symmetryCheck = type === "symmetry"
    ? symmetryCheckForFaces(targetFace ? [targetFace] : displayFacesForEntry(study, displayModel, support))
    : undefined;
  const error = symmetryError(symmetryCheck) ?? parameterProblems(definition, parameters)[0]?.message(storedEntryLabel(support) ?? "");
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
  return (
    <div className="edit-form">
      {pickedElsewhere && (
        <label className="toggle">
          <input type="checkbox" aria-label={`Move to ${pickedFaceLabel}`} checked={moveToPicked} onChange={(event) => setMoveToPicked(event.currentTarget.checked)} />
          <span>Move to {pickedFaceLabel} (picked in the viewer)</span>
        </label>
      )}
      {isSupportedConstraintType(type) && isSupportedConstraintType(support.type) && (
        <>
          <TypeField helpId="supportType" label={supportTypeLabel(study)} value={type} options={offered.includes(support.type) ? offered : [support.type, ...offered]} definitions={CONSTRAINT_DEFINITIONS} onChange={changeType} />
          <SupportParameterFields key={type} type={type} parameters={parameters} unitSystem={unitSystem} symmetryCheck={symmetryCheck} modal={study.type === "modal_analysis"} onChange={setParameters} />
        </>
      )}
      <PlacementReadout selectedRef={selectedRef} label={selectedRef ? selectionDisplayName(study, displayModel, selectedRef.id, unitSystem) : undefined} />
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="edit-actions">
        <button className="primary" type="button" disabled={Boolean(error)} title={error ?? undefined} onClick={() => !error && onSave({ ...support, type, parameters: savedParameters() }, targetFace)}>Save</button>
        <button className="secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
