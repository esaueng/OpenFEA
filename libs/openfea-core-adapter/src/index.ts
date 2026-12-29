// Solving is a separate entry point, "@openfea/core-adapter/solve": the page
// only needs to describe a study, and the solvers belong to the workers.
export {
  autoSolverBackend,
  DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS,
  COMPLEX_CORE_MESH_REQUIRED_REASON,
  explicitSolverBackend,
  normalizeSolverBackend,
  OPENFEA_CORE_MESH_REQUIRED_REASON,
  resolveSolverBackend,
  STANDARD_GRAVITY,
  type CoreSolveCapabilities,
  type NormalizedBrowserSolverBackend,
  type OpenFeaCoreEligibility,
  type OpenFeaCoreSolveOutcome,
  type ResolvedSolverBackend
} from "./backend";
export { displayComponentToSolverFrame, displayDirectionToSolverFrame, displayModelUsesUprightSolverFrame, displayPointToSolverFrame, type DisplayFrameTransform } from "./frames";
export { UnmappedFaceError, type SelectionMappingDiagnostic, type SelectionMappingMode } from "./faceMapping";
export { pressureActionForLoad, type PressureAction, type PressureFacet } from "./pressureAction";
export { forceDensityNewtonsPerCubicMeter, LOAD_DIAGNOSTIC_IDS, mapStudySelections, payloadContactKey, thermalSourceOf, type PayloadContact } from "./studyConditions";
export {
  bracketMeshSizeMmForPreset,
  buildOpenFeaCoreModelForStudy,
  coreMeshStatisticsForStudy,
  geometrySourceForStudy,
  hasActualCoreVolumeMesh,
  hasMeshableGeometrySource,
  isComplexGeometry,
  isSimpleBlockLikeDisplayModel,
  openFeaCoreEligibility,
  structuredBlockGrid,
  type CoreCloudGeometrySource,
  type CoreMeshStatistics,
  type StructuredBlockGrid
} from "./studyModel";
export { TOPOLOGY_MAPPING_POLICY, topologySpanIsUsable, topologySpanTolerance } from "./topology-policy";
export { studyOfUnitLoads, unitLoadFactor, unitLoadsFor, type UnitLoad } from "./unitLoads";
export { WEBGPU_DEVICE_LOST_CODE, WEBGPU_OUT_OF_MEMORY_CODE } from "@openfea/solver-webgpu/failure-codes";
