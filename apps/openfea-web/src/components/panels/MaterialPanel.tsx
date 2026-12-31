/* Step panel extracted from RightPanel.tsx: file move only, no behavior change.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { useCallback, useContext, useEffect, useMemo, useState } from "react";

import { compatibleManufacturingProcessesFor, defaultManufacturingParametersFor, defaultManufacturingProcessIdFor, effectiveMaterialProperties, fdmPropertyFactorsFor, isManufacturingProcessCompatible, manufacturingParametersForAssignment, manufacturingProcessForId, materialAssignmentForBody, materialCatalog, materialCategoryLabel, normalizeManufacturingParameters, type ManufacturingParameters } from "@openfea/materials";

import type { DisplayModel, Material, Study } from "@openfea/schema";

import { inferGlobalCriticalPrintAxis, MATERIAL_PROPERTIES, STUDY_TYPES, type MaterialProperty, type NumberLimits } from "@openfea/study-core";

import { displayUnitText, formatDensity, formatMaterialProperty, formatMaterialStress, type UnitSystem } from "../../unitDisplay";

import { USUAL_MATERIALS } from "../../state/materialCommands";
import { MaterialLibraryModal } from "../SimulationWorkflow";
import { handleRadioGroupKeyDown, radioTabIndex } from "../radioGroupKeyboard";

import type { RightPanelProps } from "./RightPanelProps";
import { OpenEditsContext, useOpenEdit } from "./useOpenEdit";
import { MaterialStanding } from "./MaterialStanding";
import { Panel } from "./PanelChrome";
import { SettingNumberField } from "./solver/SettingNumberField";
import { EMPTY_PARAMETERS } from "./RightPanelProps";
import { HelpLabel, Info, PanelWarning, SectionTitle, materialForId } from "./PanelChrome";

/** What the card shows: the properties each kind of analysis reads, then the ones that help choose. */
const THERMAL_CARD: readonly MaterialProperty[] = ["thermalConductivity", "density", "thermalExpansionCoefficient"];
const STRUCTURAL_CARD: readonly MaterialProperty[] = ["youngsModulus", "density", "yieldStrength", "poissonRatio", "thermalExpansionCoefficient"];
/** What sets one material apart from another at a glance. */
const COMPARED: ReadonlySet<MaterialProperty> = new Set(["youngsModulus", "density", "yieldStrength", "thermalConductivity"]);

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
    ? `${activeBody.label}${inheritsModelMaterial ? " (as the part)" : ""}`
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
    <Panel step="material" title="Material" helper="Choose the material, then how it is made.">
      {multiBody ? (
        <>
          <SectionTitle helpId="bodyMaterials">Bodies</SectionTitle>
          <ul className="panel-rows material-bodies" aria-label="Body materials" onMouseLeave={() => setHoveredBodyId(null)}>
            {modelBodies.map((body) => {
              const assignment = materialAssignmentForBody(study.materialAssignments, body.id);
              const assigned = assignment ? materialForId(assignment.materialId, materials) : undefined;
              const active = body.id === activeBody?.id;
              const summary = !assignment
                ? "No material"
                : assigned?.name ?? `Unknown “${assignment.materialId}”`;
              return (
                <li
                  key={body.id}
                  onMouseEnter={() => setHoveredBodyId(body.id)}
                >
                  <button
                    className="row-main"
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
                    <option value="" disabled>{assigned && !assignment?.bodyId ? "As the part" : "Choose…"}</option>
                    {materials.map((material) => <option key={material.id} value={material.id}>{material.name}</option>)}
                  </select>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      <SectionTitle helpId="materialLibrary">{activeBody ? `${activeBody.label} material` : "Base material"}</SectionTitle>
      <div className="panel-rows">
        <button className="base-material-selector" type="button" onClick={() => setShowLibrary(true)} aria-label={material ? `Change base material. Current material: ${material.name}` : "Choose a material"}>
          <span>
            <strong>{material?.name ?? (currentAssignment ? "Unknown material" : "No material yet")}</strong>
            <small>{material ? materialCategoryLabel(material) : "Nothing is assigned until you choose."}</small>
          </span>
          <span className="base-material-change">{material ? "Change" : "Choose"}</span>
        </button>
      </div>
      <div className="usual-materials" role="group" aria-label="Usual materials">
        {USUAL_MATERIALS.map((id) => {
          const usual = materialForId(id, materials)!;
          return <button key={id} type="button" aria-pressed={id === material?.id} onClick={() => { if (id !== material?.id) chooseMaterial(id); }}><i data-material={id} aria-hidden="true" />{usual.name}</button>;
        })}
      </div>
      {material ? (
        <div className="material-card">
          {(STUDY_TYPES[study.type].physics === "thermal" ? THERMAL_CARD : STRUCTURAL_CARD).map((property) => (
            <div key={property}>
              <Info label={MATERIAL_PROPERTIES[property].label} value={displayUnitText(formatMaterialProperty(material, property, project.unitSystem))} />
              {COMPARED.has(property) ? <MaterialStanding material={material} property={property} materials={materials} /> : null}
            </div>
          ))}
          <p className="field-note">Each mark is a material of the library.</p>
        </div>
      ) : null}
      {currentAssignment && !material ? <PanelWarning>The project names a material that this app does not know: “{currentAssignment.materialId}”. Choose another one.</PanelWarning> : null}

      {material && parameters && process ? (
        <>
          <SectionTitle helpId="manufacturingProcess">Manufacturing process</SectionTitle>
          <p className="panel-copy">The ways to make a part of {material.name}.</p>
          <div className="panel-rows" role="radiogroup" aria-label="Manufacturing process" onKeyDown={handleRadioGroupKeyDown}>
            {compatibleManufacturingProcessesFor(material).map((option) => {
              const active = option.id === process.id;
              return (
                <button
                  key={option.id}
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
                  <strong>{option.label}</strong>
                  <small>{option.description}</small>
                </button>
              );
            })}
          </div>
          {switchedNote ? <p className="panel-copy" role="status">{switchedNote}</p> : null}

          {usesBuildDirection ? (
            <>
              <SectionTitle helpId="printSettings">{process.shortLabel} settings</SectionTitle>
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
            </>
          ) : null}
          <SimulationProperties material={material} parameters={parameters} study={study} displayModel={displayModel} unitSystem={project.unitSystem} />
        </>
      ) : null}

      {multiBody && material && parameters && study.materialAssignments.some((assignment) => assignment.bodyId) ? (
        <button className="secondary wide" type="button" onClick={() => onAssignMaterial(material.id, manufacturingParametersForAssignment(material, parameters))}>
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
      <SectionTitle helpId="simulationProperties">Material as calculated</SectionTitle>
        {fdmFactors ? <Info label="Direction of the load" value={fdmFactors.criticalAxis ? `${fdmFactors.criticalAxis.toUpperCase()} axis` : "Not known, weakest direction used"} /> : null}
        {fdmFactors ? <Info label="Layer response" value={fdmFactors.loadPathRelation === "within_layers" ? "Within the layers" : "Across the layers, the weakest direction"} /> : null}
        <Info label="Effective modulus" value={formatMaterialStress(effective.youngsModulus, unitSystem)} />
        <Info label="Effective density" value={formatDensity(effective.density, "kg/m^3", unitSystem)} />
        <Info label="Effective yield" value={formatMaterialStress(effective.yieldStrength, unitSystem)} />
      <p className="muted">
        One average material for the whole {fdmFactors ? "print" : "part"} (approximation). {fdmFactors
          ? "Infill, walls and build direction are averaged into one uniform solid. Individual layers, infill cells and bond lines are not calculated."
          : "The process adjustment is applied uniformly to the whole part. Local porosity, layers and surface effects are not calculated."}
      </p>
    </>
  );
}

function differs(a: number, b: number) {
  return Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}
