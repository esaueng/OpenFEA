export {
  CoreCloudMeshingError,
  parseCoreVolumeMeshJson,
  parseGmshMeshToCoreVolumeMesh,
  parseMshText,
  type GmshMesh,
  type ParseOptions
} from "./gmshMeshParser";
export {
  BRACKET_DEFAULT_MESH_SIZE_MM,
  BRACKET_MESH_SIZE_SCALE,
  bracketGeoScript,
  bracketGeometrySourceMetadata,
  bracketSolidVolumeMm3,
  type BracketGeometryDescriptor
} from "./bracketGeo";
export { enclosedVolume, matchStepBodies, type StepBodyBounds, type StepBodyShape } from "./stepBodyMatching";
export { coreMeshModelFromVolumeMesh, UNASSIGNED_MATERIAL_NAME } from "./coreModelFromMesh";
export {
  attributeFacetsToStepFaces,
  buildStepAttributionTessellation,
  type AttributeFacetsOptions,
  type BuildStepAttributionOptions,
  type FacetAttributionReport,
  type StepAttributionTessellation,
  type StepTessellatedMeshInput,
  type SurfaceSetAttribution
} from "./facetFaceAttribution";
export {
  DEFAULT_CLOUD_ELEMENT_ORDER,
  elevateVolumeMeshArtifactToTet10,
  requestedElementOrder
} from "./elevateArtifact";
export {
  enforceWasmMeshQualityGate,
  isMeshQualityErrorLike,
  MESH_QUALITY_REJECT_MIN_SICN,
  MESH_QUALITY_WARN_MIN_SICN,
  MeshQualityError,
  type MeshQualityGateResult
} from "./meshQualityGate";
export {
  estimateMeshSize,
  LOCAL_MESH_SIZE_GROWTH_RATE,
  localSizeDistanceSampling,
  localSizeThresholdDistance,
  localSizingPreflight,
  matchLocalSizeSurfaces,
  MAX_LOCAL_MESH_SIZE_RULES,
  millimetresToModelLength,
  type LocalSizeEstimateFace,
  type LocalSizeSurfaceDescriptor,
  type LocalSizeSurfaceMatch,
  type LocalSizeTarget,
  type LocalSizeUnmatched,
  type LocalSizingPreflight,
  type LocalSizingReport,
  type MeshSizeEstimate,
  type MeshSizeEstimateInput
} from "./localSizing";
export {
  CURVATURE_MIN_SIZE_RATIO,
  curvatureRadius,
  measurePart,
  meshNodeBudget,
  meshSizingForPart,
  type CurvedFace,
  type MeshSizePreset,
  type MeshSizing,
  type PartMeasure
} from "./meshSizing";
export {
  configureGmshWasmModuleOptions,
  diagnoseStepMeshFailure,
  generateBoxWithBoreStep,
  inspectStepGeometry,
  inspectStepGeometryWithPreview,
  loadGmshWasm,
  meshGeoScriptToMshV2,
  meshStepToMshV2,
  repairStepGeometry,
  stepMeshFailureAfterRepairAttempt,
  stepSurfacePreviewFromGmsh,
  type GeoMeshResult,
  type GmshApi,
  type MeshAttemptContext,
  type MeshPhase,
  type MeshPhaseEvent,
  type MeshTimings,
  type MeshWasmOptions,
  type StepMeshResult,
  type StepMeshWasmOptions,
  type StepMultiBodyFusionReport,
  type MeshBudgetCoarsening,
  type StepBodyIdentity
} from "./wasmMesher";
export {
  acceptedStepRepair,
  assertBoundedStepInput,
  STEP_GEOMETRY_REPAIR_LOST_VOLUME_ERROR_NAME,
  StepGeometryError,
  stepGeometryInspection,
  stepGeometryNoRepairedVolumeError,
  type StepGeometryFindings,
  type StepGeometryInspection,
  type StepGeometryInspectionWithPreview,
  type StepGeometryRepairReport,
  type StepGeometryRepairResult,
  type StepRepairMeasures,
  type StepSurfacePreview,
  type StepSurfacePreviewMesh
} from "./stepGeometry";
export type {
  CloudVolumeElement,
  CoreVolumeMeshArtifact,
  SourceSelectionMetadata
} from "./types";
