export const OPENFEA_MODEL_SCHEMA = "opencae.model";
export const OPENFEA_MODEL_SCHEMA_VERSION = "0.4.0";
export const OPENFEA_PREVIOUS_MODEL_SCHEMA_VERSION = "0.3.0";
export const OPENFEA_LEGACY_MODEL_SCHEMA_VERSION = "0.2.0";
export const OPENFEA_OLDEST_MODEL_SCHEMA_VERSION = "0.1.0";

/** Most vibration or buckling modes one solve reports. */
export const MAX_MODE_COUNT = 30;

export type OpenFEAModelSchemaVersion =
  | typeof OPENFEA_MODEL_SCHEMA_VERSION
  | typeof OPENFEA_PREVIOUS_MODEL_SCHEMA_VERSION
  | typeof OPENFEA_LEGACY_MODEL_SCHEMA_VERSION
  | typeof OPENFEA_OLDEST_MODEL_SCHEMA_VERSION;

export type ElementType = "Tet4" | "Tet10";

export type OpenFEAModelJson = {
  schema: typeof OPENFEA_MODEL_SCHEMA;
  schemaVersion: OpenFEAModelSchemaVersion;
  nodes: {
    coordinates: number[];
  };
  materials: IsotropicLinearElasticMaterialJson[];
  elementBlocks: ElementBlockJson[];
  nodeSets: NodeSetJson[];
  elementSets: ElementSetJson[];
  boundaryConditions: BoundaryConditionJson[];
  loads: LoadJson[];
  steps: StepJson[];
  surfaceFacets?: SurfaceFacetJson[];
  surfaceSets?: SurfaceSetJson[];
  coordinateSystem?: CoordinateSystemJson;
  meshProvenance?: MeshProvenanceJson;
  meshConnections?: MeshConnectionJson[];
};

export type IsotropicLinearElasticMaterialJson = {
  name: string;
  type: "isotropicLinearElastic";
  /** Young's modulus in Pa (m-N-s-Pa) or MPa (mm-N-s-MPa). */
  youngModulus: number;
  poissonRatio: number;
  /** Yield strength in Pa (m-N-s-Pa) or MPa (mm-N-s-MPa). */
  yieldStrength?: number;
  /**
   * Mass density in the model's solver unit system: kg/m^3 for m-N-s-Pa,
   * tonne/mm^3 for mm-N-s-MPa (1 kg/m^3 = 1e-12 tonne/mm^3). Intake paths must
   * convert catalog densities; the solver consumes the value as-is in solver
   * length units.
   */
  density?: number;
  /** Isotropic conductivity in W/(m*K) for m-N-s-Pa or W/(mm*K) for mm-N-s-MPa. */
  thermalConductivity?: number;
  /** Secant coefficient of linear thermal expansion, per kelvin. */
  thermalExpansion?: number;
  /**
   * Yield stress against equivalent plastic strain, as pairs joined by straight
   * lines and constant after the last one. Starts at zero strain; neither value
   * may decrease. Only the nonlinear static solver lets the material yield.
   */
  hardening?: Array<[plasticStrain: number, stress: number]>;
};

export type ElementBlockJson = {
  name: string;
  type: ElementType;
  material: string;
  connectivity: number[];
};

export type Tet4ElementBlockJson = ElementBlockJson & {
  type: "Tet4";
};

export type Tet10ElementBlockJson = ElementBlockJson & {
  type: "Tet10";
};

export type NodeSetJson = {
  name: string;
  nodes: number[];
};

export type ElementSetJson = {
  name: string;
  elements: number[];
};

export type SurfaceFacetJson = {
  id: number;
  element: number;
  elementFace: number;
  nodes: number[];
  area?: number;
  normal?: [number, number, number];
  center?: [number, number, number];
  sourceFaceId?: string;
  sourceSelectionRef?: string;
};

export type SurfaceSetJson = {
  name: string;
  facets: number[];
};

export type CoordinateSystemJson = {
  solverUnits: "m-N-s-Pa" | "mm-N-s-MPa";
  renderCoordinateSpace?: "solver" | "display_model";
};

export type MeshProvenanceJson = {
  meshSource:
    | "actual_volume_mesh"
    | "structured_block_core"
    | "uploaded_volume_mesh"
    | "gmsh_volume_mesh"
    | "display_bounds_proxy";
  solver?: string;
  resultSource?: string;
  kind?: string;
};

export type MeshConnectionJson = {
  type: "tie" | "contact" | "fuse";
  source: string;
  target: string;
  /** Small-sliding node-to-surface search tolerance in solver length units. */
  searchTolerance?: number;
  /** Dimensionless multiplier on E*h for penalty MPC enforcement. */
  penaltyScale?: number;
  formulation?: "frictionless";
  kinematics?: "small_sliding";
  /**
   * Contact only: the surfaces may come apart, close gaps and slide. Without
   * it a contact holds in both directions, which keeps the model linear.
   */
  separation?: boolean;
  /** Coulomb coefficient of a separable contact. */
  frictionCoefficient?: number;
};

export type PhysicalGroupJson = {
  name: string;
  dimension: 2 | 3;
  sourceSelectionRef?: string;
  sourceFaceId?: string;
  facets?: number[];
  elements?: number[];
  material?: string;
};

export type BoundaryConditionJson =
  | FixedBoundaryConditionJson
  | PrescribedDisplacementBoundaryConditionJson
  | PrescribedTemperatureBoundaryConditionJson
  | ConvectionBoundaryConditionJson
  | ElasticSupportBoundaryConditionJson;

/**
 * Elastic (Winkler foundation) support on a surface, plan 036 R1.5. Linear
 * springs per unit area along the facet normal and in its tangent plane.
 * Stiffnesses are a foundation modulus (force per area per displacement):
 * N/m^3 for m-N-s-Pa models, N/mm^3 for mm-N-s-MPa models. Both are
 * non-negative and at least one is positive. Structural steps only.
 */
export type ElasticSupportBoundaryConditionJson = {
  name: string;
  type: "elasticSupport";
  surfaceSet: string;
  normalStiffness: number;
  tangentialStiffness: number;
};

export type FixedBoundaryConditionJson = {
  name: string;
  type: "fixed";
  components: DisplacementComponent[];
} & (
  | {
      nodeSet: string;
      surfaceSet?: never;
    }
  | {
      surfaceSet: string;
      nodeSet?: never;
    }
);

export type PrescribedDisplacementBoundaryConditionJson = {
  name: string;
  type: "prescribedDisplacement";
  nodeSet: string;
  component: DisplacementComponent;
  value: number;
};

export type PrescribedTemperatureBoundaryConditionJson = {
  name: string;
  type: "prescribedTemperature";
  /** Temperature in degrees Celsius; steady conduction depends on differences. */
  value: number;
} & (
  | { nodeSet: string; surfaceSet?: never }
  | { surfaceSet: string; nodeSet?: never }
);

/**
 * Heat exchange with a fluid, q = h (T∞ − T) into the body. The film
 * coefficient is in W/(m²·K) for m-N-s-Pa or W/(mm²·K) for mm-N-s-MPa.
 * Thermal steps only.
 */
export type ConvectionBoundaryConditionJson = {
  name: string;
  type: "convection";
  surfaceSet: string;
  coefficient: number;
  /** Fluid temperature in degrees Celsius. */
  ambientTemperature: number;
};

export type DisplacementComponent = "x" | "y" | "z";

export type LoadJson =
  | NodalForceLoadJson
  | SurfaceForceLoadJson
  | PressureLoadJson
  | BodyGravityLoadJson
  | SurfaceTractionLoadJson
  | BodyForceDensityLoadJson
  | RemoteForceLoadJson
  | BearingLoadJson
  | EquivalentBoltPreloadLoadJson
  | TemperatureLoadJson
  | SurfaceHeatFluxLoadJson
  | VolumetricHeatGenerationLoadJson;

export type NodalForceLoadJson = {
  name: string;
  type: "nodalForce";
  nodeSet: string;
  vector: [number, number, number];
};

export type SurfaceForceLoadJson = {
  name: string;
  type: "surfaceForce";
  surfaceSet: string;
  totalForce: [number, number, number];
};

export type PressureLoadJson = {
  name: string;
  type: "pressure";
  surfaceSet: string;
  /** Pressure in Pa (m-N-s-Pa) or MPa (mm-N-s-MPa). */
  pressure: number;
  /**
   * Optional load direction. Must be a nonzero vector when present; the solver
   * normalizes it, so any nonzero magnitude is accepted. Omitted means true
   * pressure: a positive value pushes into the material against the local
   * outward normal, following the curvature of quadratic facets.
   */
  direction?: [number, number, number];
};

export type BodyGravityLoadJson = {
  name: string;
  type: "bodyGravity";
  /** Acceleration in m/s^2 (m-N-s-Pa) or mm/s^2 (mm-N-s-MPa). */
  acceleration: [number, number, number];
};

/** Uniform force per unit area in the model's solver unit system (Pa or MPa). */
export type SurfaceTractionLoadJson = {
  name: string;
  type: "surfaceTraction";
  surfaceSet: string;
  traction: [number, number, number];
};

/**
 * Uniform force per unit volume over an explicit element set, in the model's
 * solver unit system: N/m^3 for m-N-s-Pa, N/mm^3 for mm-N-s-MPa.
 */
export type BodyForceDensityLoadJson = {
  name: string;
  type: "bodyForceDensity";
  elementSet: string;
  forceDensity: [number, number, number];
};

/** Distributed equivalent wrench; this is not a rigid MPC coupling. */
export type RemoteForceLoadJson = {
  name: string;
  type: "remoteForce";
  surfaceSet: string;
  totalForce: [number, number, number];
  remotePoint: [number, number, number];
};

/**
 * A pin pressing on one side of a round hole, or a hub on a round pin: a
 * pressure p₀ cos θ on the loaded half of one cylinder, with `totalForce` as
 * its resultant. The force must point across the axis of the cylinder. The
 * pressure only pushes, so a negative multiple of this load means nothing. The
 * harmonic solver refuses it, because its loads swing; nothing checks the load
 * factors given to the nonlinear solver or used to combine results.
 */
export type BearingLoadJson = {
  name: string;
  type: "bearingLoad";
  surfaceSet: string;
  totalForce: [number, number, number];
};

/** Static bonded-linear preload approximation without contact or fastener stiffness. */
export type EquivalentBoltPreloadLoadJson = {
  name: string;
  type: "equivalentBoltPreload";
  surfaceSetA: string;
  surfaceSetB: string;
  axis: [number, number, number];
  preloadForce: number;
};

/**
 * Thermal strain α (T − T_ref) of the whole model. The temperature is uniform,
 * or given at every node, for example by a steady thermal solve on the same mesh.
 */
export type TemperatureLoadJson = {
  name: string;
  type: "temperature";
  /** Degrees Celsius. */
  temperature: number | number[];
  /** Temperature at which the model is free of thermal strain, in degrees Celsius. */
  referenceTemperature: number;
};

/** Positive heat flux enters the body; units follow coordinateSystem solver length. */
export type SurfaceHeatFluxLoadJson = {
  name: string;
  type: "surfaceHeatFlux";
  surfaceSet: string;
  flux: number;
};

/** Uniform volumetric heat generation; units are W/m^3 or W/mm^3. */
export type VolumetricHeatGenerationLoadJson = {
  name: string;
  type: "volumetricHeatGeneration";
  elementSet: string;
  generation: number;
};

export type StepJson = StaticLinearStepJson | DynamicLinearStepJson | ModalStepJson | SteadyStateThermalStepJson;

export type StaticLinearStepJson = {
  name: string;
  type: "staticLinear";
  boundaryConditions: string[];
  loads: string[];
};

export type DynamicLoadProfileJson = "step" | "ramp" | "quasi_static" | "half_sine" | "sinusoidal";

export type DynamicLinearStepJson = {
  name: string;
  type: "dynamicLinear";
  boundaryConditions: string[];
  loads: string[];
  startTime: number;
  endTime: number;
  timeStep: number;
  outputInterval: number;
  loadProfile: DynamicLoadProfileJson;
  dampingRatio?: number;
  rayleighAlpha?: number;
  rayleighBeta?: number;
};

export type DynamicStepJson = DynamicLinearStepJson;

export type ModalStepJson = {
  name: string;
  type: "modal";
  boundaryConditions: string[];
  modeCount: number;
};

export type SteadyStateThermalStepJson = {
  name: string;
  type: "steadyStateThermal";
  boundaryConditions: string[];
  loads: string[];
};

export type ResultSampleLocation = "node" | "element" | "integration_point";

export type ResultFieldJson = {
  name: string;
  values: number[] | Float64Array;
  samples: number[];
  frameIndex: number;
  timeSeconds: number;
  meshRef: string;
  coordinateSpace: string;
  surfaceMeshRef?: string;
  sampleLocation: ResultSampleLocation;
};

export type SolverSurfaceMeshJson = {
  surfaceNodes: number[];
  surfaceTriangles: number[];
  coordinateSpace: string;
  meshRef: string;
};

export type ValidationIssue = {
  code: string;
  message: string;
  path: string;
};

export type ValidationReport = {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
};

export type NormalizedOpenFEAModel = {
  schema: typeof OPENFEA_MODEL_SCHEMA;
  schemaVersion: typeof OPENFEA_MODEL_SCHEMA_VERSION;
  nodes: {
    coordinates: Float64Array;
  };
  materials: IsotropicLinearElasticMaterialJson[];
  elementBlocks: NormalizedElementBlock[];
  nodeSets: NormalizedNodeSet[];
  elementSets: NormalizedElementSet[];
  surfaceFacets: NormalizedSurfaceFacet[];
  surfaceSets: NormalizedSurfaceSet[];
  boundaryConditions: BoundaryConditionJson[];
  loads: LoadJson[];
  steps: StepJson[];
  coordinateSystem: CoordinateSystemJson;
  meshProvenance?: MeshProvenanceJson;
  meshConnections: MeshConnectionJson[];
  counts: {
    nodes: number;
    elements: number;
    materials: number;
    nodeSets: number;
    elementSets: number;
    surfaceFacets: number;
    surfaceSets: number;
    loads: number;
    boundaryConditions: number;
    steps: number;
  };
};

export type NormalizedElementBlock = {
  name: string;
  type: ElementType;
  material: string;
  materialIndex: number;
  connectivity: Uint32Array;
};

export type NormalizedTet4ElementBlock = NormalizedElementBlock & {
  type: "Tet4";
};

export type NormalizedNodeSet = {
  name: string;
  nodes: Uint32Array;
};

export type NormalizedElementSet = {
  name: string;
  elements: Uint32Array;
};

export type NormalizedSurfaceFacet = Omit<SurfaceFacetJson, "nodes"> & {
  nodes: Uint32Array;
};

export type NormalizedSurfaceSet = {
  name: string;
  facets: Uint32Array;
};

export type ModelNormalizationResult =
  | {
      ok: true;
      report: ValidationReport;
      model: NormalizedOpenFEAModel;
    }
  | {
      ok: false;
      report: ValidationReport;
      model?: undefined;
    };
