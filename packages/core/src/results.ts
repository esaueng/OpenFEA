import { elementNodeCount, extractBoundarySurfaceFacets } from "./mesh";
import { finiteExtrema } from "./numeric";
import { MAX_MODE_COUNT } from "./model-json";
import type {
  CoordinateSystemJson,
  ElementBlockJson,
  NormalizedOpenFEAModel,
  OpenFEAModelJson,
  SurfaceFacetJson
} from "./model-json";

export type SolverSurfaceMesh = {
  id: string;
  nodes: [number, number, number][];
  triangles: [number, number, number][];
  coordinateSpace: "solver" | "display_model";
  source: "opencae_core_volume_mesh";
  /** Volume node of each surface node. A node on a material interface appears once per material. */
  nodeMap: number[];
  volumeNodeCount?: number;
};

/**
 * The solid mesh of a result, for values inside the part. A node on a material
 * interface appears once per material, as in the surface mesh.
 */
export type CoreVolumeMesh = {
  /** x, y, z per node, undeformed, in the coordinates of the surface mesh. */
  nodePositions: Float32Array;
  /** Node indices, `nodesPerElement` per element. */
  connectivity: Uint32Array;
  nodesPerElement: 4 | 10;
  /** Yield strength at each node in MPa, 0 where its material has none. */
  yieldStrengths?: Float32Array;
};

export type CoreVolumeField = {
  type: "stress" | "displacement" | "plastic_strain" | "mode_shape" | "temperature" | "heat_flux";
  component?: CoreResultField["component"];
  units: string;
  /** One value per node of the volume mesh, by the same averaging rule as the surface field. */
  values: Float32Array;
};

/** The fields inside the part at one moment, or of one mode. */
export type CoreVolumeState = {
  frameIndex?: number;
  modeIndex?: number;
  fields: CoreVolumeField[];
  /** x, y, z per node, in the unit of the displacement or mode-shape field. */
  displacement?: Float32Array;
};

export type CoreVolumeResult = { mesh: CoreVolumeMesh; states: CoreVolumeState[] };

export type CoreResultField = {
  id: string;
  type: "stress" | "displacement" | "velocity" | "acceleration" | "safety_factor" | "mode_shape" | "contact_pressure" | "plastic_strain" | "temperature" | "heat_flux";
  component?: "von_mises" | "principal_max" | "principal_min" | "max_shear";
  location: "node" | "element" | "integration_point";
  values: number[];
  /** Flat symmetric tensors in [xx, yy, zz, xy, yz, xz] order, one per scalar value. */
  tensorValues?: number[];
  min: number;
  max: number;
  units: string;
  samples?: unknown[];
  vectors?: [number, number, number][];
  meshRef?: string;
  surfaceMeshRef?: string;
  frameIndex?: number;
  timeSeconds?: number;
  modeIndex?: number;
  frequencyHz?: number;
  eigenvalue?: number;
  /** Multiplier on the applied loads at which this buckling mode appears. */
  loadFactor?: number;
  scaledResidual?: number;
  visualizationSource?: string;
  engineeringSource?: string;
};

export type CoreTransientSummary = {
  analysisType: "dynamic_structural";
  integrationMethod?: "newmark_average_acceleration";
  dampingRatio?: number;
  frameCount: number;
  startTime: number;
  endTime: number;
  timeStep: number;
  outputInterval: number;
  loadProfile?: string;
  peakDisplacement: number;
  peakDisplacementTimeSeconds: number;
  peakVelocity?: number;
  peakAcceleration?: number;
  /** When the highest stress of the part is reached. Present where every time step was looked at for it, not only the stored frames; the summary's stress and safety factor then hold for the whole run. */
  peakStressTimeSeconds?: number;
  /** Largest total force of the supports over every time step, in N, and when it occurs. */
  peakReactionForce?: number;
  peakReactionTimeSeconds?: number;
};

/**
 * Steady vibration under loads that vary at one frequency. The summary's
 * stress and displacement, and the fields, are amplitudes at `peakFrequencyHz`.
 */
export type CoreFrequencyResponse = {
  analysisType: "harmonic_response";
  method: "mode_superposition";
  dampingRatio: number;
  minimumHz: number;
  maximumHz: number;
  /** Swept frequencies, ascending, and the largest displacement amplitude at each. */
  frequenciesHz: number[];
  displacementAmplitudes: number[];
  displacementUnits: "mm";
  peakFrequencyHz: number;
  /** Natural frequencies whose modes respond dynamically. */
  modeFrequenciesHz: number[];
  warning?: string;
};

export type CoreContactPairSummary = {
  source: string;
  target: string;
  /** Force the target puts on the source, in N. */
  force: [number, number, number];
  /** Its two parts: what the contact pressure pushes, and what friction holds along the surface; the latter absent without friction. */
  normalForce?: [number, number, number];
  frictionForce?: [number, number, number];
  /** Areas in mm², pressure in MPa, gap in mm. */
  areaInContact: number;
  totalArea: number;
  maximumPressure: number;
  maximumGap: number;
  slidingFraction?: number;
};

/** The state of the part at one share of the load. */
export type CoreLoadStepSummary = {
  loadFraction: number;
  /** In mm. */
  maxDisplacement: number;
  /** Largest equivalent plastic strain; present where a material yields. */
  maxPlasticStrain?: number;
};

export type CorePlasticitySummary = {
  maxPlasticStrain: number;
  yieldedElements: number;
  elementCount: number;
};

/** What contact that opens and slides, and materials that yield, did to a static solution. */
export type CoreNonlinearSummary = {
  loadSteps: number;
  /** Share of the load the part carries. Below 1 it gave way, and every result is at that share. */
  loadFraction: number;
  contacts?: CoreContactPairSummary[];
  plasticity?: CorePlasticitySummary;
  /** Every solved load step in the order of the load; the last one is the state shown. */
  loadStepHistory?: CoreLoadStepSummary[];
  warning?: string;
};

/** A reported peak's position as a node of the solver surface mesh it was computed on. */
export type CoreResultPeakLocation = {
  surfaceMeshId: string;
  surfaceNodeIndex: number;
  /** Solver volume element whose unaveraged value is the reported peak (stress only). */
  elementIndex?: number;
};

/** Present only for peaks that lie on the solver surface; an interior peak has no entry. */
export type CoreResultPeakLocations = {
  stress?: CoreResultPeakLocation;
  displacement?: CoreResultPeakLocation;
};

/** What a run passes on of each solver volume element. */
export type CoreElementPeaks = {
  /** Of a run over time: the highest von Mises stress over every time step, in MPa, and what follows from it. */
  vonMises?: number[];
  /** Absent without a yield strength; 0 for an element without stress or strength. */
  safetyFactor?: number[];
  timeSeconds?: number[];
  /** Where a material yields: the largest equivalent plastic strain after each load step, in the order of `loadStepHistory`. */
  plasticStrain?: ArrayLike<number>[];
};

export type CoreStructuralSolveSummary = {
  maxStress: number;
  maxStressUnits: "MPa";
  maxDisplacement: number;
  maxDisplacementUnits: "mm";
  safetyFactor?: number;
  reactionForce: number;
  reactionForceUnits: "N";
  provenance: CoreSolveProvenance;
  transient?: CoreTransientSummary;
  frequencyResponse?: CoreFrequencyResponse;
  nonlinear?: CoreNonlinearSummary;
  peakLocations?: CoreResultPeakLocations;
};

export type CoreModalModeSummary = {
  modeIndex: number;
  frequencyHz: number;
  eigenvalue: number;
  scaledResidual: number;
  fieldId: string;
};

export type CoreModalMassParticipationMode = {
  modeIndex: number;
  /** Γ = φᵀ M r per global X/Y/Z, for φ normalized to φᵀ M φ = 1; units are sqrt(massUnits). */
  participationFactor: [number, number, number];
  /** Γ² / (φᵀ M φ) per global X/Y/Z, in massUnits. */
  effectiveMass: [number, number, number];
  /** effectiveMass / totalMass per direction. */
  effectiveMassRatio: [number, number, number];
  /** Running sum of effectiveMassRatio through this mode, in mode order. */
  cumulativeEffectiveMassRatio: [number, number, number];
};

export type CoreModalMassParticipation = {
  /** Solver-unit mass: kg for m-N-s-Pa, tonnes (N·s²/mm) for mm-N-s-MPa. */
  massUnits: "kg" | "t";
  /** Same lumped (Tet4 equal split / Tet10 HRZ) mass matrix the eigen solve used. */
  massMatrix: "lumped";
  /** Total translational model mass, the ratio denominator. */
  totalMass: number;
  /**
   * Mass on unconstrained DOFs per direction. Σ effectiveMass over every mode
   * equals this; mass at supported DOFs never participates.
   */
  unconstrainedMass: [number, number, number];
  /** True when the solve used the Tet10→Tet4 corner projection. */
  computedOnProjectedModel: boolean;
  modes: CoreModalMassParticipationMode[];
};

export type CoreModalSolveSummary = {
  analysisType: "modal_analysis";
  requestedModeCount: number;
  convergedModeCount: number;
  modes: CoreModalModeSummary[];
  /** Optional: results saved before mass participation was reported omit it. */
  massParticipation?: CoreModalMassParticipation;
  warning?: string;
  provenance: CoreSolveProvenance;
};

export type CoreBucklingModeSummary = {
  modeIndex: number;
  /** Multiplier on every applied load at which this mode appears. */
  loadFactor: number;
  scaledResidual: number;
  fieldId: string;
};

export type CoreBucklingSolveSummary = {
  analysisType: "linear_buckling";
  requestedModeCount: number;
  convergedModeCount: number;
  modes: CoreBucklingModeSummary[];
  /** The linear static solution under the applied loads, which the factors multiply. */
  reference: {
    maxStress: number;
    maxStressUnits: "MPa";
    maxDisplacement: number;
    maxDisplacementUnits: "mm";
    /** Load factor at which the part first reaches yield; absent without a yield strength. */
    yieldLoadFactor?: number;
  };
  warning?: string;
  provenance: CoreSolveProvenance;
};

/** Temperatures are in °C and heat rates in W, whatever the units of the model. */
export type CoreThermalSolveSummary = {
  analysisType: "steady_state_thermal";
  minTemperature: number;
  maxTemperature: number;
  temperatureUnits: "°C";
  maxHeatFlux: number;
  heatFluxUnits: "W/m^2" | "W/mm^2";
  appliedHeat: number;
  generatedHeat: number;
  reactionHeat: number;
  /** Heat gained from and lost to fluids, and the larger of them as a share of the heat that passes through the part. */
  convectedHeat?: { gained: number; lost: number; share: number };
  heatRateUnits: "W";
  energyBalanceRelativeError: number;
  provenance: CoreThermalSolveProvenance;
};

export type CoreSolveSummary = CoreStructuralSolveSummary | CoreModalSolveSummary | CoreBucklingSolveSummary;

const CORE_SOLVERS = [
  "opencae-core-cloud",
  "opencae-core-sparse-tet",
  "opencae-core-nonlinear-tet",
  "opencae-core-mdof-tet",
  "opencae-core-modal-tet",
  "opencae-core-buckling-tet",
  "opencae-core-harmonic-tet",
  // Legacy: the solver was removed in December 2026. Results saved with its id must still open.
  "opencae-core-webgpu-matrix-free-tet4"
] as const;

const CORE_THERMAL_SOLVER = "opencae-core-steady-thermal";

export type CoreSolveProvenance = {
  kind: "opencae_core_fea";
  solver: (typeof CORE_SOLVERS)[number];
  coreSolver?: string;
  resultSource: "computed";
  meshSource: "actual_volume_mesh" | "structured_block_core";
  units: "mm-N-s-MPa";
  coreVersion?: string;
  solverCpuVersion?: string;
  runnerVersion?: string;
};

/** Heat results stay in the units of the model; all others are converted to mm-N-s-MPa. */
export type CoreThermalSolveProvenance = Omit<CoreSolveProvenance, "solver" | "units"> & {
  solver: typeof CORE_THERMAL_SOLVER;
  units: CoordinateSystemJson["solverUnits"];
};

export type CoreSolveDiagnostics = {
  id: "core-solve-diagnostics";
  coreModelSchemaVersion: string;
  coreVersion?: string;
  solverCpuVersion?: string;
  solverMethod: string;
  meshSource: CoreSolveProvenance["meshSource"];
  nodeCount: number;
  elementCount: number;
  surfaceNodeCount: number;
  surfaceTriangleCount: number;
  connectedComponentCount: number;
  fixedNodeCount: number;
  loadNodeCount: number;
  fixedCentroid: [number, number, number];
  loadCentroid: [number, number, number];
  effectiveLeverArmMm: number;
  totalLoadVectorN: [number, number, number];
  reactionVectorN: [number, number, number];
  reactionMagnitudeN: number;
  rawMaxStressPa: number;
  displayMaxStressMpa: number;
  rawMaxDisplacementM: number;
  displayMaxDisplacementMm: number;
  engineeringStressMaxMpa: number;
  plotStressMinMpa: number;
  plotStressMaxMpa: number;
  stressRecoveryMethod: string;
  fieldSurfaceAlignment: "ok" | "invalid";
  stressFieldValueCount: number;
  displacementFieldValueCount: number;
  warnings: string[];
  stressByBeamAxisBin: Array<{
    bin: number;
    axisCenter: number;
    meanStressMpa: number;
    maxStressMpa: number;
    nodeCount: number;
  }>;
};

type CoreSolveResultBase = {
  fields: CoreResultField[];
  surfaceMesh?: SolverSurfaceMesh;
  /** Absent for meshes that mix linear and quadratic elements. */
  volume?: CoreVolumeResult;
  diagnostics: unknown[];
  provenance: CoreSolveProvenance;
  artifacts?: {
    rawUnits?: "m-N-s-Pa" | "mm-N-s-MPa";
    [key: string]: unknown;
  };
};

export type CoreStructuralSolveResult = CoreSolveResultBase & {
  analysisType?: "static_stress" | "dynamic_structural" | "harmonic_response";
  summary: CoreStructuralSolveSummary;
  /** For telling places apart. Too large to keep with a saved result. */
  elementPeaks?: CoreElementPeaks;
};

export type CoreModalSolveResult = CoreSolveResultBase & {
  analysisType: "modal_analysis";
  summary: CoreModalSolveSummary;
};

export type CoreBucklingSolveResult = CoreSolveResultBase & {
  analysisType: "linear_buckling";
  summary: CoreBucklingSolveSummary;
};

/** Kept out of `CoreSolveResult`, whose consumers count on the units of the structural results. */
export type CoreThermalSolveResult = Omit<CoreSolveResultBase, "provenance"> & {
  analysisType: "steady_state_thermal";
  summary: CoreThermalSolveSummary;
  provenance: CoreThermalSolveProvenance;
  /** In °C, one per node of the model, for loads of other studies on the same mesh. Not to be saved. */
  nodalTemperatures: ArrayLike<number>;
};

export type CoreSolveResult = CoreStructuralSolveResult | CoreModalSolveResult | CoreBucklingSolveResult;

export type CoreResultValidationIssue = {
  code: string;
  message: string;
  path: string;
};

export type CoreResultValidationReport = {
  ok: boolean;
  errors: CoreResultValidationIssue[];
  warnings: CoreResultValidationIssue[];
};

export type ProductionSurfaceFieldInvariantInput = Pick<CoreSolveResult, "surfaceMesh" | "fields">;

export type ProductionSurfaceFieldInvariantOptions = {
  stressFieldId?: string;
  displacementFieldId?: string;
  requireDisplacementVectors?: boolean;
};

type ResultModel = Pick<OpenFEAModelJson, "nodes" | "elementBlocks" | "coordinateSystem"> & {
  surfaceFacets?: Array<SurfaceFacetJson | { id: number; nodes: ArrayLike<number> }>;
};

export function solverSurfaceMeshFromModel(
  model: OpenFEAModelJson | NormalizedOpenFEAModel,
  id = "solver-surface"
): SolverSurfaceMesh {
  return solverSurfaceWithOwners(model, id).surfaceMesh;
}

/**
 * The solver surface mesh, with an element block of the material that each
 * surface node belongs to. Stress jumps between materials, so facets of
 * different materials do not share surface nodes.
 */
export function solverSurfaceWithOwners(
  model: OpenFEAModelJson | NormalizedOpenFEAModel,
  id = "solver-surface"
): { surfaceMesh: SolverSurfaceMesh; nodeBlocks: number[] } {
  const coordinates = model.nodes.coordinates;
  const volumeNodeCount = Math.floor(coordinates.length / 3);
  const facets = collectSurfaceFacets(model);
  const blockOf = elementBlockLookup(model);
  const surfaceNodesByMaterial = new Map<string | undefined, Map<number, number>>();
  const nodes: [number, number, number][] = [];
  const nodeMap: number[] = [];
  const nodeBlocks: number[] = [];
  const triangles: [number, number, number][] = [];

  for (const facet of facets) {
    if (facet.nodes.length < 3) continue;
    const block = blockOf(facet.element);
    const material = model.elementBlocks[block]?.material;
    let surfaceNodeByVolumeNode = surfaceNodesByMaterial.get(material);
    if (!surfaceNodeByVolumeNode) {
      surfaceNodeByVolumeNode = new Map();
      surfaceNodesByMaterial.set(material, surfaceNodeByVolumeNode);
    }
    for (const facetTriangle of facetTriangles(facet.nodes)) {
      const triangle = facetTriangle.map((volumeNode) => {
        const existing = surfaceNodeByVolumeNode.get(volumeNode);
        if (existing !== undefined) return existing;
        const surfaceNode = nodes.length;
        surfaceNodeByVolumeNode.set(volumeNode, surfaceNode);
        nodeMap.push(volumeNode);
        nodeBlocks.push(block);
        nodes.push(surfaceNodeCoordinates(coordinates, volumeNode, volumeNodeCount));
        return surfaceNode;
      });
      triangles.push(triangle as [number, number, number]);
    }
  }

  const surfaceMesh: SolverSurfaceMesh = {
    id,
    nodes,
    triangles,
    coordinateSpace: model.coordinateSystem?.renderCoordinateSpace ?? "solver",
    source: "opencae_core_volume_mesh",
    nodeMap,
    volumeNodeCount
  };
  assertValidSurfaceMesh(surfaceMesh);
  return { surfaceMesh, nodeBlocks };
}

/**
 * The solid mesh with the model node and an element block of each of its
 * nodes, split by material like `solverSurfaceWithOwners`. Undefined when the
 * mesh mixes element types.
 */
export function solverVolumeWithOwners(
  model: OpenFEAModelJson | NormalizedOpenFEAModel
): { volumeMesh: CoreVolumeMesh; nodeMap: number[]; nodeBlocks: number[] } | undefined {
  const types = new Set(model.elementBlocks.map((block) => block.type));
  const [type] = types;
  if (!type || types.size > 1) return undefined;
  const coordinates = model.nodes.coordinates;
  const modelNodeCount = Math.floor(coordinates.length / 3);
  const volumeNodesByMaterial = new Map<string, Int32Array>();
  const nodeMap: number[] = [];
  const nodeBlocks: number[] = [];
  const connectivity = new Uint32Array(model.elementBlocks.reduce((total, block) => total + block.connectivity.length, 0));
  let written = 0;
  model.elementBlocks.forEach((block, blockIndex) => {
    let volumeNodes = volumeNodesByMaterial.get(block.material);
    if (!volumeNodes) {
      volumeNodes = new Int32Array(modelNodeCount).fill(-1);
      volumeNodesByMaterial.set(block.material, volumeNodes);
    }
    for (const modelNode of block.connectivity) {
      if (volumeNodes[modelNode] === -1) {
        volumeNodes[modelNode] = nodeMap.length;
        nodeMap.push(modelNode);
        nodeBlocks.push(blockIndex);
      }
      connectivity[written] = volumeNodes[modelNode];
      written += 1;
    }
  });
  const nodePositions = new Float32Array(nodeMap.length * 3);
  nodeMap.forEach((modelNode, node) => {
    for (let axis = 0; axis < 3; axis += 1) nodePositions[node * 3 + axis] = coordinates[modelNode * 3 + axis];
  });
  return { volumeMesh: { nodePositions, connectivity, nodesPerElement: type === "Tet10" ? 10 : 4 }, nodeMap, nodeBlocks };
}

/** Index of the block that holds an element, counting elements through all blocks. */
function elementBlockLookup(model: OpenFEAModelJson | NormalizedOpenFEAModel): (element: number) => number {
  const ends: number[] = [];
  let end = 0;
  for (const block of model.elementBlocks) {
    end += Math.floor(block.connectivity.length / elementNodeCount(block.type));
    ends.push(end);
  }
  return (element) => Math.max(0, ends.findIndex((blockEnd) => element < blockEnd));
}

function facetTriangles(nodes: ArrayLike<number>): [number, number, number][] {
  if (nodes.length >= 6) {
    return [
      [nodes[0], nodes[3], nodes[5]],
      [nodes[3], nodes[1], nodes[4]],
      [nodes[5], nodes[4], nodes[2]],
      [nodes[3], nodes[4], nodes[5]]
    ];
  }
  return [[nodes[0], nodes[1], nodes[2]]];
}

export function createCoreResultField(
  field: Omit<CoreResultField, "values" | "min" | "max"> & { values: ArrayLike<number> }
): CoreResultField {
  const extent = finiteExtrema(field.values) ?? { min: 0, max: 0 };
  const values = Array.from(field.values);
  return {
    ...field,
    values,
    min: extent.min,
    max: extent.max
  };
}

export function validateCoreResult(result: CoreSolveResult | CoreThermalSolveResult): CoreResultValidationReport {
  if (result.analysisType === "steady_state_thermal") return validateThermalCoreResult(result);
  if (result.analysisType === "modal_analysis") return validateModalCoreResult(result);
  if (result.analysisType === "linear_buckling") return validateBucklingCoreResult(result);
  const errors: CoreResultValidationIssue[] = [];
  validateSummary(result.summary, errors);
  validateProvenance(result.provenance, errors);

  if (!result.surfaceMesh) {
    errors.push(issue("missing-surface-mesh", "Production Core results must include the solver surface mesh.", "surfaceMesh"));
  }

  if (!Array.isArray(result.fields) || result.fields.length === 0) {
    errors.push(issue("empty-fields", "Core result must contain at least one field.", "fields"));
  } else {
    result.fields.forEach((field, index) => validateField(field, index, result.surfaceMesh, errors));
    validateRequiredProductionFields(result, errors);
  }

  if (result.surfaceMesh) validateSurfaceMesh(result.surfaceMesh, errors);
  if (!result.summary.transient) {
    errors.push(...validateProductionSurfaceFieldInvariant(result).errors);
  } else {
    validateTransientProductionSurfaceFields(result, errors);
  }
  validateRequiredDiagnostics(result, errors);
  validateVolume(result.volume, errors);

  return {
    ok: errors.length === 0,
    errors,
    warnings: []
  };
}

export function validateProductionSurfaceFieldInvariant(
  result: ProductionSurfaceFieldInvariantInput,
  options: ProductionSurfaceFieldInvariantOptions = {}
): CoreResultValidationReport {
  const errors: CoreResultValidationIssue[] = [];
  const stressFieldId = options.stressFieldId ?? "stress-surface";
  const displacementFieldId = options.displacementFieldId ?? "displacement-surface";
  const surfaceMesh = result.surfaceMesh;

  if (!surfaceMesh) {
    errors.push(issue("missing-surface-mesh", "Production Core results must include the solver surface mesh.", "surfaceMesh"));
  } else {
    if ((surfaceMesh as { source?: unknown }).source !== "opencae_core_volume_mesh") {
      errors.push(issue("invalid-surface-mesh-source", "Production rendering must use the solver surface mesh, not display geometry.", "surfaceMesh.source"));
    }
    validateSurfaceMesh(surfaceMesh, errors);
  }

  const stressField = result.fields.find((field) => field.id === stressFieldId);
  const displacementField = result.fields.find((field) => field.id === displacementFieldId);
  if (!stressField) {
    errors.push(issue("missing-required-result-field", `Production Core result field ${stressFieldId} is required.`, "fields"));
  } else {
    validateProductionSurfaceField(stressField, "stress", stressFieldId, surfaceMesh, "fields.stress", errors);
  }
  if (!displacementField) {
    errors.push(issue("missing-required-result-field", `Production Core result field ${displacementFieldId} is required.`, "fields"));
  } else {
    validateProductionSurfaceField(displacementField, "displacement", displacementFieldId, surfaceMesh, "fields.displacement", errors);
    if (options.requireDisplacementVectors && displacementField.vectors === undefined) {
      errors.push(issue("missing-surface-displacement-vectors", "Solver surface displacement fields must include vectors for deformation rendering.", "fields.displacement.vectors"));
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings: []
  };
}

export function assertProductionSurfaceFieldInvariant(
  result: ProductionSurfaceFieldInvariantInput,
  options: ProductionSurfaceFieldInvariantOptions = {}
): void {
  const report = validateProductionSurfaceFieldInvariant(result, options);
  if (!report.ok) {
    const details = report.errors.map((error) => `${error.code}: ${error.message}`).join("; ");
    throw new Error(`Production solver surface invariant failed: ${details}`);
  }
}

function validateRequiredProductionFields(result: CoreStructuralSolveResult, errors: CoreResultValidationIssue[]): void {
  const transient = result.summary.transient !== undefined;
  const fields = new Map(result.fields.map((field) => [field.id, field]));
  if (!transient) {
    requireField(fields, "displacement-surface", "displacement", "node", errors);
    requireField(fields, "stress-surface", "stress", "node", errors);
    requireField(fields, "stress-von-mises-element", "stress", "element", errors);
    // When yield strength was available (signalled by the element safety-factor field),
    // the render-ready contract also requires the node-located contour field.
    if (result.fields.some((field) => field.type === "safety_factor" && field.location === "element")) {
      requireField(fields, "safety-factor-surface", "safety_factor", "node", errors);
    }
    return;
  }

  if (!result.fields.some((field) => field.type === "displacement" && field.location === "node" && field.surfaceMeshRef === result.surfaceMesh?.id)) {
    errors.push(issue("missing-required-result-field", "Dynamic Core results must include node displacement fields on the solver surface mesh.", "fields"));
  }
  if (!result.fields.some((field) => field.type === "stress" && field.location === "node" && field.surfaceMeshRef === result.surfaceMesh?.id)) {
    errors.push(issue("missing-required-result-field", "Dynamic Core results must include recovered node stress fields on the solver surface mesh.", "fields"));
  }
  if (!result.fields.some((field) => field.type === "stress" && field.location === "element" && field.surfaceMeshRef === undefined)) {
    errors.push(issue("missing-required-result-field", "Dynamic Core results must include raw element engineering stress fields.", "fields"));
  }
}

function validateTransientProductionSurfaceFields(result: CoreStructuralSolveResult, errors: CoreResultValidationIssue[]): void {
  const surfaceMesh = result.surfaceMesh;
  const surfaceNodeFields = result.fields.filter(
    (field) =>
      field.location === "node" &&
      (field.type === "stress" ||
        field.type === "displacement" ||
        field.type === "velocity" ||
        field.type === "acceleration" ||
        field.type === "safety_factor")
  );
  for (const field of surfaceNodeFields) {
    validateTransientSurfaceNodeField(field, surfaceMesh, errors);
  }

  // Render-ready transient contract: every frame that carries a node displacement field
  // must also carry a node stress field on the same surface frame, and — when the result
  // has safety-factor data at all — a node safety_factor field for the same frame.
  // A frame missing these renders as a flat/stale contour in the viewer.
  const hasSafetyFactorFields = result.fields.some((field) => field.type === "safety_factor");
  const displacementSurfaceFields = result.fields.filter(
    (field) => field.type === "displacement" && field.location === "node" && field.surfaceMeshRef === surfaceMesh?.id
  );
  for (const displacementField of displacementSurfaceFields) {
    const hasFrameStress = result.fields.some(
      (field) =>
        field.type === "stress" &&
        field.location === "node" &&
        field.surfaceMeshRef === surfaceMesh?.id &&
        field.frameIndex === displacementField.frameIndex
    );
    if (!hasFrameStress) {
      errors.push(
        issue(
          "missing-required-result-field",
          `Dynamic Core displacement frame ${displacementField.frameIndex} requires a matching node stress field on the solver surface mesh.`,
          "fields"
        )
      );
    }
    if (hasSafetyFactorFields) {
      const hasFrameSafetyFactor = result.fields.some(
        (field) =>
          field.type === "safety_factor" &&
          field.location === "node" &&
          field.surfaceMeshRef === surfaceMesh?.id &&
          field.frameIndex === displacementField.frameIndex
      );
      if (!hasFrameSafetyFactor) {
        errors.push(
          issue(
            "missing-required-result-field",
            `Dynamic Core displacement frame ${displacementField.frameIndex} requires a matching node safety_factor field on the solver surface mesh.`,
            "fields"
          )
        );
      }
    }
  }

  const stressFields = result.fields.filter((field) => field.type === "stress" && field.location === "node" && field.surfaceMeshRef === surfaceMesh?.id);
  for (const stressField of stressFields) {
    const displacementField = result.fields.find(
      (field) =>
        field.type === "displacement" &&
        field.location === "node" &&
        field.surfaceMeshRef === surfaceMesh?.id &&
        field.frameIndex === stressField.frameIndex &&
        field.timeSeconds === stressField.timeSeconds
    );
    if (!displacementField) {
      errors.push(issue("missing-required-result-field", "Dynamic Core stress fields must have a matching displacement field on the same solver surface frame.", "fields"));
      continue;
    }
    errors.push(
      ...validateProductionSurfaceFieldInvariant(
        {
          surfaceMesh,
          fields: [stressField, displacementField]
        },
        {
          stressFieldId: stressField.id,
          displacementFieldId: displacementField.id
        }
      ).errors
    );
  }
}

function validateTransientSurfaceNodeField(
  field: CoreResultField,
  surfaceMesh: SolverSurfaceMesh | undefined,
  errors: CoreResultValidationIssue[]
): void {
  const path = `fields.${field.id}`;
  if (!surfaceMesh) return;
  if (field.surfaceMeshRef !== surfaceMesh.id) {
    errors.push(issue("missing-surface-mesh-reference", "Dynamic solver-surface node fields must reference the solver surface mesh.", `${path}.surfaceMeshRef`));
  }
  if (field.values.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-length-mismatch", "Dynamic solver-surface node field length must match surface node count.", `${path}.values`));
  }
  if (field.samples !== undefined && field.samples.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-sample-length-mismatch", "Dynamic solver-surface node field samples must align one-to-one with surface nodes.", `${path}.samples`));
  }
  if (field.vectors !== undefined && field.vectors.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-vector-length-mismatch", "Dynamic solver-surface node field vectors must align one-to-one with surface nodes.", `${path}.vectors`));
  }
}

function requireField(
  fields: Map<string, CoreResultField>,
  id: string,
  type: CoreResultField["type"],
  location: CoreResultField["location"],
  errors: CoreResultValidationIssue[]
): void {
  const field = fields.get(id);
  if (!field) {
    errors.push(issue("missing-required-result-field", `Production Core result field ${id} is required.`, "fields"));
    return;
  }
  if (field.type !== type || field.location !== location) {
    errors.push(issue("required-result-field-shape-mismatch", `Production Core result field ${id} has the wrong type or location.`, `fields.${id}`));
  }
}

function validateProductionSurfaceField(
  field: CoreResultField,
  expectedType: CoreResultField["type"],
  expectedId: string,
  surfaceMesh: SolverSurfaceMesh | undefined,
  path: string,
  errors: CoreResultValidationIssue[]
): void {
  if (field.id !== expectedId) {
    errors.push(issue("required-result-field-shape-mismatch", `Production Core result field ${expectedId} has the wrong id.`, `${path}.id`));
  }
  if (field.type !== expectedType) {
    errors.push(issue("required-result-field-shape-mismatch", `Production Core result field ${expectedId} has the wrong type.`, `${path}.type`));
  }
  if (field.location !== "node") {
    errors.push(issue("surface-field-location-mismatch", "Surface mesh fields must be node fields.", `${path}.location`));
  }
  if (!surfaceMesh) return;
  if (field.surfaceMeshRef !== surfaceMesh.id) {
    errors.push(issue("missing-surface-mesh-reference", "Core result field surfaceMeshRef must reference the solver surface mesh.", `${path}.surfaceMeshRef`));
  }
  if (field.values.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-length-mismatch", "Solver surface field length does not match surface node count.", `${path}.values`));
  }
  if (field.samples !== undefined && field.samples.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-sample-length-mismatch", "Surface mesh field samples must align one-to-one with surface nodes.", `${path}.samples`));
  }
  if (field.vectors !== undefined && field.vectors.length !== surfaceMesh.nodes.length) {
    errors.push(issue("surface-field-vector-length-mismatch", "Surface mesh field vectors must align one-to-one with surface nodes.", `${path}.vectors`));
  }
}

function validateRequiredDiagnostics(result: CoreStructuralSolveResult, errors: CoreResultValidationIssue[]): void {
  const diagnostic = result.diagnostics.find(
    (candidate): candidate is { id: "core-solve-diagnostics"; fieldSurfaceAlignment?: unknown; stressFieldValueCount?: unknown; displacementFieldValueCount?: unknown; surfaceNodeCount?: unknown } =>
      !!candidate &&
      typeof candidate === "object" &&
      (candidate as { id?: unknown }).id === "core-solve-diagnostics"
  );
  if (!diagnostic) {
    errors.push(issue("missing-core-solve-diagnostics", "Production Core results must include core-solve-diagnostics.", "diagnostics"));
    return;
  }
  if (diagnostic.fieldSurfaceAlignment !== "ok") {
    errors.push(issue("invalid-field-surface-alignment", "Core solve diagnostics must report ok field surface alignment.", "diagnostics.core-solve-diagnostics.fieldSurfaceAlignment"));
  }
  const surfaceNodeCount = result.surfaceMesh?.nodes.length;
  if (
    surfaceNodeCount !== undefined &&
    (diagnostic.surfaceNodeCount !== surfaceNodeCount ||
      diagnostic.stressFieldValueCount !== surfaceNodeCount ||
      diagnostic.displacementFieldValueCount !== surfaceNodeCount)
  ) {
    errors.push(issue("diagnostic-surface-field-count-mismatch", "Core solve diagnostics must match solver surface field counts.", "diagnostics.core-solve-diagnostics"));
  }
}

function validateProvenance(provenance: CoreSolveProvenance, errors: CoreResultValidationIssue[]): void {
  validateCoreOrigin(provenance, CORE_SOLVERS, errors);
  if (provenance.units !== "mm-N-s-MPa") {
    errors.push(issue("invalid-provenance-units", "Production Core result provenance units must be mm-N-s-MPa.", "provenance.units"));
  }
}

function validateThermalProvenance(provenance: CoreThermalSolveProvenance, errors: CoreResultValidationIssue[]): void {
  validateCoreOrigin(provenance, [CORE_THERMAL_SOLVER], errors);
  if (provenance.units !== "m-N-s-Pa" && provenance.units !== "mm-N-s-MPa") {
    errors.push(issue("invalid-provenance-units", "Thermal Core result provenance units must be the units of the model.", "provenance.units"));
  }
}

/** Only a computed result of a Core solver on a real mesh may pass as one. */
function validateCoreOrigin(
  provenance: CoreSolveProvenance | CoreThermalSolveProvenance,
  solvers: readonly string[],
  errors: CoreResultValidationIssue[]
): void {
  if (provenance.kind !== "opencae_core_fea") {
    errors.push(issue("invalid-provenance", "Core result provenance kind must be opencae_core_fea.", "provenance.kind"));
  }
  if (provenance.resultSource !== "computed") {
    errors.push(issue("invalid-provenance", "Production Core result provenance must be computed.", "provenance.resultSource"));
  }
  if (!solvers.includes(provenance.solver)) {
    errors.push(issue("invalid-provenance", "Production Core result solver must be an OpenFEA Core solver.", "provenance.solver"));
  }
  if (provenance.meshSource !== "actual_volume_mesh" && provenance.meshSource !== "structured_block_core") {
    errors.push(issue("invalid-provenance", "Production Core result meshSource must be actual Core mesh data.", "provenance.meshSource"));
  }
}

function collectSurfaceFacets(model: OpenFEAModelJson | NormalizedOpenFEAModel): SurfaceFacetJson[] {
  // model.surfaceFacets is a boundary-condition selection artifact and may cover only the
  // tagged faces (Gmsh writes 2D elements solely for physical groups), so the render skin
  // must be derived from the volume connectivity: faces owned by exactly one element.
  const boundary = extractBoundarySurfaceFacets({
    nodes: {
      coordinates: Array.from(model.nodes.coordinates)
    },
    elementBlocks: model.elementBlocks.map((block) => ({
      name: block.name,
      type: block.type,
      material: block.material,
      connectivity: Array.from(block.connectivity)
    })) as ElementBlockJson[]
  });
  if (boundary.length > 0) return boundary;

  return (model.surfaceFacets ?? []).map((facet) => ({
    ...facet,
    nodes: Array.from(facet.nodes)
  })) as SurfaceFacetJson[];
}

function validateSummary(summary: CoreStructuralSolveSummary, errors: CoreResultValidationIssue[]): void {
  if (!Number.isFinite(summary.maxStress)) {
    errors.push(issue("non-finite-summary", "Summary maxStress must be finite.", "summary.maxStress"));
  }
  if (summary.maxStressUnits !== "MPa") {
    errors.push(issue("missing-summary-units", "Summary maxStressUnits must be MPa.", "summary.maxStressUnits"));
  }
  if (!Number.isFinite(summary.maxDisplacement)) {
    errors.push(issue("non-finite-summary", "Summary maxDisplacement must be finite.", "summary.maxDisplacement"));
  }
  if (summary.maxDisplacementUnits !== "mm") {
    errors.push(issue("missing-summary-units", "Summary maxDisplacementUnits must be mm.", "summary.maxDisplacementUnits"));
  }
  if (summary.safetyFactor !== undefined && !Number.isFinite(summary.safetyFactor)) {
    errors.push(issue("non-finite-summary", "Summary safetyFactor must be finite when present.", "summary.safetyFactor"));
  }
  if (!Number.isFinite(summary.reactionForce)) {
    errors.push(issue("non-finite-summary", "Summary reactionForce must be finite.", "summary.reactionForce"));
  }
  if (summary.reactionForceUnits !== "N") {
    errors.push(issue("missing-summary-units", "Summary reactionForceUnits must be N.", "summary.reactionForceUnits"));
  }
  if (summary.frequencyResponse) validateFrequencyResponse(summary.frequencyResponse, errors);
  if (summary.nonlinear && !(summary.nonlinear.loadFraction > 0 && summary.nonlinear.loadFraction <= 1)) {
    errors.push(issue("invalid-load-fraction", "The solved share of the load must be above 0 and at most 1.", "summary.nonlinear.loadFraction"));
  }
  if (!summary.provenance) {
    errors.push(issue("missing-summary-provenance", "Summary provenance must be present.", "summary.provenance"));
  } else {
    validateProvenance(summary.provenance, errors);
  }
}

function validateFrequencyResponse(response: CoreFrequencyResponse, errors: CoreResultValidationIssue[]): void {
  const path = "summary.frequencyResponse";
  const { frequenciesHz, displacementAmplitudes, peakFrequencyHz } = response;
  if (!frequenciesHz.length || displacementAmplitudes.length !== frequenciesHz.length) {
    errors.push(issue("frequency-response-mismatch", "A frequency response needs one amplitude per swept frequency.", path));
  }
  if (!displacementAmplitudes.every((value) => value >= 0 && Number.isFinite(value)) || frequenciesHz.some((value, index) => !(value >= 0) || value <= (frequenciesHz[index - 1] ?? -1))) {
    errors.push(issue("invalid-frequency-response", "Swept frequencies must ascend from 0 or above, with finite amplitudes.", path));
  }
  if (!frequenciesHz.includes(peakFrequencyHz)) {
    errors.push(issue("invalid-frequency-response", "The peak frequency must be one of the swept frequencies.", `${path}.peakFrequencyHz`));
  }
}

function validateModalCoreResult(result: CoreModalSolveResult): CoreResultValidationReport {
  const errors: CoreResultValidationIssue[] = [];
  validateModes(result, "modal_analysis", "Modal", errors, (field) => field.frequencyHz! > 0 && field.eigenvalue! > 0);
  if (result.summary.massParticipation) validateModalMassParticipation(result.summary, errors);
  validateVolume(result.volume, errors);
  return { ok: errors.length === 0, errors, warnings: [] };
}

function validateBucklingCoreResult(result: CoreBucklingSolveResult): CoreResultValidationReport {
  const errors: CoreResultValidationIssue[] = [];
  validateModes(result, "linear_buckling", "Buckling", errors, (field) => field.loadFactor! > 0);
  const { maxStress, maxDisplacement, yieldLoadFactor } = result.summary.reference;
  if (![maxStress, maxDisplacement].every(Number.isFinite) || (yieldLoadFactor !== undefined && !(yieldLoadFactor > 0))) {
    errors.push(issue("non-finite-summary", "The buckling reference solution must be finite.", "summary.reference"));
  }
  validateVolume(result.volume, errors);
  return { ok: errors.length === 0, errors, warnings: [] };
}

function validateThermalCoreResult(result: CoreThermalSolveResult): CoreResultValidationReport {
  const errors: CoreResultValidationIssue[] = [];
  const { summary, fields, surfaceMesh, nodalTemperatures } = result;
  validateThermalProvenance(result.provenance, errors);
  validateThermalSummary(summary, errors);
  if (!surfaceMesh) {
    errors.push(issue("missing-surface-mesh", "Thermal results must include the solver surface mesh.", "surfaceMesh"));
  } else {
    validateSurfaceMesh(surfaceMesh, errors);
  }
  fields.forEach((field, index) => validateField(field, index, surfaceMesh, errors));
  for (const type of ["temperature", "heat_flux"] as const) {
    if (!fields.some((field) => field.type === type && field.location === "node" && field.surfaceMeshRef === surfaceMesh?.id)) {
      errors.push(issue("missing-required-result-field", `Thermal results must include a node ${type} field on the solver surface mesh.`, "fields"));
    }
  }
  if (surfaceMesh?.volumeNodeCount !== undefined && nodalTemperatures.length !== surfaceMesh.volumeNodeCount) {
    errors.push(issue("nodal-temperature-length-mismatch", "Thermal results must have one temperature per node of the model.", "nodalTemperatures"));
  }
  // The surface does not have the nodes inside, and a mesh of mixed elements has no volume fields.
  if (!Array.prototype.every.call(nodalTemperatures, Number.isFinite)) {
    errors.push(issue("non-finite-nodal-temperature", "Temperatures must be finite at every node of the model.", "nodalTemperatures"));
  }
  validateVolume(result.volume, errors);
  return { ok: errors.length === 0, errors, warnings: [] };
}

function validateThermalSummary(summary: CoreThermalSolveSummary, errors: CoreResultValidationIssue[]): void {
  const { minTemperature, maxTemperature, maxHeatFlux, appliedHeat, generatedHeat, reactionHeat, energyBalanceRelativeError, convectedHeat } = summary;
  const figures = { minTemperature, maxTemperature, maxHeatFlux, appliedHeat, generatedHeat, reactionHeat, energyBalanceRelativeError, ...convectedHeat };
  for (const [name, value] of Object.entries(figures)) {
    if (!Number.isFinite(value)) errors.push(issue("non-finite-summary", `Summary ${name} must be finite.`, `summary.${name in summary ? name : `convectedHeat.${name}`}`));
  }
  if (minTemperature > maxTemperature || maxHeatFlux < 0 || energyBalanceRelativeError < 0) {
    errors.push(issue("invalid-thermal-summary", "Summary temperatures must be ordered, and the heat flux and the balance error at least 0.", "summary"));
  }
  if (summary.temperatureUnits !== "°C" || !["W/m^2", "W/mm^2"].includes(summary.heatFluxUnits) || summary.heatRateUnits !== "W") {
    errors.push(issue("missing-summary-units", "Thermal summaries must be in °C, W/m^2 or W/mm^2, and W.", "summary"));
  }
  if (!summary.provenance) {
    errors.push(issue("missing-summary-provenance", "Summary provenance must be present.", "summary.provenance"));
  } else {
    validateThermalProvenance(summary.provenance, errors);
  }
}

/** What natural frequencies and buckling modes have in common: one normalized shape per reported mode. */
function validateModes(
  result: CoreModalSolveResult | CoreBucklingSolveResult,
  analysisType: CoreModalSolveResult["analysisType"] | CoreBucklingSolveResult["analysisType"],
  label: "Modal" | "Buckling",
  errors: CoreResultValidationIssue[],
  hasPositiveEigenvalue: (field: CoreResultField) => boolean
): void {
  const { summary, fields, surfaceMesh } = result;
  const kind = label.toLowerCase();
  validateProvenance(result.provenance, errors);
  if (summary.analysisType !== analysisType) {
    errors.push(issue(`invalid-${kind}-summary`, `${label} result summary must identify ${analysisType}.`, "summary.analysisType"));
  }
  if (!Number.isInteger(summary.requestedModeCount) || summary.requestedModeCount < 1 || summary.requestedModeCount > MAX_MODE_COUNT) {
    errors.push(issue(`invalid-${kind}-mode-count`, `${label} requestedModeCount must be an integer from 1 through ${MAX_MODE_COUNT}.`, "summary.requestedModeCount"));
  }
  if (summary.convergedModeCount !== summary.modes.length || fields.length !== summary.modes.length) {
    errors.push(issue(`${kind}-mode-count-mismatch`, `${label} fields and mode summaries must match convergedModeCount.`, "summary.convergedModeCount"));
  }
  if (summary.convergedModeCount < summary.requestedModeCount && !summary.warning) {
    errors.push(issue("missing-partial-convergence-warning", `Partially converged ${kind} results require an explicit warning.`, "summary.warning"));
  }
  if (!surfaceMesh) {
    errors.push(issue("missing-surface-mesh", `${label} results must include the solver surface mesh.`, "surfaceMesh"));
  } else {
    validateSurfaceMesh(surfaceMesh, errors);
  }
  fields.forEach((field, index) => {
    validateField(field, index, surfaceMesh, errors);
    if (field.type !== "mode_shape" || field.location !== "node" || field.units !== "normalized") {
      errors.push(issue(`invalid-${kind}-field`, `${label} fields must be normalized node-located mode_shape vectors.`, `fields[${index}]`));
    }
    if (!field.vectors || field.vectors.length !== surfaceMesh?.nodes.length) {
      errors.push(issue(`missing-${kind}-vectors`, `${label} mode_shape fields require one vector per solver surface node.`, `fields[${index}].vectors`));
    }
    if (!Number.isInteger(field.modeIndex) || !hasPositiveEigenvalue(field) || !(field.scaledResidual! >= 0)) {
      errors.push(issue(`invalid-${kind}-metadata`, `${label} fields require a mode number, a positive eigenvalue and a non-negative scaled residual.`, `fields[${index}]`));
    }
  });
  const diagnosticId = `${kind}-solve-diagnostics`;
  if (!result.diagnostics.some((candidate) => candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === diagnosticId)) {
    errors.push(issue(`missing-${kind}-diagnostics`, `${label} results require ${diagnosticId}.`, "diagnostics"));
  }
}

function validateModalMassParticipation(summary: CoreModalSolveSummary, errors: CoreResultValidationIssue[]): void {
  const participation = summary.massParticipation!;
  const path = "summary.massParticipation";
  if (participation.massUnits !== "kg" && participation.massUnits !== "t") {
    errors.push(issue("invalid-mass-participation-units", "Mass participation massUnits must be kg or t.", `${path}.massUnits`));
  }
  if (!(participation.totalMass > 0) || !Number.isFinite(participation.totalMass)) {
    errors.push(issue("invalid-mass-participation-total", "Mass participation totalMass must be positive and finite.", `${path}.totalMass`));
  }
  if (!finiteTriple(participation.unconstrainedMass)) {
    errors.push(issue("invalid-mass-participation-total", "Mass participation unconstrainedMass must contain three finite numbers.", `${path}.unconstrainedMass`));
  }
  const modeIndexes = summary.modes.map((mode) => mode.modeIndex);
  if (participation.modes.length !== modeIndexes.length || participation.modes.some((mode, index) => mode.modeIndex !== modeIndexes[index])) {
    errors.push(issue("mass-participation-mode-mismatch", "Mass participation entries must match the converged modes in order.", `${path}.modes`));
  }
  participation.modes.forEach((mode, index) => {
    const values = [mode.participationFactor, mode.effectiveMass, mode.effectiveMassRatio, mode.cumulativeEffectiveMassRatio];
    if (!values.every(finiteTriple) || mode.effectiveMass.some((value) => value < 0)) {
      errors.push(issue("invalid-mass-participation-mode", "Mass participation values must be finite with non-negative effective mass.", `${path}.modes[${index}]`));
    }
  });
}

function finiteTriple(value: unknown): boolean {
  return Array.isArray(value) && value.length === 3 && value.every((component) => typeof component === "number" && Number.isFinite(component));
}

function validateField(
  field: CoreResultField,
  index: number,
  surfaceMesh: SolverSurfaceMesh | undefined,
  errors: CoreResultValidationIssue[]
): void {
  const path = `fields[${index}]`;
  if (!Array.isArray(field.values) || field.values.length === 0) {
    errors.push(issue("empty-field-values", "Core result field values must be non-empty.", `${path}.values`));
  }
  field.values.forEach((value, valueIndex) => {
    if (!Number.isFinite(value)) {
      errors.push(issue("non-finite-field-value", "Core result field values must be finite.", `${path}.values[${valueIndex}]`));
    }
  });
  if (field.tensorValues !== undefined) {
    if (field.tensorValues.length !== field.values.length * 6) {
      errors.push(issue("invalid-field-tensor-length", "Stress tensors must contain six components per scalar value.", `${path}.tensorValues`));
    }
    field.tensorValues.forEach((value, valueIndex) => {
      if (!Number.isFinite(value)) {
        errors.push(issue("non-finite-field-tensor", "Stress tensor components must be finite.", `${path}.tensorValues[${valueIndex}]`));
      }
    });
  }
  if (field.vectors !== undefined) {
    field.vectors.forEach((vector, vectorIndex) => {
      for (let component = 0; component < 3; component += 1) {
        if (!Number.isFinite(vector[component])) {
          errors.push(issue("non-finite-field-vector", "Core result field vectors must be finite.", `${path}.vectors[${vectorIndex}]`));
        }
      }
    });
  }
  if (!Number.isFinite(field.min) || !Number.isFinite(field.max) || field.min > field.max) {
    errors.push(issue("invalid-field-range", "Core result field min/max must be finite and ordered.", path));
  }
  if (typeof field.units !== "string" || field.units.length === 0) {
    errors.push(issue("missing-field-units", "Core result field units must be present.", `${path}.units`));
  }
  if (field.values.length > 0 && field.values.every(Number.isFinite)) {
    const { min: actualMin, max: actualMax } = finiteExtrema(field.values)!;
    if (field.min > actualMin + 1e-12 || field.max < actualMax - 1e-12) {
      errors.push(issue("invalid-field-range", "Core result field min/max must enclose field values.", path));
    }
  }
  if (requiresFrameMetadata(field) && (!Number.isInteger(field.frameIndex) || !Number.isFinite(field.timeSeconds))) {
    errors.push(issue("missing-frame-metadata", "Dynamic Core result fields must include frameIndex and timeSeconds.", path));
  }
  if (field.surfaceMeshRef !== undefined) {
    if (!surfaceMesh || field.surfaceMeshRef !== surfaceMesh.id) {
      errors.push(issue("missing-surface-mesh-reference", "Core result field surfaceMeshRef must reference the result surface mesh.", `${path}.surfaceMeshRef`));
    } else {
      if (field.location !== "node") {
        errors.push(issue("surface-field-location-mismatch", "Surface mesh fields must be node fields.", `${path}.location`));
      }
      if (field.values.length !== surfaceMesh.nodes.length) {
        errors.push(issue("surface-field-length-mismatch", "Solver surface field length does not match surface mesh node count.", `${path}.values`));
      }
      if (field.samples !== undefined && field.samples.length !== surfaceMesh.nodes.length) {
        errors.push(issue("surface-field-sample-length-mismatch", "Surface mesh field samples must align one-to-one with surface nodes.", `${path}.samples`));
      }
      if (field.vectors !== undefined && field.vectors.length !== surfaceMesh.nodes.length) {
        errors.push(issue("surface-field-vector-length-mismatch", "Surface mesh field vectors must align one-to-one with surface nodes.", `${path}.vectors`));
      }
    }
  }
}

function validateSurfaceMesh(surfaceMesh: SolverSurfaceMesh, errors: CoreResultValidationIssue[]): void {
  if (!Array.isArray(surfaceMesh.nodes) || surfaceMesh.nodes.length === 0) {
    errors.push(issue("empty-surface-mesh-nodes", "Surface mesh must include at least one node.", "surfaceMesh.nodes"));
  }
  if (!Array.isArray(surfaceMesh.triangles) || surfaceMesh.triangles.length === 0) {
    errors.push(issue("empty-surface-mesh-triangles", "Surface mesh must include at least one triangle.", "surfaceMesh.triangles"));
  }
  surfaceMesh.nodes.forEach((node, nodeIndex) => {
    for (let component = 0; component < 3; component += 1) {
      if (!Number.isFinite(node[component])) {
        errors.push(issue("non-finite-surface-node", "Surface mesh node coordinates must be finite.", `surfaceMesh.nodes[${nodeIndex}]`));
      }
    }
  });
  surfaceMesh.triangles.forEach((triangle, triangleIndex) => {
    for (const node of triangle) {
      if (!Number.isInteger(node) || node < 0 || node >= surfaceMesh.nodes.length) {
        errors.push(
          issue(
            "invalid-surface-triangle-node",
            "Surface mesh triangle references a missing surface node.",
            `surfaceMesh.triangles[${triangleIndex}]`
          )
        );
      }
    }
  });
  if (!Array.isArray(surfaceMesh.nodeMap)) {
    errors.push(issue("invalid-surface-node-map", "Surface mesh nodeMap must be present.", "surfaceMesh.nodeMap"));
    return;
  }
  if (surfaceMesh.nodeMap.length !== surfaceMesh.nodes.length) {
    errors.push(issue("invalid-surface-node-map", "Surface mesh nodeMap must align one-to-one with surface nodes.", "surfaceMesh.nodeMap"));
  }
  surfaceMesh.nodeMap.forEach((volumeNode, index) => {
    if (!Number.isInteger(volumeNode) || volumeNode < 0) {
      errors.push(issue("invalid-surface-node-map", "Surface mesh nodeMap entries must be non-negative node ids.", `surfaceMesh.nodeMap[${index}]`));
    } else if (surfaceMesh.volumeNodeCount !== undefined && volumeNode >= surfaceMesh.volumeNodeCount) {
      errors.push(issue("invalid-surface-node-map", "Surface mesh nodeMap entries must reference existing volume nodes.", `surfaceMesh.nodeMap[${index}]`));
    }
  });
}

/** Values inside the part must describe the nodes of the solid mesh they come with. */
function validateVolume(volume: CoreVolumeResult | undefined, errors: CoreResultValidationIssue[]): void {
  if (!volume) return;
  const { nodePositions, connectivity, nodesPerElement, yieldStrengths } = volume.mesh;
  const nodeCount = nodePositions.length / 3;
  const wholeElements = connectivity.length > 0 && connectivity.length % nodesPerElement === 0;
  if (!Number.isInteger(nodeCount) || !wholeElements || !connectivity.every((node) => node < nodeCount) || !nodePositions.every(Number.isFinite)) {
    errors.push(issue("invalid-volume-mesh", "The volume mesh must hold finite nodes and whole elements that refer to them.", "volume.mesh"));
  }
  if (yieldStrengths && yieldStrengths.length !== nodeCount) {
    errors.push(issue("misaligned-volume-field", "Yield strengths must have one value per volume node.", "volume.mesh.yieldStrengths"));
  }
  volume.states.forEach(({ fields, displacement }, index) => {
    if (fields.some(({ values }) => values.length !== nodeCount) || (displacement && displacement.length !== nodeCount * 3)) {
      errors.push(issue("misaligned-volume-field", "Volume fields must have one value per volume node.", `volume.states[${index}]`));
    }
    if (!fields.every(({ values }) => values.every(Number.isFinite)) || (displacement && !displacement.every(Number.isFinite))) {
      errors.push(issue("non-finite-volume-field", "Volume field values must be finite.", `volume.states[${index}]`));
    }
  });
}

function surfaceNodeCoordinates(
  coordinates: ArrayLike<number>,
  volumeNode: number,
  volumeNodeCount: number
): [number, number, number] {
  if (!Number.isInteger(volumeNode) || volumeNode < 0 || volumeNode >= volumeNodeCount) {
    throw new Error(`Surface mesh facet references invalid volume node ${volumeNode}.`);
  }
  const offset = volumeNode * 3;
  const point: [number, number, number] = [
    coordinates[offset],
    coordinates[offset + 1],
    coordinates[offset + 2]
  ];
  if (!point.every(Number.isFinite)) {
    throw new Error(`Surface mesh facet references non-finite coordinates for volume node ${volumeNode}.`);
  }
  return point;
}

function assertValidSurfaceMesh(surfaceMesh: SolverSurfaceMesh): void {
  if (surfaceMesh.nodeMap.length !== surfaceMesh.nodes.length) {
    throw new Error("Surface mesh nodeMap must align one-to-one with surface nodes.");
  }
  const volumeNodeCount = surfaceMesh.volumeNodeCount ?? Number.POSITIVE_INFINITY;
  for (let index = 0; index < surfaceMesh.nodeMap.length; index += 1) {
    const volumeNode = surfaceMesh.nodeMap[index];
    if (!Number.isInteger(volumeNode) || volumeNode < 0 || volumeNode >= volumeNodeCount) {
      throw new Error(`Surface mesh nodeMap entry ${index} references invalid volume node ${volumeNode}.`);
    }
  }
  for (let triangleIndex = 0; triangleIndex < surfaceMesh.triangles.length; triangleIndex += 1) {
    for (const surfaceNode of surfaceMesh.triangles[triangleIndex]) {
      if (!Number.isInteger(surfaceNode) || surfaceNode < 0 || surfaceNode >= surfaceMesh.nodes.length) {
        throw new Error(`Surface mesh triangle ${triangleIndex} references invalid surface node ${surfaceNode}.`);
      }
    }
  }
}

function requiresFrameMetadata(field: CoreResultField): boolean {
  return (
    field.type === "velocity" ||
    field.type === "acceleration" ||
    field.frameIndex !== undefined ||
    field.timeSeconds !== undefined
  );
}

function issue(code: string, message: string, path: string): CoreResultValidationIssue {
  return { code, message, path };
}
