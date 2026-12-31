export const OPENFEA_CORE_VERSION = "0.1.5";
export type {
  BoundaryConditionJson,
  BodyForceDensityLoadJson,
  BodyGravityLoadJson,
  CoordinateSystemJson,
  DisplacementComponent,
  ConvectionBoundaryConditionJson,
  ElasticSupportBoundaryConditionJson,
  DynamicLinearStepJson,
  DynamicLoadProfileJson,
  DynamicStepJson,
  ElementSetJson,
  ElementBlockJson,
  ElementType,
  FixedBoundaryConditionJson,
  EquivalentBoltPreloadLoadJson,
  TemperatureLoadJson,
  IsotropicLinearElasticMaterialJson,
  LoadJson,
  MeshConnectionJson,
  MeshProvenanceJson,
  ModalStepJson,
  ModelNormalizationResult,
  NodalForceLoadJson,
  NodeSetJson,
  NormalizedElementBlock,
  NormalizedElementSet,
  NormalizedNodeSet,
  NormalizedOpenFEAModel,
  NormalizedSurfaceFacet,
  NormalizedSurfaceSet,
  NormalizedTet4ElementBlock,
  OpenFEAModelJson,
  PhysicalGroupJson,
  PressureLoadJson,
  PrescribedDisplacementBoundaryConditionJson,
  PrescribedTemperatureBoundaryConditionJson,
  ResultFieldJson,
  ResultSampleLocation,
  SolverSurfaceMeshJson,
  StaticLinearStepJson,
  SteadyStateThermalStepJson,
  StepJson,
  SurfaceFacetJson,
  SurfaceForceLoadJson,
  SurfaceTractionLoadJson,
  SurfaceHeatFluxLoadJson,
  SurfaceSetJson,
  RemoteForceLoadJson,
  BearingLoadJson,
  Tet10ElementBlockJson,
  Tet4ElementBlockJson,
  VolumetricHeatGenerationLoadJson,
  ValidationIssue,
  ValidationReport
} from "./model-json";
export {
  MAX_MODE_COUNT,
  OPENFEA_LEGACY_MODEL_SCHEMA_VERSION,
  OPENFEA_MODEL_SCHEMA,
  OPENFEA_MODEL_SCHEMA_VERSION,
  OPENFEA_OLDEST_MODEL_SCHEMA_VERSION,
  OPENFEA_PREVIOUS_MODEL_SCHEMA_VERSION
} from "./model-json";
export type {
  BuildSurfaceFacetsInput,
  ConnectedComponentsResult,
  MeshLike,
  SelectionMappingOptions,
  SolverSurfaceMeshInput
} from "./topology";
export {
  buildSurfaceFacets,
  COMPLEX_GEOMETRY_REQUIRES_VOLUME_MESH,
  computeTet4SignedVolume,
  connectedComponents,
  createSolverSurfaceMesh,
  deriveNodeSetFromSurfaceSet,
  mapSelectionToSurfaceSet,
  nodesPerElement
} from "./topology";
export type { ElevateTet4MeshInput, ElevateTet4MeshResult } from "./mesh-elevate";
export { elevateTet4MeshToTet10, TET10_EDGE_VERTEX_PAIRS } from "./mesh-elevate";
export type { DisplayModelLike, VolumeMeshSurfaceSetInput, VolumeMeshToModelInput } from "./mesh-adapter";
export {
  assertCoreCanUseDisplayModel,
  deriveFixedSupportNodeSetFromSurface,
  isSimpleBlockLikeDisplayModel,
  volumeMeshToModelJson
} from "./mesh-adapter";
export type { ElementFace, MeshConnectedComponents, MeshQualitySummary, MeshUtilityModel } from "./mesh";
export type {
  MeshQualityElementType,
  MeshQualityMetricKey,
  MeshQualityMetricStats,
  MeshQualityMetricsSummary,
  MeshQualityThresholds,
  Tet10JacobianQuality,
  TetShapeQuality
} from "./mesh-quality";
export {
  computeTetMeshQuality,
  MESH_QUALITY_POLICY,
  MESH_QUALITY_THRESHOLDS,
  meshQualityMetricLowerIsWorse,
  tet10JacobianQuality,
  tetShapeQuality
} from "./mesh-quality";
export * as mesh from "./mesh";
export {
  elementFaces,
  elementNodeCount,
  extractBoundarySurfaceFacets,
  meshQualitySummary,
  nodeSetFromSurfaceSet,
  orphanNodes,
  surfaceArea,
  surfaceNormalAverage,
  TET10_HRZ_EDGE_MASS_FRACTION,
  TET10_GAUSS_POINTS,
  TET10_HRZ_VERTEX_MASS_FRACTION,
  tet10JacobianDeterminant,
  tet4Volume,
  tet10ShapeVolumes,
  tet10Volume
} from "./mesh";
export type { FacetIntegration } from "./facet-integration";
export { facetQuadrature, integrateFacet } from "./facet-integration";
export type { BearingCylinder, BearingLoadProblem, BearingPressure, BearingWallPiece } from "./bearing-load";
export { BEARING_LOAD_POLICY, bearingAmplitude } from "./bearing-load";
export type {
  LoadAssemblyDiagnostics,
  LoadAssemblyError,
  LoadAssemblyModel,
  LoadAssemblyPerLoadDiagnostics,
  LoadAssemblyResult
} from "./loads";
export {
  LOAD_EQUILIBRIUM_POLICY,
  centroidSeparationTolerance,
  relativeBalanceError,
  remoteGramPivotTolerance
} from "./load-policy";
export type { GlobalAxisAlignment, SymmetryAxisFacet, SymmetryAxisResolution } from "./support-policy";
export type { RigidPart, RigidTerm } from "./rigid-motion";
export { RigidResistance } from "./rigid-motion";
export { nearestGlobalAxis, SUPPORT_GEOMETRY_POLICY, symmetrySupportAxisForFacets } from "./support-policy";
export type {
  CoreModelPreflightDiagnostics,
  CoreModelPreflightOptions,
  CoreModelPreflightReport
} from "./validation";
export {
  assembleNodalLoadVector,
  assembleNodalLoadVectorWithDiagnostics,
  bearingPressureOnModel,
  cylinderOnModel
} from "./loads";
export type {
  CoreBucklingModeSummary,
  CoreBucklingSolveResult,
  CoreBucklingSolveSummary,
  CoreContactPairSummary,
  CoreElementPeaks,
  CoreFrequencyResponse,
  CoreLoadStepSummary,
  CoreNonlinearSummary,
  CorePlasticitySummary,
  CoreResultField,
  CoreResultValidationIssue,
  CoreResultValidationReport,
  CoreModalMassParticipation,
  CoreModalMassParticipationMode,
  CoreModalModeSummary,
  CoreModalSolveResult,
  CoreModalSolveSummary,
  CoreSolveDiagnostics,
  CoreSolveResult,
  CoreSolveProvenance,
  CoreSolveSummary,
  CoreStructuralSolveResult,
  CoreStructuralSolveSummary,
  CoreThermalSolveProvenance,
  CoreThermalSolveResult,
  CoreThermalSolveSummary,
  CoreResultPeakLocation,
  CoreResultPeakLocations,
  CoreTransientSummary,
  CoreVolumeField,
  CoreVolumeMesh,
  CoreVolumeResult,
  CoreVolumeState,
  ProductionSurfaceFieldInvariantInput,
  ProductionSurfaceFieldInvariantOptions,
  SolverSurfaceMesh
} from "./results";
export {
  assertProductionSurfaceFieldInvariant,
  createCoreResultField,
  solverSurfaceMeshFromModel,
  solverSurfaceWithOwners,
  solverVolumeWithOwners,
  validateProductionSurfaceFieldInvariant,
  validateCoreResult
} from "./results";
export type { FiniteExtrema } from "./numeric";
export { finiteExtrema } from "./numeric";
export { normalizeModelJson } from "./normalize";
export { MAX_CORE_MODEL_ELEMENTS, preflightCoreModel, validateModelJson } from "./validation";
