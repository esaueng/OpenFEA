/* Step panel extracted from RightPanel.tsx: file move only, no behavior change.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { useCallback, useContext, useEffect, useMemo, useState } from "react";

import { Atom, Check, ChevronRight, Factory, Layers3, Wrench } from "lucide-react";

import { compatibleManufacturingProcessesFor, defaultManufacturingParametersFor, defaultManufacturingProcessIdFor, effectiveMaterialProperties, fdmPropertyFactorsFor, isManufacturingProcessCompatible, manufacturingParametersForAssignment, manufacturingProcessForId, materialAssignmentForBody, materialCatalog, materialCategoryLabel, normalizeManufacturingParameters, type ManufacturingParameters, type ManufacturingProcessId } from "@openfea/materials";

import type { DisplayModel, Material, Study } from "@openfea/schema";

import { inferGlobalCriticalPrintAxis, MATERIAL_PROPERTIES, STUDY_TYPES, type MaterialProperty, type NumberLimits } from "@openfea/study-core";

import { displayUnitText, formatDensity, formatMaterialProperty, formatMaterialStress, type UnitSystem } from "../../unitDisplay";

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

export function MaterialPanel({ project, displayModel, study, onAssignMaterial, onSaveCustomMaterial, onDeleteCustomMaterial, onPreviewPrintLayerOrientation, modelBodies = [], selectedBodyId, onHighlightBody }: RightPanelProps) {
  const materials = useMemo(() => materialCatalog(project.customMaterials), [project.customMaterials]);
  // Per-body materials (plan 036 R1.3): only a model with more than one body
  // gets the body list; a single body keeps exactly the single-material panel.
  const multiBody = modelBodies.length > 1;
  const [activeBodyId, setActiveBodyId] = useState<string | undefined>(undefined);
  const [hoveredBodyId, setHoveredBodyId] = useState<string | null>(null);
  const edits = useContext(OpenEditsContext);
  /** A number of the shown body that is still typed is stored first. */
  const openBody = useCallback((bodyId: string) => {
    const open = () => setActiveBodyId(bodyId);
    if (edits) edits.leave(open);
    else open();
  }, [edits]);
  useEffect(() => {
    if (selectedBodyId && modelBodies.some((body) => body.id === selectedBodyId)) openBody(selectedBodyId);
  }, [modelBodies, openBody, selectedBodyId]);
  const activeBody = multiBody ? modelBodies.find((body) => body.id === activeBodyId) ?? modelBodies[0] : undefined;
  const currentAssignment = activeBody ? materialAssignmentForBody(study.materialAssignments, activeBody.id) : study.materialAssignments[0];
  const inheritsModelMaterial = Boolean(activeBody && currentAssignment && !currentAssignment.bodyId);
  useEffect(() => {
    if (!multiBody) return undefined;
    onHighlightBody?.(hoveredBodyId ?? activeBody?.id ?? null);
    return () => onHighlightBody?.(null);
  }, [activeBody?.id, hoveredBodyId, multiBody, onHighlightBody]);
  const material = currentAssignment && materialForId(currentAssignment.materialId, materials);
  const parameters = material && normalizeManufacturingParameters(material, currentAssignment.parameters ?? EMPTY_PARAMETERS);
  const process = material && manufacturingProcessForId(parameters?.manufacturingProcessId ?? defaultManufacturingProcessIdFor(material));
  const usesBuildDirection = process?.settingsKind === "fdm" || process?.settingsKind === "build_direction";
  const assignedTo = activeBody
    ? `${activeBody.label}${inheritsModelMaterial ? " (model material)" : ""}`
    : study.geometryScope[0]?.label ?? displayModel.name;
  const layerOrientation = usesBuildDirection ? parameters?.layerOrientation ?? "z" : null;
  const [showLibrary, setShowLibrary] = useState(false);
  useOpenEdit(showLibrary ? {} : null);
  /** The process that was given up because the material just chosen cannot be made that way. */
  const [switched, setSwitched] = useState<{ bodyId: string | undefined; materialId: string; note: string } | null>(null);
  const switchedNote = switched?.bodyId === activeBody?.id && switched?.materialId === material?.id ? switched?.note : undefined;

  useEffect(() => {
    onPreviewPrintLayerOrientation?.(layerOrientation);
    return () => onPreviewPrintLayerOrientation?.(undefined);
  }, [layerOrientation, onPreviewPrintLayerOrientation]);

  // The first material of a model covers every body; a later one is for its body alone.
  const targetBodyId = study.materialAssignments.length > 0 ? activeBody?.id : undefined;

  /** Keeps the process and its settings where the material allows them. */
  function chooseMaterial(materialId: string, bodyId = targetBodyId) {
    const chosen = materialForId(materialId, materials);
    if (!chosen) return;
    const before = bodyId ? materialAssignmentForBody(study.materialAssignments, bodyId) : study.materialAssignments[0];
    const known = before && materialForId(before.materialId, materials);
    const had = known && normalizeManufacturingParameters(known, before.parameters ?? EMPTY_PARAMETERS);
    const processId = had?.manufacturingProcessId;
    const keeps = processId !== undefined && isManufacturingProcessCompatible(chosen, processId);
    const next = keeps ? processId : defaultManufacturingProcessIdFor(chosen);
    setSwitched(processId && !keeps ? { bodyId: bodyId ?? activeBody?.id, materialId, note: `${manufacturingProcessForId(processId)?.label} is not available for ${chosen.name}. Switched to ${manufacturingProcessForId(next)?.label}.` } : null);
    assign(chosen, keeps ? had! : defaultManufacturingParametersFor(chosen, next), bodyId);
  }

  function assign(chosen: Material, next: ManufacturingParameters, bodyId = targetBodyId) {
    onAssignMaterial(chosen.id, manufacturingParametersForAssignment(chosen, normalizeManufacturingParameters(chosen, next)), bodyId ? { bodyId } : undefined);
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
                    aria-label={`Edit ${body.label} material. Current: ${summary}`}
                    onClick={() => { if (!active) openBody(body.id); }}
                    onFocus={() => setHoveredBodyId(body.id)}
                    onBlur={() => setHoveredBodyId(null)}
                  >
                    <strong>{body.label}</strong>
                    <small>{summary}</small>
                  </button>
                  <select
                    aria-label={`Material for ${body.label}`}
                    value={assignment?.bodyId ? assignment.materialId : ""}
                    onChange={(event) => {
                      chooseMaterial(event.currentTarget.value, body.id);
                      if (!active) openBody(body.id);
                    }}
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
        <button className="base-material-selector" type="button" onClick={() => setShowLibrary(true)} aria-label={material ? `Change base material. Current material: ${material.name}` : "Choose a material"}>
          <span className="base-material-icon"><Atom size={20} aria-hidden="true" /></span>
          <span className="base-material-name">
            <strong>{material?.name ?? (currentAssignment ? "Unknown material" : "No material yet")}</strong>
            <small>{material ? materialCategoryLabel(material) : "Nothing is assigned until you choose."}</small>
          </span>
          <span className="base-material-change">{material ? "Change" : "Choose"} <ChevronRight size={15} aria-hidden="true" /></span>
        </button>
        {material && process ? (
          <>
            <div className="base-material-properties">
              {(STUDY_TYPES[study.type].physics === "thermal" ? THERMAL_CARD : STRUCTURAL_CARD).map((property) => (
                <Info key={property} label={MATERIAL_PROPERTIES[property].label} value={displayUnitText(formatMaterialProperty(material, property, project.unitSystem))} />
              ))}
            </div>
            <p className="base-material-status" role="status">
              <Check size={14} aria-hidden="true" />
              {`Assigned to ${assignedTo} · ${process.label}${process.id === "fdm" ? ` · ${parameters?.infillDensity}% infill` : ""}`}
            </p>
          </>
        ) : null}
      </div>
      {currentAssignment && !material ? <Callout>Unknown material “{currentAssignment.materialId}”. Choose a valid material before solving.</Callout> : null}

      {material && parameters && process ? (
        <>
          <SectionTitle helpId="manufacturingProcess">Manufacturing process</SectionTitle>
          <p className="material-process-helper">Compatible with {material.name}. Only validated options are shown.</p>
          <div className="material-process-list" role="radiogroup" aria-label="Manufacturing process" onKeyDown={handleRadioGroupKeyDown}>
            {compatibleManufacturingProcessesFor(material).map((option) => {
              const active = option.id === process.id;
              return (
                <button
                  key={option.id}
                  className={`material-process-option ${active ? "active" : ""}`}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={radioTabIndex(active)}
                  aria-label={`${option.label}. ${option.description}`}
                  onClick={() => {
                    if (active) return;
                    setSwitched(null);
                    assign(material, defaultManufacturingParametersFor(material, option.id));
                  }}
                >
                  <span className="material-process-radio" aria-hidden="true">{active ? <Check size={14} /> : null}</span>
                  <span className="material-process-icon"><ManufacturingProcessIcon processId={option.id} /></span>
                  <span className="material-process-copy">
                    <strong>{option.label}</strong>
                    <small>{option.description}</small>
                  </span>
                </button>
              );
            })}
          </div>
          {switchedNote ? <p className="material-compatibility-note" role="status">{switchedNote}</p> : null}

          {usesBuildDirection ? (
            <>
              <SectionTitle helpId="printSettings">{process.shortLabel} settings</SectionTitle>
              <div className="print-settings">
                <div className={`print-settings-grid ${process.settingsKind === "fdm" ? "" : "build-direction-only"}`}>
                  {process.settingsKind === "fdm" ? (
                    <>
                      <SettingNumberField key={`infill-${activeBody?.id}`} label="Infill density" helpId="infillDensity" unit="%" value={parameters.infillDensity ?? 100} limits={INFILL_LIMITS} step={1} onCommit={(infillDensity) => assign(material, { ...parameters, infillDensity })} />
                      <SettingNumberField key={`walls-${activeBody?.id}`} label="Wall count" helpId="wallCount" unit="walls" integer value={parameters.wallCount ?? 1} limits={WALL_LIMITS} step={1} onCommit={(wallCount) => assign(material, { ...parameters, wallCount })} />
                    </>
                  ) : null}
                  <label className="field">
                    <HelpLabel helpId="layerDirection">Build direction</HelpLabel>
                    <select
                      value={parameters.layerOrientation ?? "z"}
                      onChange={(event) => assign(material, { ...parameters, layerOrientation: event.currentTarget.value as ManufacturingParameters["layerOrientation"] })}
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
          <SimulationProperties material={material} parameters={parameters} study={study} displayModel={displayModel} unitSystem={project.unitSystem} />
        </>
      ) : null}

      {multiBody && material && parameters && study.materialAssignments.some((assignment) => assignment.bodyId) ? (
        <button className="secondary wide material-apply-all-button" type="button" onClick={() => onAssignMaterial(material.id, manufacturingParametersForAssignment(material, parameters))}>
          Use {material.name} for all bodies
        </button>
      ) : null}
      <MaterialLibraryModal
        open={showLibrary}
        selectedMaterialId={material?.id ?? materials[0]!.id}
        assignedSelectionLabel={assignedTo}
        unitSystem={project.unitSystem}
        materials={materials}
        customMaterialIds={project.customMaterials?.map((item) => item.id)}
        assignedMaterialIds={project.studies.flatMap((candidate) => candidate.materialAssignments.map((assignment) => assignment.materialId))}
        onSaveCustomMaterial={onSaveCustomMaterial}
        onDeleteCustomMaterial={onDeleteCustomMaterial}
        onApply={(materialId) => {
          chooseMaterial(materialId);
          setShowLibrary(false);
        }}
        onClose={() => setShowLibrary(false)}
      />
    </Panel>
  );
}

/** What the process makes of the material. Solid stock keeps its values, so nothing is said of it. */
function SimulationProperties({ material, parameters, study, displayModel, unitSystem }: { material: Material; parameters: ManufacturingParameters; study: Study; displayModel: DisplayModel; unitSystem: UnitSystem }) {
  const criticalLayerAxis = inferGlobalCriticalPrintAxis(study, displayModel.faces.map((face) => ({
    entityId: face.id,
    center: face.center,
    ...(face.area ? { areaM2: face.area * 1e-6 } : {})
  })), displayModel);
  const effective = effectiveMaterialProperties(material, { ...parameters }, { criticalLayerAxis });
  const fdmFactors = fdmPropertyFactorsFor(material, parameters, { criticalLayerAxis });
  const altered = Boolean(fdmFactors)
    || differs(effective.youngsModulus, material.youngsModulus)
    || differs(effective.density, material.density)
    || differs(effective.yieldStrength, material.yieldStrength);
  if (!altered) return null;
  return (
    <>
      <SectionTitle helpId="simulationProperties">Simulation properties</SectionTitle>
      <div className="summary-box material-simulation-properties">
        {fdmFactors ? <Info label="Governing load path" value={fdmFactors.criticalAxis ? `${fdmFactors.criticalAxis.toUpperCase()} axis` : "Conservative"} /> : null}
        {fdmFactors ? <Info label="Layer response" value={fdmLayerResponseLabel(fdmFactors.loadPathRelation)} /> : null}
        <Info label="Effective modulus" value={formatMaterialStress(effective.youngsModulus, unitSystem)} />
        <Info label="Effective density" value={formatDensity(effective.density, "kg/m^3", unitSystem)} />
        <Info label="Effective yield" value={formatMaterialStress(effective.yieldStrength, unitSystem)} />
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
  );
}

function differs(a: number, b: number) {
  return Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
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
