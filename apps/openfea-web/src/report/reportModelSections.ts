// The model a study describes, for the report: geometry, materials, supports and
// loads. Directions and dimensions are given in the axes of the viewer's triad,
// which the figures show; sample models store them in their own display space.
import * as THREE from "three";
import {
  bodyLabelForId,
  effectiveMaterialProperties,
  hasPerBodyMaterialAssignments,
  manufacturingProcessForId,
  materialAssignmentForBody,
  normalizeManufacturingParameters,
  resolveMaterial,
  type ManufacturingParameters,
  type ManufacturingProcess
} from "@openfea/materials";
import { SUPPORT_COMPONENTS, fixedSupportComponents } from "@openfea/schema";
import type { Constraint, DisplayFace, DisplayModel, Load, Material, Project, Study, SupportComponent } from "@openfea/schema";
import { equivalentForceForLoad, unitsForLoadType } from "../loadPreview";
import { modelDirectionToViewerSpace } from "../modelOrientation";
import { displayFacesForEntry, structuralSupportDescription } from "../supportDescriptions";
import { storedEntryLabel, supportDisplayLabel } from "../supportLabels";
import {
  formatDensity,
  formatDisplayNumber,
  formatMaterialStress,
  formatResultMetric,
  formatResultNumber,
  lengthForUnits,
  loadValueForUnits,
  temperatureForUnits,
  type UnitSystem
} from "../unitDisplay";
import { MISSING, type ReportBoundaryFigure, type ReportRow, type ReportTable } from "./reportTypes";

const AXES = ["X", "Y", "Z"] as const;

type Vector3 = [number, number, number];

/** A stored display-model direction in the global axes the figures show. */
function globalDirection(direction: Vector3, displayModel: DisplayModel | null): Vector3 {
  if (!displayModel) return direction;
  return modelDirectionToViewerSpace(new THREE.Vector3(...direction), displayModel)
    .toArray()
    .map((component) => Math.abs(component) < 1e-9 ? 0 : component) as Vector3;
}

/** The global axis a display-model axis lies along; model rotations are quarter turns. */
function globalAxisIndex(axis: 0 | 1 | 2, displayModel: DisplayModel | null): 0 | 1 | 2 {
  const unit: Vector3 = [0, 0, 0];
  unit[axis] = 1;
  const magnitudes = globalDirection(unit, displayModel).map(Math.abs);
  return magnitudes.indexOf(Math.max(...magnitudes)) as 0 | 1 | 2;
}

function globalDimensions(displayModel: DisplayModel, dimensions: NonNullable<DisplayModel["dimensions"]>): string {
  const sizes: Vector3 = [0, 0, 0];
  [dimensions.x, dimensions.y, dimensions.z].forEach((size, axis) => {
    sizes[globalAxisIndex(axis as 0 | 1 | 2, displayModel)] = size;
  });
  return `${sizes.map((size) => formatDisplayNumber(size)).join(" × ")} ${dimensions.units}`;
}

export function geometryFilesTable(project: Project): ReportTable {
  const files = project.geometryFiles.filter((geometry) => !isSampleGeometryFile(geometry));
  return {
    headers: ["File", "Format", "Size"],
    rows: files.map((geometry) => [geometry.filename, geometryFormat(geometry.filename), geometryFileSize(geometry.metadata)]),
    emptyMessage: project.geometryFiles.length ? "Built-in sample model, no CAD file." : "No geometry file recorded."
  };
}

export function geometryRows(project: Project, displayModel: DisplayModel | null, bodyIds?: readonly string[]): ReportRow[] {
  const geometry = displayModel?.coreCloudGeometry;
  let source = "No geometry available";
  if (geometry?.kind === "sample_procedural") {
    source = `Sample model: ${humanize(geometry.sampleId ?? displayModel?.name ?? "procedural")} (procedural)`;
  } else if (geometry?.kind === "uploaded_cad") {
    source = `Uploaded CAD: ${geometry.filename ?? displayModel?.nativeCad?.filename ?? displayModel?.name ?? MISSING}`;
  } else if (geometry?.kind === "uploaded_mesh") {
    source = `Uploaded mesh: ${geometry.filename ?? displayModel?.visualMesh?.filename ?? displayModel?.name ?? MISSING}`;
  } else if (geometry?.kind === "structured_block") {
    source = geometry.sampleId
      ? `Sample model: ${humanize(geometry.sampleId)} (procedural)`
      : "Structured block (procedural proxy)";
  } else if (displayModel?.nativeCad) {
    source = `Uploaded CAD: ${displayModel.nativeCad.filename}`;
  } else if (displayModel?.visualMesh) {
    source = `Uploaded mesh: ${displayModel.visualMesh.filename}`;
  } else if (project.geometryFiles[0]?.metadata.source === "sample") {
    source = `Sample model: ${humanize(String(project.geometryFiles[0].metadata.sampleModel ?? displayModel?.name ?? "procedural"))} (procedural)`;
  }

  return [
    { label: "Source", value: source },
    { label: "Model", value: displayModel?.name ?? MISSING },
    { label: "Bodies", value: bodyIds && bodyIds.length > 1 ? String(bodyIds.length) : displayModel ? String(displayModel.bodyCount) : MISSING },
    { label: "Dimensions (X × Y × Z)", value: displayModel?.dimensions ? globalDimensions(displayModel, displayModel.dimensions) : MISSING }
  ];
}

type MaterialReportTarget = { assignment: Study["materialAssignments"][number] | undefined; target: string };


/**
 * Rows of the material tables. A per-body study on a known multi-body model
 * reports one row per body — inherited whole-model materials included — so
 * the record shows what every body was solved with.
 */
function materialReportTargets(study: Study, bodyIds: readonly string[] | undefined): MaterialReportTarget[] {
  if (bodyIds && bodyIds.length > 1 && hasPerBodyMaterialAssignments(study.materialAssignments)) {
    return bodyIds.map((bodyId) => ({ assignment: materialAssignmentForBody(study.materialAssignments, bodyId), target: bodyLabelForId(bodyId) }));
  }
  return study.materialAssignments.map((assignment) => ({
    assignment,
    target: assignment.bodyId ? bodyLabelForId(assignment.bodyId) : selectionLabel(study, assignment.selectionRef)
  }));
}

export function thermalMaterialTable(study: Study, customMaterials: Project["customMaterials"], bodyIds?: readonly string[]): ReportTable {
  return {
    headers: ["Material / target", "Thermal conductivity (W/(m K))"],
    rows: materialReportTargets(study, bodyIds).map(({ assignment, target }) => {
      if (!assignment) return [`${MISSING} / ${target}`, MISSING];
      const material = tryResolveReportMaterial(assignment.materialId, customMaterials);
      const effective = material ? effectiveMaterialProperties(material, assignment.parameters ?? {}) : undefined;
      const conductivity = effective?.thermalConductivity ?? material?.thermalConductivity;
      return [
        `${material ? reportMaterialName(material) : assignment.materialId} / ${target}`,
        typeof conductivity === "number" && Number.isFinite(conductivity) ? formatResultNumber(conductivity) : MISSING
      ];
    }),
    emptyMessage: "No material assignments recorded."
  };
}

export function materialTable(
  study: Study,
  unitSystem: UnitSystem,
  criticalLayerAxis: "x" | "y" | "z" | undefined,
  customMaterials: Project["customMaterials"],
  bodyIds?: readonly string[]
): ReportTable {
  return {
    headers: ["Material / target", "Young's modulus", "Poisson ratio", "Density", "Yield strength"],
    rows: materialReportTargets(study, bodyIds).flatMap(({ assignment, target }) => {
      if (!assignment) return [[`${MISSING} / ${target}`, MISSING, MISSING, MISSING, MISSING]];
      const material = tryResolveReportMaterial(assignment.materialId, customMaterials);
      const datasheetRow = [
        `${material ? reportMaterialName(material) : assignment.materialId} / ${target}`,
        material ? formatMaterialStress(material.youngsModulus, unitSystem) : MISSING,
        material ? String(material.poissonRatio) : MISSING,
        material ? formatDensity(material.density, "kg/m^3", unitSystem) : MISSING,
        material?.yieldStrength ? formatMaterialStress(material.yieldStrength, unitSystem) : MISSING
      ];
      if (!material) return [datasheetRow];
      // Additive processes knock properties down before the solve; report the
      // homogenized values alongside the datasheet ones so the numbers the
      // solver used are on the record.
      const process = assignmentProcess(material, assignment.parameters);
      const effective = effectiveMaterialProperties(material, assignment.parameters ?? {}, { criticalLayerAxis });
      if (!process || process.kind !== "additive" || effective === material) return [datasheetRow];
      return [datasheetRow, [
        `As analyzed (${process.shortLabel}, homogenized)`,
        formatMaterialStress(effective.youngsModulus, unitSystem),
        String(effective.poissonRatio),
        formatDensity(effective.density, "kg/m^3", unitSystem),
        Number.isFinite(effective.yieldStrength) ? formatMaterialStress(effective.yieldStrength, unitSystem) : MISSING
      ]];
    }),
    emptyMessage: "No material assignments recorded."
  };
}

export function manufacturingTable(study: Study, customMaterials: Project["customMaterials"], bodyIds?: readonly string[]): ReportTable {
  return {
    headers: ["Material / target", "Process", "Process settings"],
    rows: materialReportTargets(study, bodyIds).map(({ assignment, target: bodyTarget }) => {
      if (!assignment) return [`${MISSING} / ${bodyTarget}`, MISSING, MISSING];
      const material = tryResolveReportMaterial(assignment.materialId, customMaterials);
      const target = `${material ? reportMaterialName(material) : assignment.materialId} / ${bodyTarget}`;
      if (!material) return [target, MISSING, MISSING];
      const process = assignmentProcess(material, assignment.parameters);
      if (!process) return [target, MISSING, MISSING];
      const explicitProcess = typeof assignment.parameters?.manufacturingProcessId === "string";
      const parameters = normalizeManufacturingParameters(material, assignment.parameters ?? {});
      return [
        target,
        explicitProcess ? process.label : `${process.label} (assumed)`,
        manufacturingSettingsLabel(process, parameters)
      ];
    }),
    emptyMessage: "No material assignments recorded."
  };
}

function tryResolveReportMaterial(materialId: string, customMaterials: Project["customMaterials"]): Material | undefined {
  try {
    return resolveMaterial(materialId, customMaterials);
  } catch {
    return undefined;
  }
}

function reportMaterialName(material: Material): string {
  return (material as Material & { verification?: string }).verification === "user_supplied_unverified"
    ? `${material.name} (user-supplied, unverified)`
    : material.name;
}

function assignmentProcess(material: Material, parameters: Record<string, unknown> | undefined): ManufacturingProcess | undefined {
  const processId = normalizeManufacturingParameters(material, parameters ?? {}).manufacturingProcessId;
  return processId ? manufacturingProcessForId(processId) : undefined;
}

function manufacturingSettingsLabel(process: ManufacturingProcess, parameters: ManufacturingParameters): string {
  const buildDirection = `${(parameters.layerOrientation ?? "z").toUpperCase()} build direction`;
  if (process.settingsKind === "fdm") {
    const wallCount = parameters.wallCount ?? 1;
    return `${wallCount} ${wallCount === 1 ? "wall" : "walls"} · ${parameters.infillDensity ?? 100}% infill · ${buildDirection}`;
  }
  if (process.settingsKind === "build_direction") return buildDirection;
  return process.description;
}

function selectionLabel(study: Study, selectionRef: string): string {
  return study.namedSelections.find((selection) => selection.id === selectionRef)?.name ?? selectionRef ?? MISSING;
}

/** Multi-face BCs (Decision 2): primary + extras render as "A + B". */
function selectionLabels(study: Study, selectionRef: string, selectionRefs?: string[]): string {
  const refs = [selectionRef, ...(selectionRefs ?? [])].filter((ref) => typeof ref === "string" && ref.length > 0);
  return [...new Set(refs)].map((ref) => selectionLabel(study, ref)).join(" + ");
}

// Sample geometry "files" are display names only — no CAD data exists, so the
// report must not present them as customer CAD that was meshed.
function isSampleGeometryFile(geometry: Project["geometryFiles"][number]): boolean {
  return geometry.metadata.source === "sample" || typeof geometry.metadata.sampleModel === "string";
}

function geometryFormat(filename: string): string {
  const extension = filename.split(".").pop()?.toUpperCase();
  if (extension === "STP") return "STEP";
  return extension || MISSING;
}

function geometryFileSize(metadata: Record<string, unknown>): string {
  const embedded = metadata.embeddedModel;
  const embeddedSize = embedded && typeof embedded === "object" ? Number((embedded as { size?: unknown }).size) : Number.NaN;
  const bytes = [embeddedSize, Number(metadata.originalSize), Number(metadata.size)].find((candidate) => Number.isFinite(candidate) && candidate >= 0);
  if (bytes === undefined) return MISSING;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function humanize(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

export function supportTable(study: Study, displayModel: DisplayModel | null, unitSystem: UnitSystem): ReportTable {
  return {
    headers: ["Label", "Support", "Target"],
    rows: study.constraints.map((support, index) => [
      supportDisplayLabel(support, supportOrdinal(study.constraints, index)),
      supportDescription(support, displayFacesForEntry(study, displayModel ?? undefined, support), displayModel, unitSystem),
      selectionLabels(study, support.selectionRef, support.selectionRefs)
    ]),
    emptyMessage: "No supports recorded."
  };
}

/** Position among supports sharing its label prefix, as the panel and the viewer number them. */
function supportOrdinal(constraints: readonly Constraint[], index: number): number {
  const prefix = (support: Constraint) => supportDisplayLabel({ type: support.type }, 0);
  return constraints.slice(0, index + 1).filter((support) => prefix(support) === prefix(constraints[index]!)).length;
}

function supportDescription(support: Constraint, faces: readonly DisplayFace[], displayModel: DisplayModel | null, unitSystem: UnitSystem): string {
  const structural = structuralSupportDescription(
    supportInGlobalAxes(support, displayModel),
    faces.map((face) => ({ ...face, normal: globalDirection(face.normal, displayModel) })),
    unitSystem
  );
  if (structural) return structural;
  const value = Number(support.parameters.value ?? 0);
  if (support.type === "prescribed_temperature") {
    const temperature = temperatureForUnits(value, "°C", unitSystem);
    return `Prescribed temperature, ${formatDisplayNumber(temperature.value)} ${temperature.units}`;
  }
  const displacement = lengthForUnits(value, "mm", unitSystem);
  return `Prescribed displacement, ${formatDisplayNumber(displacement.value)} ${displacement.units} along ${String(support.parameters.component ?? "z").toUpperCase()}`;
}

/** Fixed components are stored per display axis; the solve holds the global ones they map to. */
function supportInGlobalAxes(support: Constraint, displayModel: DisplayModel | null): Constraint {
  if (support.type !== "fixed" || support.parameters.components === undefined) return support;
  const held = new Set<SupportComponent>(fixedSupportComponents(support).map((component) =>
    SUPPORT_COMPONENTS[globalAxisIndex(SUPPORT_COMPONENTS.indexOf(component) as 0 | 1 | 2, displayModel)]!));
  return { ...support, parameters: { ...support.parameters, components: SUPPORT_COMPONENTS.filter((component) => held.has(component)) } };
}

export function loadTable(study: Study, displayModel: DisplayModel | null, unitSystem: UnitSystem): ReportTable {
  const cases = study.type === "static_stress" || study.type === "dynamic_structural" ? study.loadCases ?? [] : [];
  const showCase = cases.length > 1;
  return {
    headers: ["Label", "Load", "Magnitude", "Direction", "Target", ...(showCase ? ["Load case"] : [])],
    rows: study.loads.map((load, index) => [
      storedEntryLabel(load) ?? `L${index + 1}`,
      loadTypeLabel(load.type),
      loadMagnitude(load, unitSystem),
      loadDirection(load, displayFacesForEntry(study, displayModel ?? undefined, load)[0], displayModel),
      load.type === "bolt_preload" && typeof load.parameters.secondarySelectionRef === "string"
        ? `${selectionLabels(study, load.selectionRef, load.selectionRefs)} and ${selectionLabel(study, load.parameters.secondarySelectionRef)}`
        : selectionLabels(study, load.selectionRef, load.selectionRefs),
      ...(showCase ? [cases.filter((loadCase) => loadCase.loadIds.includes(load.id)).map((loadCase) => loadCase.enabled ? loadCase.name : `${loadCase.name} (not solved)`).join(", ") || "None"] : [])
    ]),
    emptyMessage: study.type === "modal_analysis" ? "Loads are not used in modal analysis." : "No loads recorded."
  };
}

function loadTypeLabel(type: Load["type"]): string {
  switch (type) {
    case "force": return "Face force (total)";
    case "pressure": return "Pressure";
    case "surface_traction": return "Surface traction";
    case "volume_force": return "Volume force";
    case "remote_force": return "Remote force (distributed over the face)";
    case "bolt_preload": return "Equivalent bolt preload (bonded, linear)";
    case "gravity": return "Payload mass";
    case "heat_flux": return "Surface heat flux";
    case "heat_generation": return "Volumetric heat generation";
  }
}

function loadMagnitude(load: Load, unitSystem: UnitSystem): string {
  const stored = Number(load.parameters.value);
  if (!Number.isFinite(stored)) return MISSING;
  const converted = loadValueForUnits(stored, typeof load.parameters.units === "string" ? load.parameters.units : unitsForLoadType(load.type), unitSystem);
  const magnitude = formatResultMetric(converted.value, converted.units);
  if (load.type !== "gravity") return magnitude;
  const weight = loadValueForUnits(equivalentForceForLoad(load), "N", unitSystem);
  return `${magnitude} (${formatResultMetric(weight.value, weight.units)} weight)`;
}

function loadDirection(load: Load, face: DisplayFace | undefined, displayModel: DisplayModel | null): string {
  if (load.type === "heat_generation") return "Whole volume";
  if (load.type === "heat_flux") return Number(load.parameters.value) < 0 ? "Out of the part" : "Into the part";
  const stored = load.parameters.direction;
  if (!isVector3(stored)) return MISSING;
  const direction = globalDirection(stored, displayModel);
  const axis = direction.findIndex((component) => Math.abs(Math.abs(component) - 1) < 1e-6);
  const global = axis >= 0
    ? `Global ${direction[axis]! < 0 ? "-" : "+"}${AXES[axis]}`
    : `(${direction.map((component) => component.toFixed(3)).join(", ")})`;
  if (load.type === "bolt_preload") return `Clamping along ${global}`;
  if (face && alignment(stored, face.normal) > ALIGNED) return `${global}, out of the face`;
  return face && alignment(stored, face.normal) < -ALIGNED ? `${global}, into the face` : global;
}

const ALIGNED = 1 - 1e-6;

/** Cosine of the angle between two directions. */
function alignment(left: Vector3, right: Vector3): number {
  return new THREE.Vector3(...left).normalize().dot(new THREE.Vector3(...right).normalize());
}

function isVector3(value: unknown): value is Vector3 {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === "number" && Number.isFinite(item)) && value.some((item) => item !== 0);
}

export function boundaryFigureData(study: Study, png: string | undefined): ReportBoundaryFigure {
  const names = [study.constraints.length ? "Supports" : "", study.loads.length && study.type !== "modal_analysis" ? "Loads" : ""].filter(Boolean);
  const showsArrows = study.loads.some((load) => load.type !== "gravity" && load.type !== "heat_flux" && load.type !== "heat_generation") && study.type !== "modal_analysis";
  const hasPayload = study.loads.some((load) => load.type === "gravity") && study.type !== "modal_analysis";
  return {
    title: study.type === "steady_state_thermal" ? "Thermal boundary conditions on the model" : "Boundary conditions on the model",
    ...(png ? { png } : {}),
    unavailableLabel: "The 3D view did not provide this image.",
    caption: [
      "Undeformed model.",
      names.length ? `Labels match the ${names.join(" and ")} table${names.length > 1 ? "s" : ""} below.` : "",
      showsArrows ? "Arrows show the direction of each load." : "",
      hasPayload ? "Payload masses are marked at the payload body." : ""
    ].filter(Boolean).join(" ")
  };
}

/** One line under the cover title: model, material and load. More than one of each is counted, not listed. */
export function coverContextLine(input: { project: Project; study: Study; displayModel: DisplayModel | null; unitSystem: UnitSystem }): string {
  const { study } = input;
  const more = (count: number) => (count > 1 ? ` (+${count - 1} more)` : "");
  const assignments = study.materialAssignments;
  const firstMaterial = assignments[0] ? tryResolveReportMaterial(assignments[0].materialId, input.project.customMaterials) : undefined;
  const material = assignments[0]
    ? `${firstMaterial ? reportMaterialName(firstMaterial) : assignments[0].materialId}${more(assignments.length)}`
    : "No material";
  const [firstLoad] = study.loads;
  const load = study.type === "modal_analysis"
    ? "Free vibration"
    : firstLoad
      ? `${[loadMagnitude(firstLoad, input.unitSystem), loadTypeLabel(firstLoad.type).toLowerCase()].filter((part) => part !== MISSING).join(" ")}${more(study.loads.length)}`
      : "No loads";
  return [input.displayModel?.name || input.project.name, material, load].join(" · ");
}
