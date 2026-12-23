/* Step panel extracted from RightPanel.tsx: file move only, no behavior change.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { useContext, useEffect, useMemo, useState } from "react";

import { AlertTriangle, Atom, Check, ChevronRight, Factory, Layers3, Wrench } from "lucide-react";

import { compatibleManufacturingProcessesFor, defaultManufacturingParametersFor, defaultManufacturingProcessIdFor, effectiveMaterialProperties, fdmPropertyFactorsFor, isManufacturingProcessCompatible, manufacturingParametersForAssignment, manufacturingProcessForId, materialAssignmentForBody, materialCatalog, materialCategoryLabel, normalizeManufacturingParameters, type ManufacturingParameters, type ManufacturingProcessId } from "@openfea/materials";

import type { Study } from "@openfea/schema";

import { inferGlobalCriticalPrintAxis, MATERIAL_PROPERTIES, STUDY_TYPES, type MaterialProperty, type NumberLimits } from "@openfea/study-core";

import { displayUnitText, formatDensity, formatMaterialProperty, formatMaterialStress } from "../../unitDisplay";

import { MaterialLibraryModal } from "../SimulationWorkflow";
import { handleRadioGroupKeyDown, radioTabIndex } from "../radioGroupKeyboard";

import type { RightPanelProps } from "./RightPanelProps";
import { OpenEditsContext, useOpenEdit } from "./useOpenEdit";
import { Panel } from "./PanelChrome";
import { SettingNumberField } from "./solver/SettingNumberField";
import { EMPTY_PARAMETERS } from "./RightPanelProps";
import { Callout, HelpLabel, Info, SectionTitle, materialForId } from "./PanelChrome";

/** What the card shows: the properties each kind of analysis reads, then the ones that help choose. */
const THERMAL_CARD: readonly MaterialProperty[] = ["thermalConductivity", "density", "thermalExpansionCoefficient"];
const STRUCTURAL_CARD: readonly MaterialProperty[] = ["youngsModulus", "density", "yieldStrength", "poissonRatio", "thermalExpansionCoefficient"];

const INFILL_LIMITS: NumberLimits = { lower: { value: 1 }, upper: { value: 100 } };
const WALL_LIMITS: NumberLimits = { lower: { value: 1 }, upper: { value: 12 } };

type MaterialAssignment = Study["materialAssignments"][number];

/** A material and process that are chosen but not applied, for one body or, without one, the whole model. */
interface MaterialChoice {
  studyId: string;
  bodyId: string | undefined;
  /** The assignment it would replace. The choice ends when that body gets another one. */
  replaces: MaterialAssignment | undefined;
  materialId: string;
  parameters: ManufacturingParameters;
  compatibilityNote: string | null;
}

export function MaterialPanel({ project, displayModel, study, onAssignMaterial, onSaveCustomMaterial, onDeleteCustomMaterial, onPreviewPrintLayerOrientation, modelBodies = [], selectedBodyId, onHighlightBody }: RightPanelProps) {
  const materials = useMemo(() => materialCatalog(project.customMaterials), [project.customMaterials]);
  const defaultMaterial = materials[0]!;
  // Per-body materials (plan 036 R1.3): only a model with more than one body
  // gets the body list; a single body keeps exactly the single-material panel.
  const multiBody = modelBodies.length > 1;
  const [activeBodyId, setActiveBodyId] = useState<string | undefined>(undefined);
  const [hoveredBodyId, setHoveredBodyId] = useState<string | null>(null);
  const edits = useContext(OpenEditsContext);
  // A number of this body that cannot be read keeps the panel here.
  useEffect(() => {
    if (selectedBodyId && modelBodies.some((body) => body.id === selectedBodyId) && edits?.check() !== false) setActiveBodyId(selectedBodyId);
  }, [edits, modelBodies, selectedBodyId]);
  const activeBody = multiBody ? modelBodies.find((body) => body.id === activeBodyId) ?? modelBodies[0] : undefined;
  const currentAssignment = activeBody ? materialAssignmentForBody(study.materialAssignments, activeBody.id) : study.materialAssignments[0];
  const inheritsModelMaterial = Boolean(activeBody && currentAssignment && !currentAssignment.bodyId);
  // The first material on a multi-body model covers every body; later
  // choices override one body at a time.
  const assignTargetBodyId = activeBody && study.materialAssignments.length > 0 ? activeBody.id : undefined;
  useEffect(() => {
    if (!multiBody) return undefined;
    onHighlightBody?.(hoveredBodyId ?? activeBody?.id ?? null);
    return () => onHighlightBody?.(null);
  }, [activeBody?.id, hoveredBodyId, multiBody, onHighlightBody]);
  const current = currentAssignment?.materialId ?? "mat-aluminum-6061";
  const currentParameters = currentAssignment?.parameters ?? EMPTY_PARAMETERS;
  const initialMaterial = materialForId(current, materials) ?? defaultMaterial;
  const [choices, setChoices] = useState<readonly MaterialChoice[]>([]);
  const openChoices = choices.filter(({ studyId, bodyId, replaces, materialId }) => studyId === study.id
    && replaces === (bodyId ? materialAssignmentForBody(study.materialAssignments, bodyId) : study.materialAssignments[0])
    && materialForId(materialId, materials));
  const choice: MaterialChoice = openChoices.find(({ bodyId }) => bodyId === assignTargetBodyId) ?? {
    studyId: study.id,
    bodyId: assignTargetBodyId,
    replaces: currentAssignment,
    materialId: initialMaterial.id,
    parameters: normalizeManufacturingParameters(initialMaterial, currentParameters),
    compatibilityNote: null
  };
  const { materialId: selectedMaterialId, parameters: manufacturingParameters, compatibilityNote } = choice;
  const change = (patch: Pick<MaterialChoice, "parameters"> & Partial<MaterialChoice>) =>
    setChoices([...openChoices.filter(({ bodyId }) => bodyId !== choice.bodyId), { ...choice, ...patch }]);
  const [showLibrary, setShowLibrary] = useState(false);
  useOpenEdit(showLibrary ? {} : null);

  const selectedMaterial = materialForId(selectedMaterialId, materials) ?? defaultMaterial;
  const resolvedAssignedMaterial = materialForId(current, materials);
  const assignedMaterial = resolvedAssignedMaterial ?? defaultMaterial;
  const selectedProcessId = manufacturingParameters.manufacturingProcessId ?? defaultManufacturingProcessIdFor(selectedMaterial);
  const selectedProcess = manufacturingProcessForId(selectedProcessId)!;
  const compatibleProcesses = compatibleManufacturingProcessesFor(selectedMaterial);
  const processUsesBuildDirection = selectedProcess.settingsKind === "fdm" || selectedProcess.settingsKind === "build_direction";
  const criticalLayerAxis = inferGlobalCriticalPrintAxis(study, displayModel.faces.map((face) => ({
    entityId: face.id,
    center: face.center,
    ...(face.area ? { areaM2: face.area * 1e-6 } : {})
  })), displayModel);
  const effectiveMaterial = effectiveMaterialProperties(selectedMaterial, { ...manufacturingParameters }, { criticalLayerAxis });
  const fdmFactors = fdmPropertyFactorsFor(selectedMaterial, manufacturingParameters, { criticalLayerAxis });
  const assignedParameters = currentAssignment ? normalizeManufacturingParameters(assignedMaterial, currentParameters) : undefined;
  const assignedProcess = assignedParameters?.manufacturingProcessId ? manufacturingProcessForId(assignedParameters.manufacturingProcessId) : undefined;
  const assignedDetail = assignedProcess
    ? `${assignedProcess.label}${assignedProcess.id === "fdm" ? ` · ${assignedParameters?.infillDensity}% infill` : ""}`
    : "Process not selected";
  const assignedSelectionLabel = activeBody
    ? `${activeBody.label}${inheritsModelMaterial ? " (model material)" : ""}`
    : multiBody ? "all bodies" : study.geometryScope[0]?.label ?? displayModel.name;
  const selectionMatchesAssignment = isApplied(choice, materials);
  // Only processes that change the properties earn a second table; for solid
  // stock the effective values are the base values and repeating them was noise.
  const processAltersProperties = Boolean(fdmFactors)
    || differs(effectiveMaterial.youngsModulus, selectedMaterial.youngsModulus)
    || differs(effectiveMaterial.density, selectedMaterial.density)
    || differs(effectiveMaterial.yieldStrength, selectedMaterial.yieldStrength);
  const assignmentStatus = selectionMatchesAssignment
    ? `Assigned to ${assignedSelectionLabel} · ${assignedDetail}`
    : currentAssignment && resolvedAssignedMaterial
      ? `Not applied yet · ${assignedSelectionLabel} still uses ${resolvedAssignedMaterial.name}`
      : currentAssignment
        ? `Not applied yet · assigned material “${currentAssignment.materialId}” is unknown`
        : "Not applied yet · no material assigned";

  // A choice is kept without Apply, but nothing is assigned that nobody chose: what the panel shows before is only a suggestion.
  const unapplied = openChoices.filter((item) => !isApplied(item, materials));
  useOpenEdit(unapplied.length ? { commit: () => assign(unapplied) } : null);

  /** While a number below cannot be read, the parameters still hold the last one that could, or the digits before a wrong unit. */
  const numbersRead = () => edits?.check() !== false;

  function assign(chosen: readonly MaterialChoice[]) {
    setChoices(openChoices.filter((item) => !chosen.includes(item)));
    for (const { materialId, parameters, bodyId } of chosen) {
      onAssignMaterial(materialId, manufacturingParametersForAssignment(materialForId(materialId, materials)!, parameters), bodyId ? { bodyId } : undefined);
    }
  }

  useEffect(() => {
    onPreviewPrintLayerOrientation?.(processUsesBuildDirection ? manufacturingParameters.layerOrientation ?? "z" : null);
    return () => onPreviewPrintLayerOrientation?.(undefined);
  }, [manufacturingParameters.layerOrientation, onPreviewPrintLayerOrientation, processUsesBuildDirection]);

  function handleMaterialChange(materialId: string) {
    const material = materialForId(materialId, materials);
    if (!material) return;
    const previousProcessId = manufacturingParameters.manufacturingProcessId;
    const canKeepProcess = previousProcessId ? isManufacturingProcessCompatible(material, previousProcessId) : false;
    const nextProcessId = canKeepProcess ? previousProcessId! : defaultManufacturingProcessIdFor(material);
    const nextParameters = canKeepProcess
      ? normalizeManufacturingParameters(material, { ...manufacturingParameters, manufacturingProcessId: nextProcessId })
      : defaultManufacturingParametersFor(material, nextProcessId);
    const switchedProcess = previousProcessId && !canKeepProcess;
    change({
      materialId,
      parameters: nextParameters,
      compatibilityNote: switchedProcess
        ? `${manufacturingProcessForId(previousProcessId)?.label ?? "The selected process"} is not available for ${material.name}. Switched to ${manufacturingProcessForId(nextProcessId)?.label ?? "a compatible process"}.`
        : null
    });
  }

  function openBody(bodyId: string): boolean {
    if (bodyId !== activeBody?.id && !numbersRead()) return false;
    setActiveBodyId(bodyId);
    return true;
  }

  function handleBodyMaterialPick(bodyId: string, materialId: string) {
    const material = materialForId(materialId, materials);
    if (!material || !openBody(bodyId)) return;
    const existing = study.materialAssignments.find((assignment) => assignment.bodyId === bodyId);
    const previousProcessId = existing?.materialId === materialId ? undefined : normalizeManufacturingParameters(material, existing?.parameters ?? {}).manufacturingProcessId;
    const processId = previousProcessId && isManufacturingProcessCompatible(material, previousProcessId) ? previousProcessId : defaultManufacturingProcessIdFor(material);
    const parameters = existing?.materialId === materialId
      ? normalizeManufacturingParameters(material, existing.parameters ?? {})
      : defaultManufacturingParametersFor(material, processId);
    setChoices(openChoices.filter((item) => item.bodyId !== bodyId));
    onAssignMaterial(materialId, manufacturingParametersForAssignment(material, parameters), { bodyId });
  }

  function handleProcessChange(processId: ManufacturingProcessId) {
    change({ parameters: defaultManufacturingParametersFor(selectedMaterial, processId), compatibilityNote: null });
  }

  function updateManufacturingParameters(patch: Partial<ManufacturingParameters>) {
    change({ parameters: normalizeManufacturingParameters(selectedMaterial, { ...manufacturingParameters, ...patch }) });
  }

  return (
    <Panel title="Material" helper="Choose the material, then how it is made.">
      {multiBody ? (
        <>
          <SectionTitle helpId="bodyMaterials">Bodies</SectionTitle>
          <ul className="material-body-list" aria-label="Body materials" onMouseLeave={() => setHoveredBodyId(null)}>
            {modelBodies.map((body) => {
              const assignment = materialAssignmentForBody(study.materialAssignments, body.id);
              const assigned = assignment ? materialForId(assignment.materialId, materials) : undefined;
              const active = body.id === activeBody?.id;
              const summary = !assignment
                ? "No material"
                : `${assigned?.name ?? `Unknown “${assignment.materialId}”`}${assignment.bodyId ? "" : " · model material"}`;
              const waiting = unapplied.find((item) => item.bodyId === body.id);
              const waitingText = waiting && `Not applied: ${materialForId(waiting.materialId, materials)?.name}`;
              return (
                <li
                  key={body.id}
                  className={`material-body-row${active ? " active" : ""}${assignment ? "" : " missing"}`}
                  onMouseEnter={() => setHoveredBodyId(body.id)}
                >
                  <button
                    className="material-body-select"
                    type="button"
                    aria-pressed={active}
                    aria-label={`Edit ${body.label} material. Current: ${summary}${waitingText ? `. ${waitingText}` : ""}`}
                    onClick={() => openBody(body.id)}
                    onFocus={() => setHoveredBodyId(body.id)}
                    onBlur={() => setHoveredBodyId(null)}
                  >
                    <strong>{body.label}</strong>
                    <small>{waitingText ?? summary}</small>
                  </button>
                  <select
                    aria-label={`Material for ${body.label}`}
                    value={assignment?.bodyId ? assignment.materialId : ""}
                    onChange={(event) => handleBodyMaterialPick(body.id, event.currentTarget.value)}
                  >
                    <option value="" disabled>{assigned && !assignment?.bodyId ? `Model (${assigned.name})` : "Choose…"}</option>
                    {materials.map((material) => <option key={material.id} value={material.id}>{material.name}</option>)}
                  </select>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      <SectionTitle helpId="materialLibrary">{activeBody ? `${activeBody.label} material` : "Base material"}</SectionTitle>
      <div className="base-material-card">
        <button className="base-material-selector" type="button" onClick={() => setShowLibrary(true)} aria-label={`Change base material. Current material: ${selectedMaterial.name}`}>
          <span className="base-material-icon"><Atom size={20} aria-hidden="true" /></span>
          <span className="base-material-name">
            <strong>{selectedMaterial.name}</strong>
            <small>{materialCategoryLabel(selectedMaterial)}</small>
          </span>
          <span className="base-material-change">Change <ChevronRight size={15} aria-hidden="true" /></span>
        </button>
        <div className="base-material-properties">
          {(STUDY_TYPES[study.type].physics === "thermal" ? THERMAL_CARD : STRUCTURAL_CARD).map((property) => (
            <Info key={property} label={MATERIAL_PROPERTIES[property].label} value={displayUnitText(formatMaterialProperty(selectedMaterial, property, project.unitSystem))} />
          ))}
        </div>
        <p className={`base-material-status${selectionMatchesAssignment ? "" : " pending"}`} role="status">
          {selectionMatchesAssignment ? <Check size={14} aria-hidden="true" /> : <AlertTriangle size={14} aria-hidden="true" />}
          {assignmentStatus}
        </p>
      </div>

      <SectionTitle helpId="manufacturingProcess">Manufacturing process</SectionTitle>
      <p className="material-process-helper">Compatible with {selectedMaterial.name}. Only validated options are shown.</p>
      <div className="material-process-list" role="radiogroup" aria-label="Manufacturing process" onKeyDown={handleRadioGroupKeyDown}>
        {compatibleProcesses.map((process) => {
          const active = process.id === selectedProcessId;
          return (
            <button
              key={process.id}
              className={`material-process-option ${active ? "active" : ""}`}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={radioTabIndex(active)}
              aria-label={`${process.label}. ${process.description}`}
              onClick={() => handleProcessChange(process.id)}
            >
              <span className="material-process-radio" aria-hidden="true">{active ? <Check size={14} /> : null}</span>
              <span className="material-process-icon"><ManufacturingProcessIcon processId={process.id} /></span>
              <span className="material-process-copy">
                <strong>{process.label}</strong>
                <small>{process.description}</small>
              </span>
            </button>
          );
        })}
      </div>
      {compatibilityNote ? <p className="material-compatibility-note" role="status">{compatibilityNote}</p> : null}

      {processUsesBuildDirection ? (
        <>
          <SectionTitle helpId="printSettings">{selectedProcess.shortLabel} settings</SectionTitle>
          <div className="print-settings">
            <div className={`print-settings-grid ${selectedProcess.settingsKind === "fdm" ? "" : "build-direction-only"}`}>
              {selectedProcess.settingsKind === "fdm" ? (
                <>
                  <SettingNumberField key={`infill-${activeBody?.id}`} label="Infill density" helpId="infillDensity" unit="%" live value={manufacturingParameters.infillDensity ?? 100} limits={INFILL_LIMITS} step={1} onCommit={(infillDensity) => updateManufacturingParameters({ infillDensity })} />
                  <SettingNumberField key={`walls-${activeBody?.id}`} label="Wall count" helpId="wallCount" unit="walls" integer live value={manufacturingParameters.wallCount ?? 1} limits={WALL_LIMITS} step={1} onCommit={(wallCount) => updateManufacturingParameters({ wallCount })} />
                </>
              ) : null}
              <label className="field">
                <HelpLabel helpId="layerDirection">Build direction</HelpLabel>
                <select
                  value={manufacturingParameters.layerOrientation ?? "z"}
                  onChange={(event) => updateManufacturingParameters({ layerOrientation: event.currentTarget.value as ManufacturingParameters["layerOrientation"] })}
                >
                  <option value="z">Z build direction</option>
                  <option value="x">X build direction</option>
                  <option value="y">Y build direction</option>
                </select>
              </label>
            </div>
          </div>
        </>
      ) : null}

      {processAltersProperties && (
        <>
          <SectionTitle helpId="simulationProperties">Simulation properties</SectionTitle>
          <div className="summary-box material-simulation-properties">
            {fdmFactors ? <Info label="Governing load path" value={fdmFactors.criticalAxis ? `${fdmFactors.criticalAxis.toUpperCase()} axis` : "Conservative"} /> : null}
            {fdmFactors ? <Info label="Layer response" value={fdmLayerResponseLabel(fdmFactors.loadPathRelation)} /> : null}
            <Info label="Effective modulus" value={formatMaterialStress(effectiveMaterial.youngsModulus, project.unitSystem)} />
            <Info label="Effective density" value={formatDensity(effectiveMaterial.density, "kg/m^3", project.unitSystem)} />
            <Info label="Effective yield" value={formatMaterialStress(effectiveMaterial.yieldStrength, project.unitSystem)} />
          </div>
          {/* The homogenization caveat used to live only in the help tooltip. */}
          <p className="material-approximation-note">
            <span className="result-tier-chip approximation">Homogenized (approximation)</span>
            <span>
              {fdmFactors
                ? "Infill, walls and build direction are averaged into one uniform solid. Individual layers, infill cells and bond lines are not modelled."
                : "The process adjustment is applied uniformly to the whole part. Local porosity, layers and surface effects are not modelled."}
            </span>
          </p>
        </>
      )}

      {!selectionMatchesAssignment && (
        <button className="primary wide material-apply-button" type="button" onClick={() => { if (numbersRead()) assign([choice]); }}>
          {choice.bodyId ? <>Apply to {activeBody!.label}</> : <>Apply material &amp; process</>}
        </button>
      )}
      {multiBody && study.materialAssignments.some((assignment) => assignment.bodyId) ? (
        <button className="secondary wide material-apply-all-button" type="button" onClick={() => {
          if (!numbersRead()) return;
          setChoices([]);
          onAssignMaterial(selectedMaterialId, manufacturingParametersForAssignment(selectedMaterial, manufacturingParameters));
        }}>
          Use {selectedMaterial.name} for all bodies
        </button>
      ) : null}
      <MaterialLibraryModal
        open={showLibrary}
        selectedMaterialId={selectedMaterialId}
        assignedSelectionLabel={assignedSelectionLabel}
        unitSystem={project.unitSystem}
        materials={materials}
        customMaterialIds={project.customMaterials?.map((material) => material.id)}
        assignedMaterialIds={project.studies.flatMap((candidate) => candidate.materialAssignments.map((assignment) => assignment.materialId))}
        onSaveCustomMaterial={onSaveCustomMaterial}
        onDeleteCustomMaterial={onDeleteCustomMaterial}
        onApply={(materialId) => {
          handleMaterialChange(materialId);
          setShowLibrary(false);
        }}
        onClose={() => setShowLibrary(false)}
      />
      {currentAssignment && !resolvedAssignedMaterial ? <Callout>Unknown material “{currentAssignment.materialId}”. Choose a valid material before solving.</Callout> : null}
    </Panel>
  );
}

/** Both sides go through the assignment normalizer: stored parameters may predate a derived field (e.g. `printed`) that it adds today. */
function isApplied({ replaces, materialId, parameters }: MaterialChoice, materials: ReturnType<typeof materialCatalog>): boolean {
  const material = materialForId(materialId, materials);
  if (!material || materialId !== replaces?.materialId) return false;
  const stored = (value: ManufacturingParameters) => manufacturingParametersForAssignment(material, value);
  return sameManufacturingParameters(stored(parameters), stored(replaces.parameters ?? EMPTY_PARAMETERS));
}

function differs(a: number, b: number) {
  return Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

/* Key order and explicit undefineds are storage noise, not a different setup. */
function sameManufacturingParameters(a: ManufacturingParameters | undefined, b: ManufacturingParameters | undefined) {
  const entries = (value: ManufacturingParameters | undefined) =>
    Object.entries(value ?? {}).filter(([, item]) => item !== undefined).sort(([x], [y]) => x.localeCompare(y));
  return JSON.stringify(entries(a)) === JSON.stringify(entries(b));
}

function fdmLayerResponseLabel(relation: "within_layers" | "across_layers" | "conservative") {
  if (relation === "within_layers") return "Within layers";
  if (relation === "across_layers") return "Across layers · weakest";
  return "Across layers · conservative";
}

function ManufacturingProcessIcon({ processId }: { processId: ManufacturingProcessId }) {
  if (processId === "cnc_machining") return <Wrench size={18} aria-hidden="true" />;
  if (processId === "injection_molding") return <Factory size={18} aria-hidden="true" />;
  return <Layers3 size={18} aria-hidden="true" />;
}
