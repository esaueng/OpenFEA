/** The Core model of a study: its mesh, materials, supports and loads. Runs no solver. */
import { elasticSupportStiffness } from "@openfea/schema/supports";
import {
  connectedComponents,
  elevateTet4MeshToTet10,
  validateModelJson,
  volumeMeshToModelJson,
  OPENFEA_MODEL_SCHEMA_VERSION,
  type OpenFEAModelJson,
  type StepJson
} from "@openfea/core";
import {
  addDistinctMaterial,
  bodyIdFromElementBlockName,
  bodyLabelForId,
  effectiveMaterialProperties,
  bodiesDifferInMaterial,
  materialAssignmentForBody,
  resolveMaterial
} from "@openfea/materials";
import {
  MAX_MODE_COUNT,
  type CustomMaterial,
  type Diagnostic,
  type DisplayModel,
  type DynamicSolverSettings,
  type ModalSolverSettings,
  type ResultProvenance,
  type LoadCase,
  type LoadCombination,
  type Study
} from "@openfea/schema";
import { LARGEST_MODEL_DOFS, structuralDofBudget } from "@openfea/solve-pipeline/limits";
import { STUDY_TYPES, drivenByImposedMotion, inferGlobalCriticalPrintAxis, loadColumns, outputIntervalFor, reversedOneWayLoads, studySolver } from "@openfea/study-core";
import type { SelectionMappingDiagnostic } from "./faceMapping";
import { dimensionMeters, displayModelUsesUprightSolverFrame, vector3, type DisplayFrameTransform } from "./frames";
import { displayFaceSurfaceSets, loadActs, studyConditionsOnMesh, type PayloadContact } from "./studyConditions";
import {
  COMPLEX_CORE_MESH_REQUIRED_REASON,
  DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS,
  OPENFEA_CORE_MESH_REQUIRED_REASON,
  type CoreSolveCapabilities,
  type OpenFeaCoreEligibility
} from "./backend";

export type CoreStudyModel = {
  model: OpenFEAModelJson;
  /** The load of the model that stands for each load of the study that does something. */
  coreLoadNameByStudyLoadId: ReadonlyMap<string, string>;
  selectionMapping: SelectionMappingDiagnostic[];
  /** Approximations made while applying a load, by study load id. */
  diagnosticsByLoadId: ReadonlyMap<string, readonly Diagnostic[]>;
  meshSource: ResultProvenance["meshSource"];
  meshConnectivity?: {
    connectedComponents: number;
  };
};

type CoreTetMesh = {
  solverCoordinates: number[];
  connectivity: number[];
};

export type CoreMeshStatistics = {
  nodes: number;
  elements: number;
  totalDofs: number;
  constrainedDofs: number;
  freeDofs: number;
  representativeElementSizeMm: number;
};

type ActualCoreVolumeMeshArtifact = {
  model: OpenFEAModelJson;
  displayFrame?: DisplayFrameTransform;
  payloadContacts?: PayloadContact[];
  meshConnectivity?: {
    connectedComponents?: number;
  };
};

export type CoreCloudGeometrySource = {
  kind: "sample_procedural" | "uploaded_cad" | "uploaded_mesh" | "structured_block";
  sampleId?: "cantilever" | "beam" | "bracket";
  format?: "step" | "stl" | "obj" | "msh" | "json";
  filename?: string;
  contentBase64?: string;
  units?: "mm" | "m";
  descriptor?: Record<string, unknown>;
  geometryDescriptor?: Record<string, unknown>;
};

export function isSimpleBlockLikeDisplayModel(displayModel: DisplayModel | undefined): boolean {
  if (!displayModel?.dimensions || !positiveDimensions(displayModel.dimensions)) return false;
  if (displayModel.bodyCount !== 1) return false;
  if (displayModel.nativeCad || displayModel.visualMesh) return false;
  // Names and face counts only stand in for a model that does not say what it is.
  if (displayModel.coreCloudGeometry?.kind === "structured_block") return true;
  const text = displayModelText(displayModel);
  if (/\b(bracket|hole|holes|rib|gusset|upright|fillet|web[- ]front|mounting)\b/i.test(text)) return false;
  if (/\b(cantilever|beam|block|rectangular|plate)\b/i.test(text)) return true;
  return displayModel.faces.length > 0 && displayModel.faces.length <= 6;
}

export function hasActualCoreVolumeMesh(study: Study, displayModel?: DisplayModel): boolean {
  void displayModel;
  const artifact = actualCoreVolumeMeshArtifact(study);
  if (!artifact?.model) return false;
  if (meshSourceForActualArtifact(artifact) !== "actual_volume_mesh") return false;
  return connectedComponentCountForActualArtifact(artifact) === 1 || study.contacts.some((connection) => connection.type === "tie" || connection.type === "contact");
}

export function hasMeshableGeometrySource(study: Study, displayModel?: DisplayModel): boolean {
  return Boolean(geometrySourceForStudy(study, displayModel));
}

export function geometrySourceForStudy(study: Study, displayModel?: DisplayModel): CoreCloudGeometrySource | null {
  const explicit = coreCloudGeometryFromUnknown((displayModel as { coreCloudGeometry?: unknown } | undefined)?.coreCloudGeometry)
    ?? coreCloudGeometryFromUnknown((study.meshSettings.summary as { artifacts?: { coreCloudGeometry?: unknown; geometry?: unknown } } | undefined)?.artifacts?.coreCloudGeometry)
    ?? coreCloudGeometryFromUnknown((study.meshSettings.summary as { artifacts?: { coreCloudGeometry?: unknown; geometry?: unknown } } | undefined)?.artifacts?.geometry);
  if (explicit) return withMeshPresetSize(explicit, study.meshSettings.preset);

  if (displayModel?.nativeCad) {
    return {
      kind: "uploaded_cad",
      format: displayModel.nativeCad.format,
      filename: displayModel.nativeCad.filename,
      contentBase64: displayModel.nativeCad.contentBase64,
      units: displayModel.dimensions?.units === "m" ? "m" : "mm"
    };
  }

  if (displayModel?.visualMesh) {
    return {
      kind: "uploaded_cad",
      format: displayModel.visualMesh.format,
      filename: displayModel.visualMesh.filename,
      contentBase64: displayModel.visualMesh.contentBase64,
      units: displayModel.dimensions?.units === "m" ? "m" : "mm"
    };
  }

  if (displayModel && isBracketDemoGeometry(study, displayModel)) {
    return {
      kind: "sample_procedural",
      sampleId: "bracket",
      units: "mm",
      descriptor: bracketProceduralGeometryDescriptor(study.meshSettings.preset)
    };
  }

  if (displayModel && isSimpleBlockLikeDisplayModel(displayModel)) {
    const dimensions = displayModel.dimensions;
    if (!dimensions) return null;
    return {
      kind: "structured_block",
      units: dimensions.units === "m" ? "m" : "mm",
      descriptor: {
        length: dimensions.x,
        width: dimensions.z,
        height: dimensions.y,
        surfaces: {
          fixedSupport: selectionSurfaceDescriptor(study, "fixed", "FS1"),
          loadSurface: selectionSurfaceDescriptor(study, "load", "L1")
        }
      }
    };
  }

  return null;
}

export function isComplexGeometry(displayModel: DisplayModel | undefined, study?: Study): boolean {
  if (!displayModel) return false;
  if (hasActualCoreVolumeMeshForDisplay(displayModel)) return true;
  if (isSimpleBlockLikeDisplayModel(displayModel)) return false;
  const text = `${displayModelText(displayModel)} ${study?.geometryScope.map((scope) => scope.label).join(" ") ?? ""}`;
  if (/\b(bracket|hole|holes|rib|gusset|upright|uploaded|step|stl|obj|mounting)\b/i.test(text)) return true;
  if (displayModel.nativeCad || displayModel.visualMesh) return true;
  return displayModel.faces.length > 6;
}

export function openFeaCoreEligibility(
  study: Study,
  displayModel?: DisplayModel,
  capabilities?: CoreSolveCapabilities,
  customMaterials: readonly CustomMaterial[] = []
): OpenFeaCoreEligibility {
  const { usesLoads, solver } = STUDY_TYPES[study.type];
  if (!solver) {
    return { ok: false, reason: "This version cannot solve the study." };
  }
  if (study.constraints.some((constraint) => constraint.type === "unsupported") || (usesLoads && study.loads.some((load) => load.type === "unsupported"))) {
    return { ok: false, reason: "This study has a support or load made by a newer version of OpenFEA. Remove it before solving here." };
  }
  if (!displayModel?.dimensions || !positiveDimensions(displayModel.dimensions)) {
    return { ok: false, reason: "The size of this part is not known. Upload it again." };
  }
  if (isComplexGeometry(displayModel, study) && !hasActualCoreVolumeMesh(study, displayModel) && !capabilities?.canMeshOnDemand) {
    // Complex geometry without a stored volume mesh is only runnable when the
    // caller can mesh it for real before the solve (A-M4 local-first meshing);
    // otherwise fail honestly — never estimate.
    return { ok: false, reason: COMPLEX_CORE_MESH_REQUIRED_REASON };
  }
  if (!study.materialAssignments.length) return { ok: false, reason: "Choose what the part is made of." };
  let assignedMaterials: MaterialStudyResolution[];
  try {
    assignedMaterials = study.materialAssignments.map((assignment) => materialResolutionForAssignment(assignment, customMaterials));
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "The material of this part is not known here. Choose another one." };
  }
  // Without a stored mesh the run meshes first, with body identity.
  const storedModel = actualCoreVolumeMeshArtifact(study)?.model;
  const perBodyMeshReason = storedModel ? perBodyMaterialMeshMismatch(study, storedModel) : undefined;
  if (perBodyMeshReason) return { ok: false, reason: perBodyMeshReason };
  if (study.type === "steady_state_thermal") {
    if (assignedMaterials.some((assigned) => !assigned.material.thermalConductivity)) return { ok: false, reason: "A heat study needs a material with a thermal conductivity." };
    if (!study.constraints.some((constraint) => constraint.type === "prescribed_temperature" || constraint.type === "convection")) return { ok: false, reason: "A heat study needs a temperature or convection on at least one face." };
    if (study.loads.some((load) => load.type !== "heat_flux" && load.type !== "heat_generation")) return { ok: false, reason: "A heat study takes heat flux and heat generation only." };
    return { ok: true };
  }
  if (!study.constraints.some((constraint) => constraint.type === "fixed" || constraint.type === "prescribed_displacement" || constraint.type === "symmetry" || constraint.type === "elastic_support")) {
    return { ok: false, reason: "Nothing holds the part. Add a support." };
  }
  const elasticOnly = !study.constraints.some((constraint) => constraint.type === "fixed" || constraint.type === "prescribed_displacement" || constraint.type === "symmetry");
  if (elasticOnly && !study.constraints.some((constraint) => {
    const stiffness = elasticSupportStiffness(constraint);
    return stiffness.normal > 0 && stiffness.tangential > 0;
  })) {
    return { ok: false, reason: "An elastic support with only normal or only tangential stiffness cannot hold the part on its own. Give one elastic support both stiffnesses, or add a fixed support." };
  }
  if (!usesLoads) return { ok: true };
  if (study.type === "dynamic_structural" || study.type === "harmonic_response") {
    if (study.loads.some((load) => load.type === "bolt_preload")) return { ok: false, reason: "A bolt preload applies to static stress and buckling studies only." };
    if (study.loads.some((load) => load.type === "temperature")) return { ok: false, reason: "A temperature load is steady, so it applies to static stress and buckling studies only." };
    if (study.type === "harmonic_response" && study.loads.some((load) => load.type === "bearing_load")) return { ok: false, reason: "A bearing load can only push, so it cannot swing in a frequency response study. Use a force instead." };
  }
  if (study.loads.some((load) => load.type === "temperature") && assignedMaterials.some(({ material }) => material.thermalExpansionCoefficient === undefined)) {
    return { ok: false, reason: "A temperature load needs a material with a thermal expansion coefficient." };
  }
  // A prescribed displacement IS a load driver: imposed motion stresses the
  // part with no applied force. Studies driven only by imposed motion skip
  // the applied-load gate but keep the load-case gate below.
  const isDriven = study.loads.length === 0 && drivenByImposedMotion(study);
  if (!study.loads.length && !isDriven) return { ok: false, reason: "Nothing acts on the part. Add a load." };
  const reversed = reversedOneWayLoads(study)[0];
  if (reversed) return { ok: false, reason: reversed.message };
  const columns = loadColumns(study).filter(({ enabled }) => enabled);
  if (!columns.length) return { ok: false, reason: "Switch on a load case that has loads." };
  const hasNonzeroLoad = study.loads.some((load) => loadActs(load) && columns.some(({ factors }) => factors.has(load.id)));
  if (!hasNonzeroLoad && !isDriven) {
    return { ok: false, reason: "No load has a size and a direction yet. Give one to at least one load." };
  }
  return { ok: true };
}

/**
 * The Core model of a study on its mesh. A temperature load that reads a
 * thermal study acts only when `nodalTemperatures` holds that study's solution;
 * otherwise the model is for its geometry, counts and exports.
 */
export function buildOpenFeaCoreModelForStudy(
  study: Study,
  displayModel: DisplayModel | undefined,
  customMaterials: readonly CustomMaterial[] = [],
  nodalTemperatures?: ReadonlyMap<string, readonly number[]>,
  /** The study whose loads say across which layers a printed part is loaded, where the ones to solve are only parts of them. */
  loadedAs: Study = study,
  /** The study whose mesh this is, where another one is solved on it. */
  meshedFor: Study = study
): CoreStudyModel {
  if (!displayModel?.dimensions) throw new Error("The size of this part is not known. Upload it again.");
  const actualMesh = actualCoreVolumeMeshArtifact(study);
  const material = materialForStudy(study, customMaterials);
  const criticalLayerAxis = inferGlobalCriticalPrintAxis(loadedAs, displayModel.faces.map((face) => ({
    entityId: face.id,
    center: face.center,
    ...(face.area ? { areaM2: face.area * 1e-6 } : {})
  })), displayModel);
  const yields = study.type === "static_stress" && study.solverSettings.yielding === true;
  const coreMaterialFor = (resolution: MaterialStudyResolution) => {
    const effective = effectiveMaterialProperties(resolution.material, resolution.parameters, {
      criticalLayerAxis
    });
    return {
      name: effective.id,
      type: "isotropicLinearElastic" as const,
      youngModulus: effective.youngsModulus,
      poissonRatio: effective.poissonRatio,
      yieldStrength: effective.yieldStrength ?? resolution.material.yieldStrength,
      density: effective.density ?? resolution.material.density,
      thermalConductivity: effective.thermalConductivity ?? resolution.material.thermalConductivity,
      ...(effective.thermalExpansionCoefficient === undefined ? {} : { thermalExpansion: effective.thermalExpansionCoefficient }),
      // Elastic, perfectly plastic: no stress above yield.
      ...(yields ? { hardening: [[0, effective.yieldStrength]] as Array<[number, number]> } : {})
    };
  };
  const coreMaterial = coreMaterialFor(material);

  let model: OpenFEAModelJson;
  let meshSource: ResultProvenance["meshSource"];
  let meshConnectivity: CoreStudyModel["meshConnectivity"];

  if (actualMesh?.model) {
    if (!hasActualCoreVolumeMesh(study, displayModel)) {
      throw new Error("The mesh does not fit this part, or its bodies are not joined. Generate the mesh again.");
    }
    model = cloneModelForLocalSolve(actualMesh.model);
    meshSource = "actual_volume_mesh";
    meshConnectivity = connectedComponentCountForActualArtifact(actualMesh)
      ? { connectedComponents: connectedComponentCountForActualArtifact(actualMesh)! }
      : undefined;
  } else {
    if (isComplexGeometry(displayModel, study)) {
      if (hasMeshableGeometrySource(study, displayModel)) {
        throw new Error(
          "This part has no mesh yet. Generate the mesh first."
        );
      }
      throw new Error(OPENFEA_CORE_MESH_REQUIRED_REASON);
    }
    const mesh = tetMeshForDisplayModel(displayModel, meshedFor);
    model = volumeMeshToModelJson({
      nodes: { coordinates: solverFrameCoordinates(mesh.solverCoordinates, displayModel) },
      materials: [coreMaterial],
      elementBlocks: [{
        name: "structured-block-tet10",
        type: "Tet10",
        material: coreMaterial.name,
        connectivity: mesh.connectivity
      }],
      coordinateSystem: { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" },
      meshProvenance: {
        kind: "opencae_core_fea",
        solver: "opencae-core-local",
        resultSource: "computed",
        meshSource: "structured_block_core"
      }
    });
    model = { ...model, surfaceSets: displayFaceSurfaceSets(model.surfaceFacets ?? [], displayModel) };
    meshSource = "structured_block_core";
  }

  const perBodyMeshReason = perBodyMaterialMeshMismatch(study, model);
  if (perBodyMeshReason) throw new Error(perBodyMeshReason);
  // Stored mesh artifacts carry the materials resolved at mesh time; the run
  // applies the study's current assignments, so every block must follow them
  // or model validation rejects the dangling mesh-time reference. A `body:<id>`
  // block takes its body's own assignment (plan 036 R1.3); any other block
  // takes the whole-model material.
  const materials: Array<ReturnType<typeof coreMaterialFor>> = [];
  const elementBlocks = model.elementBlocks.map((block) => {
    const bodyId = bodyIdFromElementBlockName(block.name);
    const assignment = bodyId === undefined ? undefined : materialAssignmentForBody(study.materialAssignments, bodyId);
    if (bodyId !== undefined && !assignment) throw new Error(`${bodyLabelForId(bodyId)} has no material assigned. Choose a material for every body.`);
    const blockMaterial = addDistinctMaterial(
      materials,
      assignment ? coreMaterialFor(materialResolutionForAssignment(assignment, customMaterials)) : coreMaterial
    );
    return block.material === blockMaterial.name ? block : { ...block, material: blockMaterial.name };
  });
  model = {
    ...model,
    schemaVersion: OPENFEA_MODEL_SCHEMA_VERSION,
    materials: materials.map((entry) => materialInModelUnits(entry, model.coordinateSystem?.solverUnits)),
    elementBlocks,
    meshProvenance: {
      kind: "opencae_core_fea",
      solver: "opencae-core-local",
      resultSource: "computed",
      meshSource
    },
    coordinateSystem: model.coordinateSystem ?? { solverUnits: "m-N-s-Pa", renderCoordinateSpace: "solver" }
  };

  const conditions = studyConditionsOnMesh(study, displayModel, {
    model,
    displayFrame: actualMesh?.displayFrame,
    payloadContacts: actualMesh?.payloadContacts,
    nodalTemperatures
  });
  const { boundaryConditions, loads, coreLoadNameByStudyLoadId } = conditions;
  if (!boundaryConditions.length) throw new Error(study.type === "steady_state_thermal" ? "A heat study needs a temperature or convection on at least one face." : "Nothing holds the part. Add a support.");
  if (STUDY_TYPES[study.type].usesLoads && study.type !== "steady_state_thermal" && !loads.length && !drivenByImposedMotion(study)) throw new Error("Nothing acts on the part. Add a load.");

  model = {
    ...model,
    surfaceSets: conditions.surfaceSets,
    elementSets: conditions.elementSets,
    nodeSets: conditions.nodeSets,
    boundaryConditions,
    loads,
    meshConnections: conditions.meshConnections,
    steps: localStepsForStudy(study, boundaryConditions.map((condition) => condition.name), coreLoadNameByStudyLoadId)
  };
  const validation = validateModelJson(model);
  if (!validation.ok) {
    const first = validation.errors[0];
    throw new Error(`The setup could not be turned into equations: ${first?.message ?? "unknown reason"}`);
  }

  return {
    model,
    coreLoadNameByStudyLoadId,
    meshSource,
    selectionMapping: conditions.selectionMapping,
    diagnosticsByLoadId: conditions.diagnosticsByLoadId,
    ...(meshConnectivity ? { meshConnectivity } : {})
  };
}

export function coreMeshStatisticsForStudy(
  study: Study,
  displayModel?: DisplayModel,
  customMaterials: readonly CustomMaterial[] = []
): CoreMeshStatistics {
  return meshStatisticsForCoreModel(buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials));
}

/** The Tet10 grid that a block would be meshed with for a study now: exact counts, without a material or boundary setup. */
export function structuredBlockGrid(displayModel: DisplayModel, study: Study): StructuredBlockGrid {
  return blockGridForDimensions(blockDimensionMeters(displayModel), study);
}

/** The cells along each display axis of the grid that the study of a block is solved on. */
export function solvedBlockDivisions(displayModel: DisplayModel, study: Study): [number, number, number] {
  return blockDivisionsForSolve(blockDimensionMeters(displayModel), study);
}

function blockDimensionMeters(displayModel: DisplayModel): [number, number, number] {
  const { dimensions } = displayModel;
  if (!dimensions || !positiveDimensions(dimensions) || displayModel.bodyCount !== 1 || isComplexGeometry(displayModel)) {
    throw new Error("Structured meshing requires block-like geometry.");
  }
  return dimensionMeters(dimensions);
}

function cloneModelForLocalSolve(model: OpenFEAModelJson): OpenFEAModelJson {
  return {
    ...model,
    nodes: { coordinates: [...model.nodes.coordinates] },
    materials: model.materials.map((material) => ({ ...material })),
    elementBlocks: model.elementBlocks.map((block) => ({ ...block, connectivity: [...block.connectivity] })),
    nodeSets: model.nodeSets.map((set) => ({ name: set.name, nodes: [...set.nodes] })),
    elementSets: model.elementSets.map((set) => ({ name: set.name, elements: [...set.elements] })),
    surfaceFacets: model.surfaceFacets?.map((facet) => ({ ...facet, nodes: [...facet.nodes] })) ?? [],
    surfaceSets: model.surfaceSets?.map((set) => ({ name: set.name, facets: [...set.facets] })) ?? [],
    boundaryConditions: [],
    loads: [],
    steps: []
  };
}

function localStepsForStudy(
  study: Study,
  boundaryConditions: string[],
  coreLoadNameByStudyLoadId: ReadonlyMap<string, string>
): StepJson[] {
  if (study.type === "unsupported") throw new Error("This version cannot solve the study.");
  if (study.type === "modal_analysis") {
    return [{ name: "modalStep", type: "modal", boundaryConditions, modeCount: modalSettingsForStudy(study).modeCount }];
  }
  if (study.type === "steady_state_thermal") {
    return [{ name: "thermalStep", type: "steadyStateThermal", boundaryConditions, loads: [...coreLoadNameByStudyLoadId.values()] }];
  }
  if (study.type === "linear_buckling" || study.type === "harmonic_response") {
    // The static solution of all loads together: the preload to scale, or the amplitude to swing.
    return [{ name: "loadStep", type: "staticLinear", boundaryConditions, loads: [...coreLoadNameByStudyLoadId.values()] }];
  }
  if (study.type !== "dynamic_structural") {
    return structuralLoadCases(study).map((loadCase) => ({
      name: `loadCase:${loadCase.id}`,
      type: "staticLinear" as const,
      boundaryConditions,
      loads: loadCase.loadIds.flatMap((loadId) => {
        const name = coreLoadNameByStudyLoadId.get(loadId);
        return name ? [name] : [];
      })
    }));
  }
  const settings = dynamicSettingsForStudy(study);
  return structuralLoadCases(study).map((loadCase) => ({
      name: `loadCase:${loadCase.id}`,
      type: "dynamicLinear" as const,
      boundaryConditions,
      loads: loadCase.loadIds.flatMap((loadId) => {
        const name = coreLoadNameByStudyLoadId.get(loadId);
        return name ? [name] : [];
      }),
      startTime: settings.startTime,
      endTime: settings.endTime,
      timeStep: settings.timeStep,
      outputInterval: settings.outputInterval,
      loadProfile: settings.loadProfile,
      dampingRatio: settings.dampingRatio,
      ...("rayleighAlpha" in settings && typeof settings.rayleighAlpha === "number" ? { rayleighAlpha: settings.rayleighAlpha } : {}),
      ...("rayleighBeta" in settings && typeof settings.rayleighBeta === "number" ? { rayleighBeta: settings.rayleighBeta } : {})
    }));
}

/** The cases of a study; one of all its loads for a study without cases. */
export function structuralLoadCases(study: Study): LoadCase[] {
  return hasLoadCases(study) && study.loadCases?.length
    ? study.loadCases
    : [{ id: "case-default", name: "Default", enabled: true, loadIds: study.loads.map((load) => load.id) }];
}

function hasLoadCases(study: Study): study is Extract<Study, { type: "static_stress" | "dynamic_structural" }> {
  return study.type === "static_stress" || study.type === "dynamic_structural";
}

export function structuralLoadCombinations(study: Study): LoadCombination[] {
  return hasLoadCases(study) ? study.loadCombinations ?? [] : [];
}

export function modalSettingsForStudy(study: Extract<Study, { type: "modal_analysis" }>): ModalSolverSettings {
  const count = Number(study.solverSettings.modeCount);
  return {
    ...study.solverSettings,
    modeCount: Number.isInteger(count) ? Math.min(MAX_MODE_COUNT, Math.max(1, count)) : 6
  };
}

export function dynamicSettingsForStudy(study: Study): DynamicSolverSettings {
  const raw = study.solverSettings as Partial<DynamicSolverSettings>;
  const timeStep = finiteOr(raw.timeStep, DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS);
  return {
    backend: "opencae_core_local",
    fidelity: raw.fidelity ?? "standard",
    startTime: finiteOr(raw.startTime, 0),
    endTime: finiteOr(raw.endTime, 0.1),
    timeStep,
    outputInterval: outputIntervalFor(timeStep, Number.isFinite(raw.outputInterval) ? raw.outputInterval : undefined),
    dampingRatio: finiteOr(raw.dampingRatio, 0.02),
    integrationMethod: "newmark_average_acceleration",
    loadProfile: isDynamicLoadProfile(raw.loadProfile) ? raw.loadProfile : "ramp",
    ...(raw.allowFreeMotion === true ? { allowFreeMotion: true } : {})
  };
}

type MaterialStudyResolution = {
  material: ReturnType<typeof resolveMaterial>;
  parameters: Record<string, unknown>;
};

/**
 * Catalog properties are SI (Pa, kg/m^3, W/(m K)). A stored mm-N-s-MPa model
 * needs MPa, tonne/mm^3 and W/(mm K), the same conversion mesh intake applies.
 */
function materialInModelUnits<T extends { youngModulus: number; yieldStrength?: number; density?: number; thermalConductivity?: number; hardening?: Array<[number, number]> }>(
  material: T,
  solverUnits: string | undefined
): T {
  if (solverUnits !== "mm-N-s-MPa") return material;
  return {
    ...material,
    youngModulus: material.youngModulus / 1_000_000,
    ...(material.yieldStrength !== undefined ? { yieldStrength: material.yieldStrength / 1_000_000 } : {}),
    ...(material.density !== undefined ? { density: material.density / 1e12 } : {}),
    ...(material.thermalConductivity !== undefined ? { thermalConductivity: material.thermalConductivity / 1000 } : {}),
    ...(material.hardening ? { hardening: material.hardening.map(([strain, stress]) => [strain, stress / 1_000_000]) } : {})
  };
}

/** The whole-model material: the assignment without a body scope, else the first one. */
function materialForStudy(study: Study, customMaterials: readonly CustomMaterial[] = []): MaterialStudyResolution {
  const assignment = materialAssignmentForBody(study.materialAssignments, undefined) ?? study.materialAssignments[0];
  if (!assignment) throw new Error("Choose what the part is made of.");
  return materialResolutionForAssignment(assignment, customMaterials);
}

function materialResolutionForAssignment(
  assignment: Study["materialAssignments"][number],
  customMaterials: readonly CustomMaterial[]
): MaterialStudyResolution {
  return {
    material: resolveMaterial(assignment.materialId, customMaterials),
    parameters: assignment.parameters ?? {}
  };
}

/**
 * Per-body assignments that differ need a mesh whose element blocks carry body
 * identity. A mesh generated before the study switched to per-body materials
 * has one block, which would silently give every body the same material.
 */
export function perBodyMaterialMeshMismatch(study: Study, model: OpenFEAModelJson): string | undefined {
  if (!bodiesDifferInMaterial(study.materialAssignments)) return undefined;
  if (model.elementBlocks.some((block) => bodyIdFromElementBlockName(block.name) !== undefined)) return undefined;
  return "The mesh was generated before the bodies had their own materials. Generate the mesh again so each body carries its material.";
}

const NODES_PER_ELEMENT: Record<string, number> = { Tet4: 4, Tet10: 10 };

export function meshStatisticsForCoreModel(coreModel: CoreStudyModel): CoreMeshStatistics {
  const model = coreModel.model;
  const nodes = Math.floor(model.nodes.coordinates.length / 3);
  const elements = model.elementBlocks.reduce((sum, block) =>
    sum + Math.floor(block.connectivity.length / (NODES_PER_ELEMENT[block.type] ?? 4)), 0);
  const totalDofs = nodes * 3;
  const structuralStep = model.steps.find((step) => step.type === "staticLinear" || step.type === "dynamicLinear" || step.type === "modal");
  const activeBoundaryConditions = new Set(structuralStep?.boundaryConditions ?? []);
  const nodeSetByName = new Map(model.nodeSets.map((nodeSet) => [nodeSet.name, nodeSet.nodes]));
  const surfaceSetByName = new Map((model.surfaceSets ?? []).map((surfaceSet) => [surfaceSet.name, surfaceSet.facets]));
  const facetById = new Map((model.surfaceFacets ?? []).map((facet) => [facet.id, facet.nodes]));
  const componentIndex = new Map([["x", 0], ["y", 1], ["z", 2]] as const);
  const constrained = new Set<number>();
  for (const boundaryCondition of model.boundaryConditions) {
    // Elastic supports add stiffness and convection acts on temperature; neither constrains a displacement.
    if (!activeBoundaryConditions.has(boundaryCondition.name)) continue;
    if (boundaryCondition.type === "elasticSupport" || boundaryCondition.type === "convection") continue;
    const constrainedNodes = typeof boundaryCondition.nodeSet === "string"
      ? nodeSetByName.get(boundaryCondition.nodeSet)
      : boundaryCondition.type === "fixed" && typeof boundaryCondition.surfaceSet === "string"
        ? [...new Set((surfaceSetByName.get(boundaryCondition.surfaceSet) ?? []).flatMap((facetId) => Array.from(facetById.get(facetId) ?? [])))]
        : undefined;
    if (!constrainedNodes) continue;
    const components = boundaryCondition.type === "fixed" ? boundaryCondition.components : boundaryCondition.type === "prescribedDisplacement" ? [boundaryCondition.component] : [];
    for (const node of constrainedNodes) {
      for (const component of components) {
        const index = componentIndex.get(component);
        if (index === undefined) continue;
        constrained.add(node * 3 + index);
      }
    }
  }
  const constrainedDofs = constrained.size;
  return {
    nodes,
    elements,
    totalDofs,
    constrainedDofs,
    freeDofs: Math.max(0, totalDofs - constrainedDofs),
    representativeElementSizeMm: representativeElementSizeMm(model)
  };
}

function representativeElementSizeMm(model: OpenFEAModelJson): number {
  const coordinates = model.nodes.coordinates;
  const lengthScale = (model.coordinateSystem?.solverUnits ?? "m-N-s-Pa").startsWith("m-") ? 1000 : 1;
  const cornerEdges = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]] as const;
  let total = 0;
  let count = 0;
  for (const block of model.elementBlocks) {
    const nodesPerElement = NODES_PER_ELEMENT[block.type] ?? 4;
    for (let offset = 0; offset + nodesPerElement <= block.connectivity.length; offset += nodesPerElement) {
      for (const [leftLocal, rightLocal] of cornerEdges) {
        const left = block.connectivity[offset + leftLocal];
        const right = block.connectivity[offset + rightLocal];
        if (left === undefined || right === undefined) continue;
        const dx = (coordinates[right * 3] ?? Number.NaN) - (coordinates[left * 3] ?? Number.NaN);
        const dy = (coordinates[right * 3 + 1] ?? Number.NaN) - (coordinates[left * 3 + 1] ?? Number.NaN);
        const dz = (coordinates[right * 3 + 2] ?? Number.NaN) - (coordinates[left * 3 + 2] ?? Number.NaN);
        const length = Math.hypot(dx, dy, dz);
        if (!Number.isFinite(length) || length <= 0) continue;
        total += length;
        count += 1;
      }
    }
  }
  return count ? (total / count) * lengthScale : Number.EPSILON;
}

function tetMeshForDisplayModel(displayModel: DisplayModel, study: Study): CoreTetMesh {
  const dimensions = displayModel.dimensions;
  if (!dimensions) throw new Error("The size of this part is not known. Upload it again.");
  const [physicalX, physicalY, physicalZ] = dimensionMeters(dimensions);
  const [cellsX, cellsY, cellsZ] = blockDivisionsForSolve([physicalX, physicalY, physicalZ], study);
  const solverCoordinates: number[] = [];
  const nodeIndex = (i: number, j: number, k: number) => i + (cellsX + 1) * (j + (cellsY + 1) * k);

  for (let k = 0; k <= cellsZ; k += 1) {
    const tz = k / cellsZ;
    for (let j = 0; j <= cellsY; j += 1) {
      const ty = j / cellsY;
      for (let i = 0; i <= cellsX; i += 1) {
        const tx = i / cellsX;
        solverCoordinates.push(tx * physicalX, ty * physicalY, tz * physicalZ);
      }
    }
  }

  const connectivity: number[] = [];
  const addTet = (a: number, b: number, c: number, d: number) => {
    const signedVolume = signedTetVolume(solverCoordinates, a, b, c, d);
    if (Math.abs(signedVolume) <= 1e-18) return;
    if (signedVolume > 0) {
      connectivity.push(a, b, c, d);
    } else {
      connectivity.push(b, a, c, d);
    }
  };

  for (let k = 0; k < cellsZ; k += 1) {
    for (let j = 0; j < cellsY; j += 1) {
      for (let i = 0; i < cellsX; i += 1) {
        const n000 = nodeIndex(i, j, k);
        const n100 = nodeIndex(i + 1, j, k);
        const n010 = nodeIndex(i, j + 1, k);
        const n110 = nodeIndex(i + 1, j + 1, k);
        const n001 = nodeIndex(i, j, k + 1);
        const n101 = nodeIndex(i + 1, j, k + 1);
        const n011 = nodeIndex(i, j + 1, k + 1);
        const n111 = nodeIndex(i + 1, j + 1, k + 1);
        addTet(n000, n100, n110, n111);
        addTet(n000, n110, n010, n111);
        addTet(n000, n010, n011, n111);
        addTet(n000, n011, n001, n111);
        addTet(n000, n001, n101, n111);
        addTet(n000, n101, n100, n111);
      }
    }
  }

  // Elevate to quadratic Tet10: linear tets lock in bending and under-predict
  // cantilever deflection several-fold at these grid densities.
  const tet4Elements: number[][] = [];
  for (let offset = 0; offset < connectivity.length; offset += 4) {
    tet4Elements.push(connectivity.slice(offset, offset + 4));
  }
  const elevated = elevateTet4MeshToTet10({ coordinates: solverCoordinates, elements: tet4Elements });
  return {
    solverCoordinates: elevated.coordinates,
    connectivity: elevated.elements.flat()
  };
}

/**
 * Rotates display-frame structured block coordinates (Y axis = height) into the upright
 * solver frame (Z axis = height) with the same proper rotation the viewer applies to
 * sample geometry, so solver surface meshes and their displacement vectors render true
 * without any axis flip.
 */
function solverFrameCoordinates(displayFrameCoordinates: number[], displayModel: DisplayModel): number[] {
  if (!displayModelUsesUprightSolverFrame(displayModel)) return displayFrameCoordinates;
  const widthMeters = dimensionMeters(displayModel.dimensions!)[2];
  const coordinates: number[] = new Array(displayFrameCoordinates.length);
  for (let index = 0; index < displayFrameCoordinates.length; index += 3) {
    coordinates[index] = displayFrameCoordinates[index] ?? 0;
    coordinates[index + 1] = widthMeters - (displayFrameCoordinates[index + 2] ?? 0);
    coordinates[index + 2] = displayFrameCoordinates[index + 1] ?? 0;
  }
  return coordinates;
}

// Dimension-aware structured grid sizing: presets choose
// how many cells span the smallest dimension, all axes target near-cubic cells, and
// the elevated Tet10 grid stays inside the local structured-block node budget.
const LOCAL_CELLS_ACROSS_MIN_DIMENSION: Record<string, number> = {
  coarse: 2,
  medium: 3,
  fine: 4,
  ultra: 5
};

const LOCAL_MAX_DIVISIONS_PER_AXIS = 32;

// Structured-block tier for simple geometry with no separate geometry source:
// ~8000 Tet10 nodes (~24000 DOFs), kept below the guarded local CPU ceiling.
const LOCAL_STRUCTURED_BLOCK_TET10_NODE_BUDGET = 8000;
/** A typed element size may ask for more than the presets do: as much as the solver of the study has memory for. */
function typedSizeNodeBudget([x, y, z]: [number, number, number], study: Study): number {
  return Math.floor(structuralDofBudget({ volume: x * y * z, surfaceArea: 2 * (x * y + y * z + x * z), diagonal: Math.hypot(x, y, z) }, studySolver(study)) / 3);
}

export type StructuredBlockGrid = {
  /** Cells along each display axis; every cell is six Tet10 elements. */
  divisions: [number, number, number];
  nodes: number;
  elements: number;
  /** The longest side of a cell. */
  cellSizeMm: number;
  /** Set when the typed size needs more nodes than the budget, so the grid is coarser. */
  coarsened?: { requestedSizeMm: number; requestedNodes: number; maxNodes: number };
};

function blockGridForDimensions(dimensions: [number, number, number], study: Study): StructuredBlockGrid {
  const { preset, targetSizeMm } = study.meshSettings;
  const typed = targetSizeMm === undefined ? null : divisionsForTypedSize(dimensions, targetSizeMm / 1000, typedSizeNodeBudget(dimensions, study));
  const divisions = typed?.divisions ?? meshDivisionsForDimensions(dimensions, preset, LOCAL_STRUCTURED_BLOCK_TET10_NODE_BUDGET);
  return {
    divisions,
    nodes: tet10GridNodes(divisions),
    elements: 6 * divisions[0] * divisions[1] * divisions[2],
    cellSizeMm: Math.max(...dimensions.map((dimension, axis) => dimension / divisions[axis]!)) * 1000,
    ...(typed && typed.requestedNodes > typed.maxNodes
      ? { coarsened: { requestedSizeMm: targetSizeMm!, requestedNodes: typed.requestedNodes, maxNodes: typed.maxNodes } }
      : {})
  };
}

/**
 * A block keeps the grid it was meshed with, like any other part its mesh. How
 * far a typed size is coarsened depends on the solver of the study and on the
 * device, and both can have changed since.
 */
function blockDivisionsForSolve(dimensions: [number, number, number], study: Study): [number, number, number] {
  return divisionsOfTypedMesh(dimensions, study.meshSettings) ?? blockGridForDimensions(dimensions, study).divisions;
}

/** The grid of a mesh made at a typed size, from what its summary says of it. */
function divisionsOfTypedMesh(dimensions: [number, number, number], { status, targetSizeMm, summary }: Study["meshSettings"]): [number, number, number] | null {
  const { requestedMeshSizeMm, actualMeshSizeMm } = summary?.density ?? {};
  if (status !== "complete" || targetSizeMm === undefined || requestedMeshSizeMm !== targetSizeMm || typeof actualMeshSizeMm !== "number") return null;
  const divisions = divisionsAtSize(dimensions, actualMeshSizeMm / 1000);
  const nodes = tet10GridNodes(divisions);
  return nodes === summary?.nodes && 3 * nodes <= LARGEST_MODEL_DOFS.multigrid ? divisions : null;
}

/** Cells no longer than a size, at least two along each side. The longest side of a cell gives the same cells again. */
function divisionsAtSize(dimensions: [number, number, number], size: number): [number, number, number] {
  return dimensions.map((dimension) => Math.max(2, Math.ceil(dimension / size - 1e-9))) as [number, number, number];
}

/** Cells no longer than the size asked for, and coarser where they would exceed the node budget. */
function divisionsForTypedSize(dimensions: [number, number, number], requestedSize: number, maxNodes: number): { divisions: [number, number, number]; requestedNodes: number; maxNodes: number } {
  let size = requestedSize;
  let divisions = divisionsAtSize(dimensions, size);
  const requestedNodes = tet10GridNodes(divisions);
  while (tet10GridNodes(divisions) > maxNodes) {
    size *= Math.max(1.01, Math.cbrt(tet10GridNodes(divisions) / maxNodes));
    divisions = divisionsAtSize(dimensions, size);
  }
  return { divisions, requestedNodes, maxNodes };
}

function tet10GridNodes([x, y, z]: [number, number, number]): number {
  return (2 * x + 1) * (2 * y + 1) * (2 * z + 1);
}

function meshDivisionsForDimensions(
  dimensions: [number, number, number],
  preset: Study["meshSettings"]["preset"],
  nodeBudget: number
): [number, number, number] {
  const positiveDims = dimensions.map((value) => (Number.isFinite(value) && value > 0 ? value : 1)) as [number, number, number];
  const cellsAcross = LOCAL_CELLS_ACROSS_MIN_DIMENSION[preset] ?? LOCAL_CELLS_ACROSS_MIN_DIMENSION.medium!;
  const targetCellSize = Math.min(...positiveDims) / cellsAcross;
  const divisions = positiveDims.map((dimension) =>
    Math.min(Math.max(Math.round(dimension / targetCellSize), 2), LOCAL_MAX_DIVISIONS_PER_AXIS)
  ) as [number, number, number];
  while (tet10GridNodes(divisions) > nodeBudget && divisions.some((value) => value > 2)) {
    const scale = Math.cbrt(nodeBudget / tet10GridNodes(divisions));
    let shrunk = false;
    for (let axis = 0; axis < 3; axis += 1) {
      const next = Math.max(Math.floor(divisions[axis]! * scale), 2);
      if (next < divisions[axis]!) shrunk = true;
      divisions[axis] = next;
    }
    if (!shrunk) break;
  }
  return divisions;
}

function signedTetVolume(coordinates: number[], a: number, b: number, c: number, d: number): number {
  const ax = coordinates[a * 3] ?? 0;
  const ay = coordinates[a * 3 + 1] ?? 0;
  const az = coordinates[a * 3 + 2] ?? 0;
  const bax = (coordinates[b * 3] ?? 0) - ax;
  const bay = (coordinates[b * 3 + 1] ?? 0) - ay;
  const baz = (coordinates[b * 3 + 2] ?? 0) - az;
  const cax = (coordinates[c * 3] ?? 0) - ax;
  const cay = (coordinates[c * 3 + 1] ?? 0) - ay;
  const caz = (coordinates[c * 3 + 2] ?? 0) - az;
  const dax = (coordinates[d * 3] ?? 0) - ax;
  const day = (coordinates[d * 3 + 1] ?? 0) - ay;
  const daz = (coordinates[d * 3 + 2] ?? 0) - az;
  return (
    bax * (cay * daz - caz * day) -
    bay * (cax * daz - caz * dax) +
    baz * (cax * day - cay * dax)
  ) / 6;
}

function coreCloudGeometryFromUnknown(value: unknown): CoreCloudGeometrySource | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<CoreCloudGeometrySource>;
  if (!isCoreCloudGeometryKind(raw.kind)) return null;
  const descriptor = recordOrUndefined(raw.descriptor) ?? recordOrUndefined(raw.geometryDescriptor);
  return {
    kind: raw.kind,
    ...(isCoreCloudSampleId(raw.sampleId) ? { sampleId: raw.sampleId } : {}),
    ...(isCoreCloudGeometryFormat(raw.format) ? { format: raw.format } : {}),
    ...(typeof raw.filename === "string" && raw.filename ? { filename: raw.filename } : {}),
    ...(typeof raw.contentBase64 === "string" && raw.contentBase64 ? { contentBase64: raw.contentBase64 } : {}),
    ...(raw.units === "m" ? { units: "m" as const } : { units: "mm" as const }),
    ...(descriptor ? { descriptor } : {})
  };
}

function isCoreCloudGeometryKind(value: unknown): value is CoreCloudGeometrySource["kind"] {
  return value === "sample_procedural" || value === "uploaded_cad" || value === "uploaded_mesh" || value === "structured_block";
}

function isCoreCloudSampleId(value: unknown): value is NonNullable<CoreCloudGeometrySource["sampleId"]> {
  return value === "cantilever" || value === "beam" || value === "bracket";
}

function isCoreCloudGeometryFormat(value: unknown): value is NonNullable<CoreCloudGeometrySource["format"]> {
  return value === "step" || value === "stl" || value === "obj" || value === "msh" || value === "json";
}

function recordOrUndefined(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isBracketDemoGeometry(study: Study, displayModel: DisplayModel): boolean {
  const text = `${displayModelText(displayModel)} ${study.geometryScope.map((scope) => scope.label).join(" ")}`;
  return /\bbracket\b/i.test(text) && /\b(gusset|rib|upright|mounting|hole|holes)\b/i.test(text);
}

function bracketProceduralGeometryDescriptor(preset: Study["meshSettings"]["preset"] = "medium"): Record<string, unknown> {
  return {
    base: { length: 120, width: 34, height: 10 },
    upright: { height: 88, width: 18, thickness: 34 },
    gusset: { length: 72, height: 58, thickness: 34 },
    rib: { length: 72, height: 58, thickness: 34 },
    holes: [
      { id: "hole-base-1", center: [32, 17, 5], diameter: 12 },
      { id: "hole-base-2", center: [88, 17, 5], diameter: 12 },
      { id: "hole-upright-1", center: [9, 17, 56], diameter: 10 }
    ],
    surfaces: {
      fixedSupport: { selectionRef: "FS1", sourceSelectionRef: "selection-fixed-face", sourceFaceId: "face-base-left", name: "fixed_support" },
      loadSurface: { selectionRef: "L1", sourceSelectionRef: "selection-load-face", sourceFaceId: "face-load-top", name: "load_surface" }
    },
    supportFaceId: "face-base-left",
    loadFaceId: "face-load-top",
    meshSize: bracketMeshSizeMmForPreset(preset)
  };
}

// Characteristic gmsh element size (mm) for the 120 x 88 x 34 mm bracket sample.
// The mesh quality preset must change the solve mesh, not just the preset label.
export function bracketMeshSizeMmForPreset(preset: Study["meshSettings"]["preset"]): number {
  if (preset === "ultra") return 7;
  if (preset === "fine") return 9;
  if (preset === "coarse") return 18;
  return 12;
}

function withMeshPresetSize(geometry: CoreCloudGeometrySource, preset: Study["meshSettings"]["preset"]): CoreCloudGeometrySource {
  if (geometry.kind !== "sample_procedural" || geometry.sampleId !== "bracket") return geometry;
  return {
    ...geometry,
    descriptor: {
      ...(geometry.descriptor ?? {}),
      meshSize: bracketMeshSizeMmForPreset(preset)
    }
  };
}

function selectionSurfaceDescriptor(study: Study, role: "fixed" | "load", fallbackSelectionRef: string): Record<string, unknown> {
  const item = role === "fixed"
    ? study.constraints.find((constraint) => constraint.type === "fixed")
    : study.loads[0];
  const selection = item?.selectionRef
    ? study.namedSelections.find((candidate) => candidate.id === item.selectionRef)
    : undefined;
  const face = selection?.geometryRefs.find((ref) => ref.entityType === "face");
  return {
    selectionRef: item?.selectionRef ?? fallbackSelectionRef,
    sourceFaceId: face?.entityId,
    name: role === "fixed" ? "fixed_support" : "load_surface"
  };
}

function displayModelText(displayModel: DisplayModel): string {
  return [
    displayModel.id,
    displayModel.name,
    ...displayModel.faces.flatMap((face) => [face.id, face.label])
  ].join(" ").toLowerCase();
}

function hasActualCoreVolumeMeshForDisplay(displayModel: DisplayModel): boolean {
  const candidate = (displayModel as DisplayModel & { actualCoreMesh?: unknown }).actualCoreMesh;
  return Boolean(candidate);
}

function actualCoreVolumeMeshArtifact(study: Study): ActualCoreVolumeMeshArtifact | null {
  const summary = study.meshSettings.summary as (Study["meshSettings"]["summary"] & {
    source?: string;
    meshSource?: string;
    artifacts?: {
      meshConnectivity?: { connectedComponents?: number };
      actualCoreModel?: unknown;
      coreModel?: unknown;
      volumeMesh?: unknown;
    };
  }) | undefined;
  const artifacts = summary?.artifacts;
  const raw = artifacts?.actualCoreModel ?? artifacts?.coreModel ?? artifacts?.volumeMesh;
  if (!raw || typeof raw !== "object") return null;
  const model = "model" in raw ? (raw as { model?: unknown }).model : raw;
  if (!isOpenFeaModelJson(model)) return null;
  return {
    model,
    displayFrame: displayFrameFromUnknown((raw as { displayFrame?: unknown }).displayFrame),
    payloadContacts: payloadContactsFromUnknown((raw as { payloadContacts?: unknown }).payloadContacts),
    ...(artifacts?.meshConnectivity ? { meshConnectivity: artifacts.meshConnectivity } : {})
  };
}

function displayFrameFromUnknown(value: unknown): DisplayFrameTransform | undefined {
  const raw = value as { scale?: unknown; offset?: unknown } | undefined;
  const offset = vector3(raw?.offset);
  return offset && finitePositive(raw?.scale) ? { scale: raw!.scale as number, offset } : undefined;
}

function payloadContactsFromUnknown(value: unknown): PayloadContact[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is PayloadContact => ["loadId", "payloadKey", "faceId"].every((key) => typeof (entry as Record<string, unknown> | null)?.[key] === "string"))
    : [];
}

function meshSourceForActualArtifact(artifact: ActualCoreVolumeMeshArtifact): string | undefined {
  return artifact.model.meshProvenance?.meshSource;
}

function connectedComponentCountForActualArtifact(artifact: ActualCoreVolumeMeshArtifact): number | undefined {
  const components = connectedComponents({ elementBlocks: artifact.model.elementBlocks });
  return components.componentCount;
}

function isOpenFeaModelJson(value: unknown): value is OpenFEAModelJson {
  if (!value || typeof value !== "object") return false;
  const model = value as Partial<OpenFEAModelJson>;
  return model.schema === "opencae.model" &&
    Array.isArray(model.nodes?.coordinates) &&
    Array.isArray(model.materials) &&
    Array.isArray(model.elementBlocks) &&
    Array.isArray(model.nodeSets) &&
    Array.isArray(model.boundaryConditions) &&
    Array.isArray(model.loads) &&
    Array.isArray(model.steps);
}

function positiveDimensions(dimensions: DisplayModel["dimensions"]): boolean {
  return Boolean(dimensions && finitePositive(dimensions.x) && finitePositive(dimensions.y) && finitePositive(dimensions.z));
}

function finitePositive(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isDynamicLoadProfile(value: unknown): value is DynamicSolverSettings["loadProfile"] {
  return value === "ramp" || value === "step" || value === "quasi_static" || value === "sinusoidal";
}
