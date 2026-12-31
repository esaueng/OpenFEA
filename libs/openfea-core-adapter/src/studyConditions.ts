// Turns a study's supports, loads and connections into Core conditions on a
// solver mesh. This is the only translator: meshing uses the same face
// resolution to check a new mesh, and every run applies the study's current
// entries, never ones stored with the mesh.
import {
  bearingPressureOnModel,
  connectedComponents,
  deriveFixedSupportNodeSetFromSurface,
  symmetrySupportAxisForFacets,
  type LoadJson,
  type OpenFEAModelJson,
  type SurfaceFacetJson,
  type SurfaceSetJson
} from "@openfea/core";
import type { Constraint, Diagnostic, DisplayModel, Load, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS, STUDY_TYPES, selectionRefsFor } from "@openfea/study-core";
import { foundationModulusToSolverUnits, pressureToSolverStress, type SolverUnitSystem } from "@openfea/units";
import { STANDARD_GRAVITY } from "./backend";
import { loadLabel, supportLabel } from "./entryLabels";
import { createSurfaceSetResolver, type SelectionMappingDiagnostic, type SelectionMappingRole, type SurfaceSetResolver } from "./faceMapping";
import {
  displayDirectionToSolverFrame,
  displayModelUsesUprightSolverFrame,
  displayPointToSolverFrame,
  dot,
  normalize,
  solverFixedSupportComponents,
  vector3,
  type DisplayFrameTransform,
  type Vec3
} from "./frames";
import { pressureActionForLoad } from "./pressureAction";

/**
 * Where a payload object left out of the mesh rests on the meshed body. The
 * load keeps its own selection in the study; `payloadKey` says which payload
 * and direction the contact face was found for.
 */
export type PayloadContact = { loadId: string; payloadKey: string; faceId: string };

export const PRESSURE_AS_TRACTION_DIAGNOSTIC_ID = "pressure-as-traction";
export const ONE_SIDED_BEARING_DIAGNOSTIC_ID = "one-sided-bearing";
/** Every note about how a load was applied. An envelope repeats those of its cases. */
export const LOAD_DIAGNOSTIC_IDS: ReadonlySet<string> = new Set([PRESSURE_AS_TRACTION_DIAGNOSTIC_ID, ONE_SIDED_BEARING_DIAGNOSTIC_ID]);

export type StudyMeshContext = {
  model: OpenFEAModelJson;
  /** Uploaded geometry only: how the viewer frame, which stores picked points, relates to solver coordinates. */
  displayFrame?: DisplayFrameTransform;
  payloadContacts?: readonly PayloadContact[];
  /** Temperature at every node of this mesh (°C) from each thermal study a temperature load reads, by study id. */
  nodalTemperatures?: ReadonlyMap<string, readonly number[]>;
};

export type StudyConditions = Required<Pick<OpenFEAModelJson, "surfaceSets" | "elementSets" | "nodeSets" | "boundaryConditions" | "loads" | "meshConnections">> & {
  coreLoadNameByStudyLoadId: ReadonlyMap<string, string>;
  selectionMapping: SelectionMappingDiagnostic[];
  /** Approximations made while applying a load, by study load id, for the summaries of the cases that use it. */
  diagnosticsByLoadId: ReadonlyMap<string, readonly Diagnostic[]>;
};

export function payloadContactKey(load: Pick<Load, "parameters">): string {
  const payload = load.parameters.payloadObject as { id?: unknown } | undefined;
  return JSON.stringify([typeof payload?.id === "string" ? payload.id : null, normalize(vector3(load.parameters.direction))]);
}

/**
 * Resolves every support, load and connection face of the study on the mesh.
 * Throws the same error a run would, so a mesh that cannot carry the study is
 * refused when it is generated.
 */
export function mapStudySelections(study: Study, context: StudyMeshContext): SelectionMappingDiagnostic[] {
  const surfaces = createSurfaceSetResolver(context.model, study);
  for (const constraint of study.constraints) {
    const label = supportLabel(study, constraint);
    const surfaceSet = surfaces.resolve(label, "fixed_support", selectionRefsFor(constraint));
    if (constraint.type === "symmetry") symmetryComponent(label, context.model, surfaceSet.facets);
  }
  if (STUDY_TYPES[study.type].usesLoads) {
    for (const load of study.loads) {
      if (LOAD_DEFINITIONS[load.type].selection === "body") continue;
      resolveLoadSurface(study, load, context, surfaces);
      if (load.type === "bolt_preload") resolvePreloadReaction(study, load, surfaces);
    }
  }
  connectionsOnMesh(study, context.model, surfaces);
  return surfaces.mappings;
}

export function studyConditionsOnMesh(study: Study, displayModel: DisplayModel, context: StudyMeshContext): StudyConditions {
  const { model } = context;
  const surfaces = createSurfaceSetResolver(model, study);
  const elementSets = [...model.elementSets];
  const diagnosticsByLoadId = new Map<string, readonly Diagnostic[]>();
  const { nodeSets, boundaryConditions } = supportsOnMesh(study, displayModel, model, surfaces);
  const loads: LoadJson[] = [];
  const coreLoadNameByStudyLoadId = new Map<string, string>();
  // Free vibration takes no loads; a modal study may still list them.
  for (const [index, load] of (STUDY_TYPES[study.type].usesLoads ? study.loads : []).entries()) {
    const coreLoad = loadOnMesh(study, load, index, displayModel, context, surfaces, elementSets, diagnosticsByLoadId);
    if (!coreLoad) continue;
    loads.push(coreLoad);
    coreLoadNameByStudyLoadId.set(load.id, coreLoad.name);
  }
  const meshConnections = connectionsOnMesh(study, model, surfaces);
  return {
    surfaceSets: surfaces.surfaceSets,
    elementSets,
    nodeSets,
    boundaryConditions,
    loads,
    meshConnections,
    coreLoadNameByStudyLoadId,
    selectionMapping: surfaces.mappings,
    diagnosticsByLoadId
  };
}

/** True when the load does something: it has a magnitude and, where its type needs one, a direction. */
export function loadActs(load: Load): boolean {
  const value = load.parameters.value;
  if (load.type === "temperature") return thermalSourceOf(load) !== undefined || (value !== undefined && value !== load.parameters.referenceTemperature);
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return false;
  return load.type === "pressure" || normalize(vector3(load.parameters.direction)) !== null;
}

/** The thermal study a temperature load takes its temperatures from. */
export function thermalSourceOf(load: Load): string | undefined {
  const source = load.type === "temperature" ? load.parameters.sourceStudyId : undefined;
  return typeof source === "string" && source ? source : undefined;
}

function supportsOnMesh(
  study: Study,
  displayModel: DisplayModel,
  model: OpenFEAModelJson,
  surfaces: SurfaceSetResolver
): Pick<StudyConditions, "nodeSets" | "boundaryConditions"> {
  const solverUnits = solverUnitsOf(model);
  const nodeSets = model.nodeSets.filter((set) => !/^fixedNodes\d+$/.test(set.name));
  const boundaryConditions: OpenFEAModelJson["boundaryConditions"] = [];

  for (const [index, constraint] of study.constraints.entries()) {
    const label = supportLabel(study, constraint);
    const surfaceSet = surfaces.resolve(label, "fixed_support", selectionRefsFor(constraint));
    const nodeSetFor = () => {
      const nodeSet = deriveFixedSupportNodeSetFromSurface(`fixedNodes${index}`, surfaceSet.name, { ...model, surfaceSets: surfaces.surfaceSets });
      nodeSets.push(nodeSet);
      return nodeSet.name;
    };
    switch (constraint.type) {
      case "fixed":
        boundaryConditions.push({ name: `fixedSupport${index}`, type: "fixed", nodeSet: nodeSetFor(), components: solverFixedSupportComponents(constraint, displayModel) });
        break;
      case "symmetry":
        boundaryConditions.push({ name: `symmetrySupport${index}`, type: "fixed", nodeSet: nodeSetFor(), components: [symmetryComponent(label, model, surfaceSet.facets)] });
        break;
      case "elastic_support": {
        // Winkler foundation (plan 036 R1.5): study values are N/m^3.
        boundaryConditions.push({
          name: `elasticSupport${index}`,
          type: "elasticSupport",
          surfaceSet: surfaceSet.name,
          normalStiffness: foundationModulusToSolverUnits(requiredNumber(constraint, label, "normal stiffness", "normalStiffness"), solverUnits),
          tangentialStiffness: foundationModulusToSolverUnits(requiredNumber(constraint, label, "tangential stiffness", "tangentialStiffness"), solverUnits)
        });
        break;
      }
      case "prescribed_displacement": {
        const component = constraint.parameters.component;
        if (component !== "x" && component !== "y" && component !== "z") throw new Error(`${label}: choose the direction to displace the face in.`);
        const valueMm = requiredNumber(constraint, label, "displacement");
        boundaryConditions.push({
          name: `prescribedDisplacement${index}`,
          type: "prescribedDisplacement",
          nodeSet: nodeSetFor(),
          component,
          value: solverUnits === "mm-N-s-MPa" ? valueMm : valueMm / 1000
        });
        break;
      }
      case "prescribed_temperature":
        boundaryConditions.push({ name: `prescribedTemperature${index}`, type: "prescribedTemperature", nodeSet: nodeSetFor(), value: requiredNumber(constraint, label, "temperature") });
        break;
      case "convection": {
        const coefficient = requiredNumber(constraint, label, "heat transfer coefficient", "coefficient");
        boundaryConditions.push({
          name: `convection${index}`,
          type: "convection",
          surfaceSet: surfaceSet.name,
          coefficient: solverUnits === "mm-N-s-MPa" ? coefficient / 1e6 : coefficient,
          ambientTemperature: requiredNumber(constraint, label, "fluid temperature", "ambientTemperature")
        });
        break;
      }
      case "unsupported":
        throw new Error(`${label}: this support type cannot be solved.`);
      default:
        return unhandled(constraint.type);
    }
  }
  return { nodeSets, boundaryConditions };
}

/** Symmetry/roller (plan 036 R1.4): the face normal picks the constrained component; a face off every axis is rejected. */
function symmetryComponent(label: string, model: OpenFEAModelJson, facetIds: readonly number[]): "x" | "y" | "z" {
  const ids = new Set(facetIds);
  const axis = symmetrySupportAxisForFacets(model.nodes.coordinates, (model.surfaceFacets ?? []).filter((facet) => ids.has(facet.id)));
  if (!axis.ok) throw new Error(`${label}: ${axis.message}`);
  return axis.component;
}

function loadOnMesh(
  study: Study,
  load: Load,
  index: number,
  displayModel: DisplayModel,
  context: StudyMeshContext,
  surfaces: SurfaceSetResolver,
  elementSets: OpenFEAModelJson["elementSets"],
  diagnosticsByLoadId: Map<string, readonly Diagnostic[]>
): LoadJson | undefined {
  const { model } = context;
  const label = loadLabel(study, load);
  const solverUnits = solverUnitsOf(model);
  const mm = solverUnits === "mm-N-s-MPa";
  const solverDirection = () => {
    const direction = normalize(vector3(load.parameters.direction));
    if (!direction) throw new Error(`${label}: choose a direction for the load.`);
    return displayDirectionToSolverFrame(direction, displayModel);
  };

  // Heat flux and generation are signed: a negative value removes heat.
  if (load.type === "heat_generation") {
    const raw = requiredNumber(load, label, "heat generation");
    const generation = perVolumeInSolverUnits(raw, load.parameters.units, "w/m^3", "w/mm^3", mm);
    return { name: `volumetricHeatGeneration${index}`, type: "volumetricHeatGeneration", elementSet: elementSetForSelection(label, model, elementSets, study, displayModel, load.selectionRef).name, generation };
  }
  if (load.type === "heat_flux") {
    const raw = requiredNumber(load, label, "heat flux");
    const units = normalizedUnits(load.parameters.units, "w/m^2");
    const flux = mm ? (units === "w/mm^2" ? raw : raw / 1e6) : (units === "w/mm^2" ? raw * 1e6 : raw);
    return { name: `surfaceHeatFlux${index}`, type: "surfaceHeatFlux", surfaceSet: resolveLoadSurface(study, load, context, surfaces).name, flux };
  }

  if (load.type === "temperature") {
    const referenceTemperature = requiredNumber(load, label, "stress-free temperature", "referenceTemperature");
    const source = thermalSourceOf(load);
    const nodal = source === undefined ? undefined : context.nodalTemperatures?.get(source);
    // Without the thermal result the part keeps its stress-free temperature; every solve provides it first.
    const temperature = source === undefined ? requiredNumber(load, label, "temperature") : nodal ? [...nodal] : referenceTemperature;
    return { name: `temperature${index}`, type: "temperature", temperature, referenceTemperature };
  }

  const magnitude = requiredNumber(load, label, "load value");
  if (magnitude < 0) throw new Error(`${label}: enter a positive value and set its sense with the direction.`);
  const surfaceSet = load.type === "volume_force" ? undefined : resolveLoadSurface(study, load, context, surfaces);
  // A zero load does nothing in any direction.
  if (magnitude === 0) return undefined;

  if (load.type === "volume_force") {
    const direction = solverDirection();
    const elementSet = elementSetForSelection(label, model, elementSets, study, displayModel, load.selectionRef);
    const density = forceDensityNewtonsPerCubicMeter(magnitude, load.parameters.units);
    return { name: `bodyForceDensity${index}`, type: "bodyForceDensity", elementSet: elementSet.name, forceDensity: scaled(direction, mm ? density / 1e9 : density) };
  }
  if (!surfaceSet) throw new Error(`${label} has no face selected. Pick a face for it.`);

  switch (load.type) {
    case "force":
      return { name: `appliedForce${index}`, type: "surfaceForce", surfaceSet: surfaceSet.name, totalForce: scaled(solverDirection(), magnitude) };
    case "gravity":
      return { name: `payloadGravity${index}`, type: "surfaceForce", surfaceSet: surfaceSet.name, totalForce: scaled(solverDirection(), magnitude * STANDARD_GRAVITY) };
    case "surface_traction":
      return { name: `surfaceTraction${index}`, type: "surfaceTraction", surfaceSet: surfaceSet.name, traction: scaled(solverDirection(), pressureToSolverStress(magnitude, load.parameters.units, solverUnits)) };
    case "pressure": {
      const pressure = pressureToSolverStress(magnitude, load.parameters.units, solverUnits);
      const stored = vector3(load.parameters.direction);
      const facetById = new Map((model.surfaceFacets ?? []).map((facet) => [facet.id, facet]));
      const facetsFor = (ids: readonly number[]): SurfaceFacetJson[] => ids.flatMap((id) => facetById.get(id) ?? []);
      const action = pressureActionForLoad({
        direction: stored ? displayDirectionToSolverFrame(stored, displayModel) : null,
        directionMode: load.parameters.directionMode,
        facets: facetsFor(surfaceSet.facets),
        primaryFacets: facetsFor(surfaces.primaryFacets(selectionRefsFor(load)))
      });
      if (action.kind === "normal") {
        return { name: `pressure${index}`, type: "pressure", surfaceSet: surfaceSet.name, pressure: action.sense * pressure };
      }
      diagnosticsByLoadId.set(load.id, [tractionWarning(label, load)]);
      return { name: `pressure${index}`, type: "surfaceTraction", surfaceSet: surfaceSet.name, traction: scaled(action.direction, pressure) };
    }
    case "remote_force": {
      const remotePoint = vector3(load.parameters.remotePoint);
      if (!remotePoint) throw new Error(`${label}: enter the point the remote force acts at.`);
      return {
        name: `remoteForce${index}`,
        type: "remoteForce",
        surfaceSet: surfaceSet.name,
        totalForce: scaled(solverDirection(), magnitude),
        remotePoint: remotePointInSolverFrame(label, remotePoint, displayModel, context)
      };
    }
    case "bearing_load": {
      const totalForce = scaled(solverDirection(), magnitude);
      const pressure = bearingPressureOnModel(model, surfaceSet.facets, totalForce);
      if (!pressure.ok) throw new Error(`${label} ${pressure.problem.message}.`);
      const { sidewaysForce } = pressure.bearing;
      if (sidewaysForce) diagnosticsByLoadId.set(load.id, [oneSidedBearingNote(label, Math.hypot(...sidewaysForce) / magnitude)]);
      return { name: `bearingLoad${index}`, type: "bearingLoad", surfaceSet: surfaceSet.name, totalForce };
    }
    case "bolt_preload":
      if (study.type !== "static_stress" && study.type !== "linear_buckling") throw new Error("A bolt preload applies to static stress and buckling studies only.");
      return {
        name: `equivalentBoltPreload${index}`,
        type: "equivalentBoltPreload",
        surfaceSetA: surfaceSet.name,
        surfaceSetB: resolvePreloadReaction(study, load, surfaces).name,
        axis: solverDirection(),
        preloadForce: magnitude
      };
    case "unsupported":
      throw new Error(`${label}: this load type cannot be solved.`);
    default:
      return unhandled(load.type);
  }
}

function resolveLoadSurface(study: Study, load: Load, context: StudyMeshContext, surfaces: SurfaceSetResolver): SurfaceSetJson {
  const label = loadLabel(study, load);
  const contact = context.payloadContacts?.find((candidate) => candidate.loadId === load.id && candidate.payloadKey === payloadContactKey(load));
  return surfaces.resolve(label, "load_surface", contact ? [contact.faceId] : selectionRefsFor(load));
}

function resolvePreloadReaction(study: Study, load: Load, surfaces: SurfaceSetResolver): SurfaceSetJson {
  const label = loadLabel(study, load);
  const opposing = load.parameters.secondarySelectionRef;
  if (typeof opposing !== "string" || !opposing || selectionRefsFor(load).includes(opposing)) {
    throw new Error(`${label}: a bolt preload needs another face to pull against.`);
  }
  return surfaces.resolve(label, "load_surface", [opposing]);
}

function connectionsOnMesh(study: Study, model: OpenFEAModelJson, surfaces: SurfaceSetResolver): NonNullable<OpenFEAModelJson["meshConnections"]> {
  const role: SelectionMappingRole = "load_surface";
  const connections = (study.contacts ?? []).flatMap((connection, index) => {
    // A Boolean fuse already joined the bodies before meshing, and its
    // interface faces may be gone.
    if (connection.type === "fuse") return [];
    const label = `${connection.type === "tie" ? "Tie" : "Contact"} ${index + 1}`;
    return [{
      label,
      source: surfaces.resolve(label, role, [connection.source]),
      target: surfaces.resolve(label, role, [connection.target]),
      connection
    }];
  });
  assertConnectionsJoinMesh(model, connections);
  return connections.map(({ connection, source, target }) => ({
    type: connection.type === "tie" ? "tie" : "contact",
    source: source.name,
    target: target.name,
    ...(connection.type === "contact" ? { formulation: "frictionless" as const, kinematics: "small_sliding" as const } : {}),
    // Only a static study can let faces part; every other analysis is linear and holds them together.
    ...(connection.type === "contact" && connection.separation && study.type === "static_stress"
      ? { separation: true, ...(connection.frictionCoefficient ? { frictionCoefficient: connection.frictionCoefficient } : {}) }
      : {}),
    ...(connection.searchTolerance !== undefined ? { searchTolerance: connection.searchTolerance } : {}),
    ...(connection.penaltyScale !== undefined ? { penaltyScale: connection.penaltyScale } : {})
  }));
}

/** Every separate piece of the mesh must be reachable through ties and contacts. */
function assertConnectionsJoinMesh(
  model: OpenFEAModelJson,
  connections: ReadonlyArray<{ label: string; source: SurfaceSetJson; target: SurfaceSetJson }>
): void {
  const { componentCount, elementComponentIds } = connectedComponents({ elementBlocks: model.elementBlocks });
  if (componentCount === 1) return;
  if (!connections.length) {
    throw new Error(`The mesh has ${componentCount} separate pieces. Fuse the bodies, or join them with ties or contacts.`);
  }
  const facetById = new Map((model.surfaceFacets ?? []).map((facet) => [facet.id, facet]));
  const pieceOf = (label: string, set: SurfaceSetJson): number => {
    const pieces = new Set(set.facets.flatMap((facetId) => {
      const element = facetById.get(facetId)?.element;
      return element === undefined ? [] : [elementComponentIds[element]!];
    }));
    if (pieces.size !== 1) throw new Error(`${label}: each side must lie on one body.`);
    return [...pieces][0]!;
  };
  const parent = Array.from({ length: componentCount }, (_value, piece) => piece);
  const rootOf = (piece: number): number => {
    let root = piece;
    while (parent[root] !== root) root = parent[root]!;
    return root;
  };
  for (const { label, source, target } of connections) {
    const from = pieceOf(label, source);
    const to = pieceOf(label, target);
    if (from === to) throw new Error(`${label}: both sides lie on the same body.`);
    parent[rootOf(to)] = rootOf(from);
  }
  const joined = parent.filter((_value, piece) => rootOf(piece) === rootOf(0)).length;
  if (joined !== componentCount) {
    throw new Error(`The ties and contacts join ${joined} of the ${componentCount} separate pieces of the mesh. Connect every body, or fuse the bodies that belong together.`);
  }
}

/**
 * Names the outer faces of a mesh whose facets carry no CAD face id (the
 * structured block) by display face: all boundary facets that face its way,
 * or only those under the part that rests on it.
 */
export function displayFaceSurfaceSets(surfaceFacets: readonly SurfaceFacetJson[], displayModel: DisplayModel): SurfaceSetJson[] {
  return displayModel.faces.flatMap((face) => {
    const normal = normalize(displayDirectionToSolverFrame(face.normal, displayModel));
    if (!normal) return [];
    const contact = blockContactLength(face.id, displayModel);
    const facets = surfaceFacets
      .filter((facet) => facet.normal && dot(facet.normal, normal) > BLOCK_FACE_NORMAL_AGREEMENT)
      .filter((facet) => !contact || (facet.center && facet.center[0] >= contact[0] && facet.center[0] <= contact[1]))
      .map((facet) => facet.id);
    return facets.length ? [{ name: face.id, facets }] : [];
  });
}

/** The stretch along the block, in metres, that `contactLength` of the face's surface descriptor gives in the block's own units. */
function blockContactLength(faceId: string, displayModel: DisplayModel): [number, number] | null {
  const geometry = displayModel.coreCloudGeometry;
  const surfaces = geometry?.descriptor?.surfaces;
  if (geometry?.kind !== "structured_block" || !surfaces || typeof surfaces !== "object") return null;
  const surface = (Object.values(surfaces) as Array<{ sourceFaceId?: unknown; contactLength?: unknown } | null>).find((candidate) => candidate?.sourceFaceId === faceId);
  const range = surface?.contactLength;
  if (!Array.isArray(range) || range.length !== 2 || !range.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  const metres = geometry.units === "m" ? 1 : 0.001;
  return [range[0] * metres, range[1] * metres];
}

const BLOCK_FACE_NORMAL_AGREEMENT = Math.cos(Math.PI / 180);

function remotePointInSolverFrame(label: string, point: Vec3, displayModel: DisplayModel, context: StudyMeshContext): Vec3 {
  const scale = solverUnitsOf(context.model) === "mm-N-s-MPa" ? 1000 : 1;
  if (displayModelUsesUprightSolverFrame(displayModel)) {
    const metres = displayPointToSolverFrame(point, displayModel);
    if (!metres) throw new Error(`${label}: where the remote point lies on the part is not known. Upload the part again.`);
    return metres.map((value) => value * scale) as Vec3;
  }
  const frame = context.displayFrame;
  if (!frame) throw new Error(`${label}: the mesh does not say where the remote point lies. Generate the mesh again.`);
  return point.map((value, axis) => (value - frame.offset[axis]!) / frame.scale) as Vec3;
}

function tractionWarning(label: string, load: Load): Diagnostic {
  const mode = load.parameters.directionMode;
  const direction = typeof mode === "string" && /^[+-]?[xyz]$/i.test(mode) ? ` (${mode.toUpperCase()})` : "";
  return {
    id: PRESSURE_AS_TRACTION_DIAGNOSTIC_ID,
    severity: "warning",
    source: "solver",
    message: `${label}: this pressure has a fixed direction${direction} that is not at right angles to its faces, so it was applied as a traction in that direction over the whole face. Set its direction to "Into the face" for an ordinary pressure.`,
    suggestedActions: []
  };
}

function oneSidedBearingNote(label: string, sideways: number): Diagnostic {
  return {
    id: ONE_SIDED_BEARING_DIAGNOSTIC_ID,
    severity: "warning",
    source: "solver",
    message: `${label}: the part ends at the plane through the axis and the load, so it was taken for half of a symmetric part. The pressure also pushes sideways with ${Math.round(100 * sideways)}% of the force, which the symmetry support on that plane has to take. If this is the whole part, turn the load towards the middle of the face.`,
    suggestedActions: []
  };
}

function elementSetForSelection(
  label: string,
  model: OpenFEAModelJson,
  elementSets: OpenFEAModelJson["elementSets"],
  study: Study,
  displayModel: DisplayModel,
  selectionRef: string
): OpenFEAModelJson["elementSets"][number] {
  const selection = study.namedSelections.find((candidate) => candidate.id === selectionRef);
  const candidateNames = new Set([
    selectionRef,
    selection?.name ?? "",
    ...(selection?.geometryRefs.flatMap((ref) => [ref.entityId, ref.label]) ?? [])
  ].filter(Boolean).map(normalizedSelectionName));
  const existing = elementSets.find((set) => candidateNames.has(normalizedSelectionName(set.name)));
  if (existing?.elements.length) return existing;
  if (displayModel.bodyCount !== 1) {
    throw new Error(`${label}: its body is not in the mesh. Generate the mesh again.`);
  }
  const allElements = elementSets.find((set) => set.name === "allElements" || set.name === "all");
  if (allElements?.elements.length) return allElements;
  const count = model.elementBlocks.reduce((total, block) => total + block.connectivity.length / (block.type === "Tet10" ? 10 : 4), 0);
  const all = { name: "allElements", elements: Array.from({ length: count }, (_value, element) => element) };
  elementSets.push(all);
  return all;
}

function normalizedSelectionName(value: string): string {
  const collapsed = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
  let start = 0;
  let end = collapsed.length;
  while (start < end && collapsed.charCodeAt(start) === 0x5f) start += 1;
  while (end > start && collapsed.charCodeAt(end - 1) === 0x5f) end -= 1;
  return collapsed.slice(start, end);
}

function requiredNumber(entry: Constraint | Load, label: string, quantity: string, parameter = "value"): number {
  const value = entry.parameters[parameter];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label}: enter a number for the ${quantity}.`);
  return value;
}

function normalizedUnits(units: unknown, fallback: string): string {
  return typeof units === "string" ? units.toLowerCase().replace(/³/g, "^3").replace(/²/g, "^2") : fallback;
}

function perVolumeInSolverUnits(value: number, units: unknown, perM3: string, perMm3: string, mm: boolean): number {
  const isPerMm3 = normalizedUnits(units, perM3) === perMm3;
  if (mm) return isPerMm3 ? value : value / 1e9;
  return isPerMm3 ? value * 1e9 : value;
}

export function forceDensityNewtonsPerCubicMeter(value: number, units: unknown): number {
  switch (normalizedUnits(units, "n/m^3")) {
    case "kn/m^3": return value * 1_000;
    case "n/mm^3": return value * 1_000_000_000;
    case "lbf/in^3": return value * 271_447.14116097;
    default: return value;
  }
}

function solverUnitsOf(model: Pick<OpenFEAModelJson, "coordinateSystem">): SolverUnitSystem {
  return model.coordinateSystem?.solverUnits === "mm-N-s-MPa" ? "mm-N-s-MPa" : "m-N-s-Pa";
}

function scaled(vector: Vec3, magnitude: number): Vec3 {
  return [vector[0] * magnitude, vector[1] * magnitude, vector[2] * magnitude];
}

function unhandled(value: never): never {
  throw new Error(`Unhandled study entry type: ${String(value)}`);
}
