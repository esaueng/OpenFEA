export { isBucklingResultSummary, isModalResultSummary, isModeShapeResultSummary, isStructuralResultSummary, isThermalResultSummary, studyTypeOfResult } from "./resultKinds";
import { z } from "zod";
export { ELASTIC_SUPPORT_STIFFNESS_UNITS, SUPPORT_COMPONENTS, elasticSupportStiffness, fixedSupportComponents } from "./supports";
export type { SupportComponent } from "./supports";
import { CONSTRAINT_TYPES, LOAD_TYPES, RESULT_FIELD_TYPES, STUDY_ANALYSIS_TYPES, UNSUPPORTED_TYPE, type ResultFieldType } from "./analysisTypes";
export { CONSTRAINT_TYPES, LOAD_TYPES, RESULT_FIELD_TYPES, STUDY_ANALYSIS_TYPES, UNSUPPORTED_TYPE, assertNever, isResultFieldType, isSupportedConstraintType, isSupportedLoadType, isSupportedStudyType } from "./analysisTypes";
export type { ResultFieldType, SupportedConstraintType, SupportedLoadType, SupportedStudyType } from "./analysisTypes";
import { carryUnsupportedEntry, keepingUnknownFields } from "./unsupportedEntries";
export { projectForStorage } from "./unsupportedEntries";
import { CONSTRAINT_PARAMETER_SCHEMAS } from "./boundaryParameters";
export { ABSOLUTE_ZERO_CELSIUS, CONSTRAINT_PARAMETER_SCHEMAS, LOAD_PARAMETER_SCHEMAS, constraintParameters, loadParameters } from "./boundaryParameters";
export type { ConstraintParameters, LoadParameters } from "./boundaryParameters";
import { boundedLocalInput, firstIssueOnly, safeParseLocalPayload } from "./localPayloadValidation";
export { safeParseLocalPayload } from "./localPayloadValidation";

import { MAX_LOAD_STEPS, MAX_MODE_COUNT, MAX_PROJECT_NAME_LENGTH, MAX_SWEEP_FREQUENCIES, MAX_LOAD_CASES, MAX_LOAD_COMBINATIONS, MAX_LOAD_COMBINATION_FACTORS, MAX_DISPLAY_MODEL_FACES, MAX_EMBEDDED_MODEL_BYTES, MAX_VISUAL_MESH_BYTES, MAX_RESULT_FIELD_VALUES, MAX_RESULT_FIELD_SAMPLES, MAX_RESULT_FIELDS, MAX_RESULT_UNIT_LENGTH } from "./limits";
export { MAX_LOAD_STEPS, MAX_MODE_COUNT, MAX_PROJECT_NAME_LENGTH, MAX_SWEEP_FREQUENCIES, MAX_LOAD_CASES, MAX_LOAD_COMBINATIONS, MAX_LOAD_COMBINATION_FACTORS, MAX_DISPLAY_MODEL_FACES, MAX_EMBEDDED_MODEL_BYTES, MAX_VISUAL_MESH_BYTES, MAX_RESULT_FIELD_VALUES, MAX_RESULT_FIELD_SAMPLES, MAX_RESULT_FIELDS, MAX_RESULT_VARIANTS, MAX_RESULT_UNIT_LENGTH } from "./limits";

const MAX_EMBEDDED_MODEL_BASE64_LENGTH = Math.ceil(MAX_EMBEDDED_MODEL_BYTES / 3) * 4;
const MAX_VISUAL_MESH_BASE64_LENGTH = Math.ceil(MAX_VISUAL_MESH_BYTES / 3) * 4;
const boundedId = z.string().min(1).max(256);
const boundedLabel = z.string().max(512);
const finiteNumber = z.number();

/**
 * The solver ran on a lower-order projection of the stored mesh (today only a
 * local modal Tet10 solve reduced to its corner-node Tet4 topology). DOF counts
 * are unitless.
 */
export const DiagnosticMeshProjectionSchema = z.object({
  sourceElementOrder: z.enum(["Tet4", "Tet10"]),
  solveElementOrder: z.enum(["Tet4", "Tet10"]),
  sourceDofs: z.number().int().nonnegative(),
  solveDofs: z.number().int().nonnegative(),
  reason: z.string().max(128)
});

export const DiagnosticSchema = z.object({
  id: z.string(),
  severity: z.enum(["info", "warning", "error"]),
  source: z.enum(["geometry", "mesh", "solver", "local_job", "validation", "ui"]),
  message: z.string(),
  relatedEntityRef: z.string().optional(),
  suggestedActions: z.array(z.string()).default([]),
  /**
   * Optional, additive (container stays version 2): diagnostics saved before
   * it was persisted omit it, and an unreadable payload is dropped rather than
   * rejecting the result bundle.
   */
  meshProjection: DiagnosticMeshProjectionSchema.optional().catch(undefined)
});

const MaterialPrintProfileSchema = z
  .object({
    process: z.enum(["FDM", "SLA", "SLS", "MJF", "Metal AM"]),
    defaultInfillDensity: z.number().min(1).max(100).optional(),
    defaultWallCount: z.number().min(1).max(12).optional(),
    defaultLayerOrientation: z.enum(["x", "y", "z"]).optional(),
    layerStrengthFactor: z.number().min(0.1).max(1).optional(),
    inPlaneModulusFactor: z.number().min(0.1).max(1).optional(),
    interlayerModulusFactor: z.number().min(0.1).max(1).optional(),
    inPlaneStrengthFactor: z.number().min(0.1).max(1).optional(),
    interlayerStrengthFactor: z.number().min(0.1).max(1).optional()
  })
  .superRefine((profile, context) => {
    if (profile.process !== "FDM") return;
    if (
      profile.inPlaneModulusFactor !== undefined &&
      profile.interlayerModulusFactor !== undefined &&
      profile.interlayerModulusFactor > profile.inPlaneModulusFactor
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["interlayerModulusFactor"],
        message: "Interlayer modulus cannot exceed in-plane modulus for an FDM profile."
      });
    }
    if (
      profile.inPlaneStrengthFactor !== undefined &&
      profile.interlayerStrengthFactor !== undefined &&
      profile.interlayerStrengthFactor > profile.inPlaneStrengthFactor
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["interlayerStrengthFactor"],
        message: "Interlayer strength cannot exceed in-plane strength for an FDM profile."
      });
    }
  });

/** Far above any solid, so only a unit mistake exceeds it. */
export const MAX_THERMAL_EXPANSION_PER_KELVIN = 1e-3;

export const MaterialSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.enum(["metal", "plastic", "composite", "resin"]).optional(),
  youngsModulus: z.number().positive(),
  poissonRatio: z.number().gt(-1).lt(0.5),
  density: z.number().positive(),
  yieldStrength: z.number().positive(),
  /**
   * Optional ultimate tensile strength in Pa (plan 036 R3.4). No starter catalog
   * entry carries one; a custom material may. The "ultimate" safety-factor basis
   * is offered only when the assigned material has it.
   */
  ultimateStrength: z.number().positive().optional(),
  /** Catalog value in W/(m*K); converted explicitly when building mm-based Core models. */
  thermalConductivity: z.number().positive().optional(),
  /**
   * Optional secant coefficient of linear thermal expansion in 1/K, near room
   * temperature. Zero and negative values are real for a few alloys and
   * ceramics, so only the magnitude is bounded.
   */
  thermalExpansionCoefficient: z.number().min(-MAX_THERMAL_EXPANSION_PER_KELVIN).max(MAX_THERMAL_EXPANSION_PER_KELVIN).optional(),
  printProfile: MaterialPrintProfileSchema.optional()
});

export const CustomMaterialSchema = MaterialSchema.extend({
  id: z.string().uuid(),
  category: z.enum(["metal", "plastic", "composite", "resin"]),
  verification: z.literal("user_supplied_unverified")
});

export const GeometryReferenceSchema = z.object({
  bodyId: z.string(),
  entityType: z.enum(["body", "face", "edge", "vertex"]),
  entityId: z.string(),
  label: z.string()
});

export const NamedSelectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  entityType: z.enum(["body", "face", "edge", "vertex"]),
  geometryRefs: z.array(GeometryReferenceSchema),
  fingerprint: z.string()
});

/**
 * Fields only an entry of an unknown type carries: the type string the newer
 * version wrote, and every field the base shape has no place for.
 */
const unsupportedEntryShape = {
  unsupportedType: z.string().optional(),
  unsupportedFields: z.record(z.string(), z.unknown()).optional()
};

const boundaryEntryShape = {
  id: z.string(),
  /** One or more face selection ids the entry applies to (multi-face BCs, Decision 2). */
  selectionRef: z.string(),
  selectionRefs: z.array(z.string()).optional(),
  /**
   * Stored loosely so old projects keep opening. `CONSTRAINT_PARAMETER_SCHEMAS`
   * and `LOAD_PARAMETER_SCHEMAS` give the typed shape per type.
   */
  parameters: z.record(z.string(), z.unknown()),
  status: z.enum(["not_started", "ready", "warning", "complete"])
};

const unsupportedBoundaryEntryFallbacks = () => ({ selectionRef: "", parameters: {}, status: "warning" });

export const ConstraintSchema = z.preprocess(carryUnsupportedEntry(CONSTRAINT_TYPES, boundaryEntryShape, unsupportedBoundaryEntryFallbacks), z.object({
  ...boundaryEntryShape,
  ...unsupportedEntryShape,
  /**
   * `symmetry` (plan 036 R1.4) is a symmetry/roller support: it constrains the
   * displacement component normal to an axis-aligned face. `elastic_support`
   * (plan 036 R1.5) is a Winkler foundation with `normalStiffness` and
   * `tangentialStiffness` in N/m^3. Every older type parses unchanged.
   */
  type: z.enum([...CONSTRAINT_TYPES, UNSUPPORTED_TYPE])
}).superRefine((constraint, context) => {
  // Only the shapes that shipped with a storage rule are refused here. Every
  // other type was once saved unchecked, so an incomplete entry still opens
  // and `validateStudy` reports it. So does a stiffness not typed yet.
  if (constraint.type !== "fixed" && constraint.type !== "elastic_support") return;
  const parameters = CONSTRAINT_PARAMETER_SCHEMAS[constraint.type].safeParse(constraint.parameters);
  for (const issue of parameters.error?.issues ?? []) {
    if (constraint.parameters[String(issue.path[0])] === undefined) continue;
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["parameters", ...issue.path], message: issue.message });
  }
}));

export const LoadSchema = z.preprocess(carryUnsupportedEntry(LOAD_TYPES, boundaryEntryShape, unsupportedBoundaryEntryFallbacks), z.object({
  ...boundaryEntryShape,
  ...unsupportedEntryShape,
  type: z.enum([...LOAD_TYPES, UNSUPPORTED_TYPE])
}));

export const LoadCaseSchema = z.object({
  id: boundedId,
  name: z.string().trim().min(1).max(128),
  enabled: z.boolean().default(true),
  loadIds: z.array(boundedId).max(256)
});

export const LoadCombinationFactorSchema = z.object({
  caseId: z.string().min(1),
  factor: z.number()
});

export const LoadCombinationSchema = z.object({
  id: boundedId,
  name: z.string().trim().min(1).max(128),
  enabled: z.boolean().default(true),
  factors: z.array(LoadCombinationFactorSchema).min(1).max(MAX_LOAD_COMBINATION_FACTORS)
});

const Vec3Schema = z.tuple([finiteNumber, finiteNumber, finiteNumber]);
export const StudyAnalysisTypeSchema = z.enum(STUDY_ANALYSIS_TYPES);
export const MeshQualitySchema = z.enum(["coarse", "medium", "fine", "ultra"]);
// "auto" means the user never made an explicit backend choice; the run router
// resolves it (local — the client cloud solve path was retired in B4a). An
// explicit "opencae_core_local" choice from saved projects parses untouched.
// "opencae_core_cloud" REMAINS parseable as an alias for "auto" so projects
// saved before the cloud retirement still load; legacy and unknown backend
// tokens likewise normalize to "auto".
export const SolverBackendSchema = z.preprocess(
  (value) => {
    if (value === "opencae_core_local") return value;
    return "auto";
  },
  z.enum(["auto", "opencae_core_local"])
);
export const SimulationFidelitySchema = z.enum(["standard", "detailed", "ultra"]);

/** The user's word that the damping was measured on this part. The solver does not read it; absent, the damping is an assumption. */
const DampingMeasuredSchema = z.boolean().optional().catch(undefined);

export const DynamicSolverSettingsSchema = z.object({
  backend: SolverBackendSchema.optional(),
  fidelity: SimulationFidelitySchema.optional(),
  startTime: z.number().default(0),
  endTime: z.number().default(0.1),
  timeStep: z.number().default(0.005),
  outputInterval: z.number().default(0.005),
  dampingRatio: z.number().default(0.02),
  integrationMethod: z.literal("newmark_average_acceleration").default("newmark_average_acceleration"),
  loadProfile: z.enum(["ramp", "step", "sinusoidal", "quasi_static"]).default("ramp"),
  rayleighAlpha: z.number().nonnegative().optional(),
  rayleighBeta: z.number().nonnegative().optional(),
  allowFreeMotion: z.boolean().optional(),
  dampingMeasured: DampingMeasuredSchema
});

export const ModalSolverSettingsSchema = z.object({
  backend: SolverBackendSchema.optional(),
  fidelity: SimulationFidelitySchema.optional(),
  modeCount: z.number().int().min(1).max(MAX_MODE_COUNT).default(6)
});

export const BucklingSolverSettingsSchema = z.object({
  backend: SolverBackendSchema.optional(),
  fidelity: SimulationFidelitySchema.optional(),
  modeCount: z.number().int().min(1).max(MAX_MODE_COUNT).default(3)
});

/** Loosely bounded, like the dynamic settings: `validateStudy` reports what is unusable. */
export const HarmonicSolverSettingsSchema = z.object({
  backend: SolverBackendSchema.optional(),
  fidelity: SimulationFidelitySchema.optional(),
  minimumFrequency: z.number().default(0),
  maximumFrequency: z.number().default(2_000),
  /** Share of critical damping, the same in every mode. */
  dampingRatio: z.number().default(0.02),
  dampingMeasured: DampingMeasuredSchema,
  /** Evenly spaced frequencies; the solver adds the resonances between them. */
  frequencyCount: z.number().int().min(2).max(MAX_SWEEP_FREQUENCIES).default(120)
});

export const StaticSolverSettingsSchema = z.object({
  backend: SolverBackendSchema.optional(),
  fidelity: SimulationFidelitySchema.optional(),
  /**
   * Materials flow at their yield strength and carry no more stress (elastic,
   * perfectly plastic). Without it stress keeps rising past yield.
   */
  yielding: z.boolean().optional(),
  /** Steps a nonlinear solve applies the load in; absent, the solver decides. */
  loadSteps: z.number().int().min(1).max(MAX_LOAD_STEPS).optional()
}).passthrough();

export const AnalysisSampleSchema = z.object({
  point: Vec3Schema,
  normal: Vec3Schema,
  weight: z.number().optional(),
  sourceId: z.string().optional()
});

export const AnalysisMeshSchema = z.object({
  quality: MeshQualitySchema,
  bounds: z.object({
    min: Vec3Schema,
    max: Vec3Schema
  }),
  samples: z.array(AnalysisSampleSchema)
});

export const ResultSampleSchema = z.object({
  point: Vec3Schema,
  normal: Vec3Schema,
  value: finiteNumber,
  vector: Vec3Schema.optional(),
  nodeId: boundedId.optional(),
  elementId: boundedId.optional(),
  source: boundedLabel.optional(),
  vonMisesStressPa: finiteNumber.optional()
});

export const ResultProvenanceSchema = z.object({
  kind: z.enum(["opencae_core_fea", "local_estimate", "analytical_benchmark"]),
  solver: z.string(),
  // Core results report coreVersion/solverCpuVersion/runnerVersion instead of
  // solverVersion. Keep every version field optional for historical restores.
  solverVersion: z.string().optional(),
  coreVersion: z.string().optional(),
  solverCpuVersion: z.string().optional(),
  runnerVersion: z.string().optional(),
  meshSource: z.enum(["opencae_core_tet4", "actual_volume_mesh", "structured_block_core", "structured_block", "structured_block_proxy", "display_bounds_proxy", "mock", "unknown"]),
  resultSource: z.enum(["computed", "computed_preview", "generated"]),
  units: z.string(),
  renderCoordinateSpace: z.string().optional(),
  integrationMethod: z.string().optional(),
  loadProfile: z.string().optional(),
  dynamicProfile: z.string().optional(),
  accelerationSource: z.string().optional(),
  coreSolver: z.string().optional(),
  /** Set when a project file is opened, whatever the file says: the rest of this record is then the file's own claim. */
  importedFromFile: z.boolean().optional()
});

/** The solver of a result from a project file that does not say what computed it. Earlier versions wrote it for every such result. */
export const IMPORTED_PROJECT_SOLVER = "imported-project";

/** Historical validator retained only for restoring results from the retired runner. */
export const CoreCloudResultProvenanceSchema = ResultProvenanceSchema.superRefine((provenance, context) => {
  if (new RegExp(["calcu", "lix"].join(""), "i").test(provenance.solver)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "OpenCAE Core Cloud results must use opencae-core-cloud solver provenance." });
  }
  if (provenance.kind !== "opencae_core_fea") {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "OpenCAE Core Cloud results must use opencae_core_fea provenance." });
  }
  if (provenance.solver !== "opencae-core-cloud") {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "OpenCAE Core Cloud results must use the opencae-core-cloud solver." });
  }
  if (provenance.resultSource !== "computed") {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "OpenCAE Core Cloud results must use computed result provenance." });
  }
  if (provenance.meshSource !== "actual_volume_mesh" && provenance.meshSource !== "structured_block_core") {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "OpenCAE Core Cloud results must use actual_volume_mesh or structured_block_core mesh provenance." });
  }
});

export const ResultProvenanceTierSchema = z.enum(["production_fea", "core_preview", "local_estimate", "analytical_benchmark", "imported_file", "imported_legacy", "unknown"]);
export const StudyRunStatusSchema = z.enum(["queued", "running", "complete", "complete_preview", "complete_estimate", "complete_benchmark", "complete_legacy", "failed", "cancelled"]);
const terminalRunResultStatuses = new Set(["complete", "complete_preview", "complete_estimate", "complete_benchmark", "complete_legacy"]);

export const StressComponentSchema = z.enum(["von_mises", "principal_max", "principal_min", "max_shear"]);

export const ResultFieldSchema = z.object({
  id: boundedId,
  runId: boundedId,
  variantId: boundedId.optional(),
  type: z.enum(RESULT_FIELD_TYPES),
  component: StressComponentSchema.optional(),
  location: z.enum(["node", "element", "face"]),
  values: z.array(finiteNumber).max(MAX_RESULT_FIELD_VALUES),
  /** Flat symmetric tensors in [xx, yy, zz, xy, yz, xz] order, one per value. */
  tensorValues: z.array(finiteNumber).max(MAX_RESULT_FIELD_VALUES * 6).optional(),
  min: finiteNumber,
  max: finiteNumber,
  units: z.string().max(MAX_RESULT_UNIT_LENGTH),
  samples: z.array(ResultSampleSchema).max(MAX_RESULT_FIELD_SAMPLES).optional(),
  vectors: z.array(Vec3Schema).max(MAX_RESULT_FIELD_VALUES).optional(),
  surfaceMeshRef: boundedId.optional(),
  visualizationSource: boundedLabel.optional(),
  engineeringSource: boundedLabel.optional(),
  frameIndex: z.number().int().min(0).optional(),
  timeSeconds: z.number().min(0).optional(),
  modeIndex: z.number().int().min(1).optional(),
  frequencyHz: finiteNumber.positive().optional(),
  eigenvalue: finiteNumber.positive().optional(),
  /** Multiplier on the applied loads at which this buckling mode appears. */
  loadFactor: finiteNumber.positive().optional(),
  scaledResidual: finiteNumber.nonnegative().optional(),
  provenance: ResultProvenanceSchema.optional()
}).superRefine((field, context) => {
  if (field.tensorValues !== undefined && (field.type !== "stress" || field.tensorValues.length !== field.values.length * 6)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["tensorValues"], message: "Stress tensors must contain six components per scalar value." });
  }
  if (field.vectors !== undefined && field.vectors.length !== field.values.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["vectors"], message: "Result vectors must align with scalar values." });
  }
});

export const GeometryFileSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  filename: z.string(),
  localPath: z.string(),
  artifactKey: z.string(),
  status: z.enum(["pending", "ready", "error"]),
  metadata: z.record(z.string(), z.unknown())
});

const MeshQualityMetricStatsSchema = z.object({
  worst: finiteNumber,
  p5: finiteNumber,
  median: finiteNumber,
  histogram: z.object({
    min: finiteNumber,
    max: finiteNumber,
    // Fixed-size bins (MESH_QUALITY_POLICY.histogramBinCount); the cap only rejects corrupt files.
    counts: z.array(z.number().int().min(0)).max(256)
  })
});

/**
 * Display-only element-quality summary of the solved volume mesh (plan 036
 * R2.1); mirrors MeshQualityMetricsSummary in @openfea/core. Per-element
 * arrays are never persisted, only bounded statistics and the worst few
 * element indices.
 */
export const MeshQualityMetricsSchema = z.object({
  version: z.literal(1),
  elementType: z.enum(["Tet4", "Tet10"]),
  elementCount: z.number().int().min(0),
  degenerateCount: z.number().int().min(0),
  metrics: z.object({
    scaledJacobian: MeshQualityMetricStatsSchema,
    aspectRatio: MeshQualityMetricStatsSchema.optional(),
    minDihedralDeg: MeshQualityMetricStatsSchema,
    maxDihedralDeg: MeshQualityMetricStatsSchema,
    tet10DetJRatio: MeshQualityMetricStatsSchema.optional()
  }),
  flagged: z.object({
    scaledJacobian: z.number().int().min(0),
    aspectRatio: z.number().int().min(0),
    minDihedral: z.number().int().min(0),
    maxDihedral: z.number().int().min(0),
    tet10NonPositiveDetJ: z.number().int().min(0).optional(),
    tet10DetJRatio: z.number().int().min(0).optional(),
    any: z.number().int().min(0)
  }),
  thresholds: z.object({
    scaledJacobianWarnBelow: finiteNumber,
    aspectRatioWarnAbove: finiteNumber,
    minDihedralWarnBelowDeg: finiteNumber,
    maxDihedralWarnAboveDeg: finiteNumber,
    tet10DetJRatioWarnBelow: finiteNumber
  }),
  worstElements: z.array(z.number().int().min(0)).max(256)
});

/** Upper bound on local size rules per study; mirrors MAX_LOCAL_MESH_SIZE_RULES in @openfea/mesh-intake. */
export const MAX_MESH_LOCAL_SIZES = 64;

/**
 * One local element size on a STEP B-rep face (plan 036 R2.2). `faceId` is
 * the registry id (`step-face-<k>`) and `fingerprint` its quantized
 * area/centroid/normal digest (`stepface:...`), so a re-numbered import can
 * be re-matched and a changed face is reported instead of silently refined.
 * An empty fingerprint means the registry was unavailable when the rule was
 * made; it then resolves by face id alone. `sizeMm` is in STEP model space,
 * which OpenCASCADE always imports in millimetres.
 */
export const MeshLocalSizeSchema = z.object({
  id: z.string().min(1).max(128),
  faceId: z.string().min(1).max(128),
  fingerprint: z.string().max(256),
  label: z.string().max(256).optional(),
  sizeMm: finiteNumber.positive()
});

/** What made a mesh, and why it was Gmsh and not our own mesher. Meshes made before there were two have none. */
export const MeshMakerSchema = z.object({
  name: z.enum(["openfea", "gmsh"]),
  reason: z.object({ code: z.string().max(64), message: z.string().max(2_000) }).optional()
});

export const MeshSettingsSchema = z.object({
  preset: MeshQualitySchema,
  status: z.enum(["not_started", "ready", "warning", "complete"]),
  meshRef: z.string().optional(),
  // Optional and additive: projects saved before local sizing have none. An
  // unreadable list is dropped rather than failing the whole project load.
  localSizing: z.array(MeshLocalSizeSchema).max(MAX_MESH_LOCAL_SIZES).optional().catch(undefined),
  // An element size that replaces the preset's, in model millimetres. An
  // unreadable one is dropped, which leaves the preset in charge.
  targetSizeMm: finiteNumber.positive().optional().catch(undefined),
  summary: z
    .object({
      nodes: z.number(),
      elements: z.number(),
      warnings: z.array(z.string()),
      analysisSampleCount: z.number().optional(),
      quality: MeshQualitySchema.optional(),
      source: z.string().optional(),
      mesher: MeshMakerSchema.optional().catch(undefined),
      units: z.string().optional(),
      density: z.record(z.string(), z.unknown()).optional(),
      solverCoordinateSpace: z.string().optional(),
      resultSampleCoordinateSpace: z.string().optional(),
      // Display only: an unreadable summary is dropped instead of failing the project load.
      qualityMetrics: boundedLocalInput(MeshQualityMetricsSchema).optional().catch(undefined),
      artifacts: z
        .object({
          meshConnectivity: z
            .object({
              connectedComponents: z.number().int().positive().optional(),
              // Bodies that were joined into one before the mesh, because they overlap. They are counted from zero.
              joinedBodies: z.array(z.array(z.number().int().nonnegative())).optional()
            })
            .optional(),
          actualCoreModel: z.unknown().optional(),
          coreModel: z.unknown().optional(),
          actualCoreVolumeMeshRef: z.string().optional(),
          volumeMesh: z.unknown().optional()
        })
        .passthrough()
        .optional()
    })
    .passthrough()
    .optional()
});

export const StudyRunSchema = z.object({
  id: z.string(),
  studyId: z.string(),
  status: StudyRunStatusSchema,
  jobId: z.string(),
  meshRef: z.string().optional(),
  resultRef: z.string().optional(),
  reportRef: z.string().optional(),
  solverBackend: z.string(),
  solverVersion: z.string(),
  resultTier: ResultProvenanceTierSchema.optional(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  diagnostics: z.array(DiagnosticSchema).default([])
});

const MaterialAssignmentSchema = z.object({
  id: z.string(),
  materialId: z.string(),
  selectionRef: z.string(),
  /**
   * Optional per-body scope (plan 036 R1.3): the viewer body id this material
   * applies to (STEP preview bodies are `step-object-<n>`). An assignment
   * without one covers every body that has no assignment of its own, which is
   * how every single-material project stored before per-body materials reads.
   */
  bodyId: z.string().min(1).optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  status: z.enum(["not_started", "ready", "warning", "complete"])
});

export const MeshConnectionSchema = z.object({
  id: z.string(),
  type: z.enum(["tie", "contact", "fuse"]),
  source: z.string(),
  target: z.string(),
  formulation: z.literal("frictionless").optional(),
  kinematics: z.literal("small_sliding").default("small_sliding"),
  /** Contact only, static studies only: the faces may come apart, close gaps and slide. Absent, they stay together. */
  separation: z.boolean().optional(),
  /** Coulomb friction of a contact that may separate; absent, it slides freely. */
  frictionCoefficient: z.number().nonnegative().optional(),
  searchTolerance: z.number().positive().optional(),
  penaltyScale: z.number().positive().optional(),
  status: z.enum(["not_started", "ready", "warning", "complete"]).default("ready")
});

const StudyBaseSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  geometryScope: z.array(GeometryReferenceSchema),
  materialAssignments: z.array(MaterialAssignmentSchema),
  namedSelections: z.array(NamedSelectionSchema),
  contacts: z.array(MeshConnectionSchema).default([]),
  constraints: z.array(ConstraintSchema),
  loads: z.array(LoadSchema),
  meshSettings: MeshSettingsSchema,
  validation: z.array(DiagnosticSchema).default([]),
  runs: z.array(StudyRunSchema).default([]),
  loadCases: z.array(LoadCaseSchema).max(MAX_LOAD_CASES).optional(),
  loadCombinations: z.array(LoadCombinationSchema).max(MAX_LOAD_COMBINATIONS).optional()
});

/**
 * What a structural study's safety factor divides by (plan 036 R3.4). The
 * solver always computes yield strength over element-peak von Mises; the web
 * app re-bases that stored field for display, report and export, so changing
 * the basis never re-solves. `allowableStress` is in Pa and is kept when the
 * basis moves away from "allowable", so switching back restores it.
 */
export const SafetyFactorStrengthSchema = z.enum(["yield", "ultimate", "allowable"]);
export const SafetyFactorBasisSchema = z.object({
  strength: SafetyFactorStrengthSchema,
  allowableStress: z.number().positive().optional()
}).refine((basis) => basis.strength !== "allowable" || basis.allowableStress !== undefined, {
  message: "An allowable-stress safety factor basis needs a positive allowableStress in Pa.",
  path: ["allowableStress"]
});

/**
 * Optional on every structural study. Absent (every project saved before
 * R3.4) reads as yield over von Mises; an unreadable value also reads as
 * absent instead of rejecting the project.
 */
const StructuralResultSettingsSchema = z.object({
  safetyFactorBasis: SafetyFactorBasisSchema.optional().catch(undefined)
});

const temperatureC = z.number().gt(-273.15);

/**
 * What a study asks of the part. A quantity that is absent is not asked for, so
 * an empty goal asks for nothing. The safety factor is on the study's
 * `safetyFactorBasis`. Which of them a study can be asked depends on its type.
 */
export const StudyGoalSchema = z.object({
  safetyFactor: z.number().positive().optional(),
  maxDisplacementMm: z.number().positive().optional(),
  /** As a ratio: 0.02 is 2%. */
  maxPlasticStrain: z.number().positive().optional(),
  minLoadFactor: z.number().positive().optional(),
  minFrequencyHz: z.number().positive().optional(),
  /** No natural frequency from the first to the second. */
  clearBandHz: z.tuple([z.number().nonnegative(), z.number()]).refine(([from, to]) => from < to).optional(),
  maxTemperatureC: temperatureC.optional(),
  minTemperatureC: temperatureC.optional()
});
/** An unreadable part costs only itself. With nothing left it reads as absent, not as a goal that asks for nothing. */
const StoredGoalSchema = z.record(z.string(), z.unknown()).transform((stored): z.infer<typeof StudyGoalSchema> | undefined => {
  const readable = Object.entries(StudyGoalSchema.shape).flatMap(([key, field]) => {
    const { data } = field.safeParse(stored[key]);
    return data === undefined ? [] : [[key, data]];
  });
  return readable.length || !Object.keys(stored).length ? Object.fromEntries(readable) : undefined;
}).optional().catch(undefined);

/**
 * How far from a sharp inside corner, and from the edge of a held face, the
 * stress starts to be held against the goal. Zero judges the place itself.
 * Absent, it starts where the solve says the rest of the part does.
 */
export const JudgedFromMmSchema = z.object({
  corner: z.number().nonnegative().optional(),
  held_edge: z.number().nonnegative().optional()
});

/**
 * The one open point the user accepts, and why. It holds for the setup with
 * this fingerprint: every input of a run but the mesh. It also holds for no
 * larger distance than it was accepted for.
 */
export const AcceptedPointSchema = z.object({
  point: z.enum(["corner", "held_edge"]),
  reason: z.string().trim().min(1).max(500),
  setupFingerprint: z.string().max(64),
  /** The distance from which the stress was judged then. Absent for the one of the solve. */
  judgedFromMm: z.number().nonnegative().optional()
});

const StructuralVariantSchema = z.object({
  loadCases: z.array(LoadCaseSchema).min(1).max(MAX_LOAD_CASES).optional(),
  loadCombinations: z.array(LoadCombinationSchema).max(MAX_LOAD_COMBINATIONS).optional()
});

const StaticStudyBaseSchema = StudyBaseSchema.merge(StructuralVariantSchema).merge(StructuralResultSettingsSchema).extend({
  type: z.literal("static_stress"),
  /** Absent in every project saved before it existed; the app then asks for its starting goal and says so. */
  goal: StoredGoalSchema,
  acceptedPoint: AcceptedPointSchema.optional().catch(undefined),
  judgedFromMm: JudgedFromMmSchema.optional().catch(undefined),
  solverSettings: StaticSolverSettingsSchema
});
export const StaticStudySchema = StaticStudyBaseSchema.superRefine((study, context) => validateStructuralVariants(study, context, true));

const DynamicStudyBaseSchema = StudyBaseSchema.merge(StructuralVariantSchema).merge(StructuralResultSettingsSchema).extend({
  type: z.literal("dynamic_structural"),
  goal: StoredGoalSchema,
  solverSettings: DynamicSolverSettingsSchema
});
export const DynamicStudySchema = DynamicStudyBaseSchema.superRefine((study, context) => validateStructuralVariants(study, context, false));

export const ModalStudySchema = StudyBaseSchema.extend({
  type: z.literal("modal_analysis"),
  goal: StoredGoalSchema,
  solverSettings: ModalSolverSettingsSchema
});

export const BucklingStudySchema = StudyBaseSchema.extend({
  type: z.literal("linear_buckling"),
  goal: StoredGoalSchema,
  solverSettings: BucklingSolverSettingsSchema
});

export const HarmonicStudySchema = StudyBaseSchema.merge(StructuralResultSettingsSchema).extend({
  type: z.literal("harmonic_response"),
  goal: StoredGoalSchema,
  solverSettings: HarmonicSolverSettingsSchema
});

export const ThermalStudySchema = StudyBaseSchema.extend({
  type: z.literal("steady_state_thermal"),
  goal: StoredGoalSchema,
  solverSettings: z.object({
    backend: SolverBackendSchema.optional(),
    fidelity: SimulationFidelitySchema.optional()
  }).passthrough()
});

const studyFields = StudyBaseSchema.shape;

/** A study type this version does not know. It is shown, saved and never solved. */
export const UnsupportedStudySchema = StudyBaseSchema.extend({
  ...unsupportedEntryShape,
  geometryScope: keepingUnknownFields(studyFields.geometryScope),
  materialAssignments: keepingUnknownFields(studyFields.materialAssignments),
  namedSelections: keepingUnknownFields(studyFields.namedSelections),
  contacts: keepingUnknownFields(studyFields.contacts),
  constraints: keepingUnknownFields(studyFields.constraints),
  loads: keepingUnknownFields(studyFields.loads),
  meshSettings: keepingUnknownFields(studyFields.meshSettings),
  validation: keepingUnknownFields(studyFields.validation),
  runs: keepingUnknownFields(studyFields.runs),
  loadCases: keepingUnknownFields(studyFields.loadCases.unwrap()).optional(),
  loadCombinations: keepingUnknownFields(studyFields.loadCombinations.unwrap()).optional(),
  type: z.literal(UNSUPPORTED_TYPE),
  solverSettings: z.object({
    backend: SolverBackendSchema.optional(),
    fidelity: SimulationFidelitySchema.optional()
  }).passthrough()
});

const carryUnsupportedStudy = carryUnsupportedEntry(STUDY_ANALYSIS_TYPES, UnsupportedStudySchema.shape, () => ({
  projectId: "",
  name: "Unsupported study",
  geometryScope: [],
  materialAssignments: [],
  namedSelections: [],
  contacts: [],
  constraints: [],
  loads: [],
  meshSettings: { preset: "medium", status: "not_started" },
  solverSettings: {},
  validation: [],
  runs: []
}));

const StudyUnionSchema = z.union([StaticStudySchema, DynamicStudySchema, ModalStudySchema, BucklingStudySchema, HarmonicStudySchema, ThermalStudySchema, UnsupportedStudySchema]);
export const StudySchema = z.preprocess(prepareStoredStudy, StudyUnionSchema);

function prepareStoredStudy(value: unknown): unknown {
  return migrateLegacyStructuralVariants(carryUnsupportedStudy(value));
}

function migrateLegacyStructuralVariants(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const study = value as Record<string, unknown>;
  if (study.type !== "static_stress" && study.type !== "dynamic_structural") return value;
  if (Array.isArray(study.loadCases)) {
    return Array.isArray(study.loadCombinations) ? value : { ...study, loadCombinations: [] };
  }
  const loads = Array.isArray(study.loads) ? study.loads : [];
  const loadIds = loads.flatMap((load) => {
    if (!load || typeof load !== "object") return [];
    const id = (load as { id?: unknown }).id;
    return typeof id === "string" ? [id] : [];
  });
  return {
    ...study,
    loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds }],
    loadCombinations: []
  };
}

function validateStructuralVariants(
  study: {
    loads: Array<{ id: string }>;
    loadCases?: Array<{ id: string; loadIds: string[] }>;
    loadCombinations?: Array<{ id: string; factors: Array<{ caseId: string }> }>;
  },
  context: z.RefinementCtx,
  allowCombinations: boolean
): void {
  const loadCases = study.loadCases;
  if (!loadCases) return;
  const loadIds = new Set(study.loads.map((load) => load.id));
  const caseIds = new Set<string>();
  const assignedCount = new Map<string, number>();
  for (const [caseIndex, loadCase] of loadCases.entries()) {
    if (caseIds.has(loadCase.id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["loadCases", caseIndex, "id"],
        message: `Load case id ${loadCase.id} is duplicated.`
      });
    }
    caseIds.add(loadCase.id);
    const localIds = new Set<string>();
    for (const [loadIndex, loadId] of loadCase.loadIds.entries()) {
      if (!loadIds.has(loadId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["loadCases", caseIndex, "loadIds", loadIndex],
          message: `Load case ${loadCase.id} references unknown load ${loadId}.`
        });
      }
      if (localIds.has(loadId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["loadCases", caseIndex, "loadIds", loadIndex],
          message: `Load ${loadId} is repeated in load case ${loadCase.id}.`
        });
      }
      localIds.add(loadId);
      assignedCount.set(loadId, (assignedCount.get(loadId) ?? 0) + 1);
    }
  }
  for (const loadId of loadIds) {
    const count = assignedCount.get(loadId) ?? 0;
    if (count !== 1) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["loadCases"],
        message: count === 0
          ? `Load ${loadId} must belong to exactly one load case.`
          : `Load ${loadId} belongs to ${count} load cases; exactly one is required.`
      });
    }
  }

  const combinations = study.loadCombinations ?? [];
  if (!allowCombinations && combinations.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["loadCombinations"],
      message: "Dynamic load combinations are not supported."
    });
    return;
  }
  const combinationIds = new Set<string>();
  for (const [combinationIndex, combination] of combinations.entries()) {
    if (combinationIds.has(combination.id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["loadCombinations", combinationIndex, "id"],
        message: `Load combination id ${combination.id} is duplicated.`
      });
    }
    combinationIds.add(combination.id);
    const referencedCases = new Set<string>();
    for (const [factorIndex, factor] of combination.factors.entries()) {
      if (!caseIds.has(factor.caseId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["loadCombinations", combinationIndex, "factors", factorIndex, "caseId"],
          message: `Load combination ${combination.id} references unknown static case ${factor.caseId}.`
        });
      }
      if (referencedCases.has(factor.caseId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["loadCombinations", combinationIndex, "factors", factorIndex, "caseId"],
          message: `Load combination ${combination.id} repeats case ${factor.caseId}.`
        });
      }
      referencedCases.add(factor.caseId);
    }
  }
}

const StressRegionPeakSchema = z.object({
  /** Highest unaveraged von Mises stress of an element, in the stress units of the summary or rung that holds it. */
  stress: z.number().nonnegative(),
  /** Yield strength over that stress. Absent where one of them is unknown or zero. */
  safetyFactor: z.number().positive().optional(),
  /** In the solver frame, in millimetres. */
  pointMm: Vec3Schema,
  /** When it occurs in a run over time. */
  timeSeconds: finiteNumber.optional()
});

/**
 * What the rest of the part would carry if it started at another distance from
 * the corner or edge: from each `fromMm` on, up to the next, the highest stress
 * that lies at least that far away. The other one keeps its own distance. Zero
 * is the highest stress of all, `usualMm` the one of `rest`.
 *
 * Every line where two faces meet has a distance that goes with the wall behind
 * it. `usualMm` is the widest one; at a thinner wall the same share of its own
 * distance is meant, so that all beyond `fromMm` is judged everywhere.
 */
const StressCurveSchema = z.object({
  usualMm: z.number().positive(),
  /** The first step above the size of the element with the highest stress of the place, at most `usualMm`. Nearer than this the mesh does not tell, so the stress stays that of the place itself. */
  meshMm: z.number().nonnegative(),
  steps: z.array(StressRegionPeakSchema.extend({ fromMm: z.number().nonnegative() })).min(1).max(64)
});

const OpenRegionPeakSchema = StressRegionPeakSchema.extend({
  /** How far from the corner or edge the rest of the part starts, in millimetres. */
  bandMm: z.number().nonnegative(),
  /** The elements here are larger than the wall is thick, so the rest of the part beside them may be stressed higher than it reads. */
  meshTooCoarse: z.boolean().optional(),
  /** Absent in results of earlier versions. */
  curve: StressCurveSchema.optional().catch(undefined)
});

/**
 * The highest stress of a result by where it is, of a run over time over every
 * step and of a frequency response at its largest swing: at a sharp inside
 * corner and at the edge of a clamped face it belongs to the mesh, in the rest
 * of the part it settles as the mesh is refined. A region the part does not
 * have is absent. Where bodies differ in strength, the element with the lowest
 * safety factor stands for its region.
 */
export const StressRegionsSchema = z.object({
  corner: OpenRegionPeakSchema.optional(),
  held_edge: OpenRegionPeakSchema.optional(),
  rest: StressRegionPeakSchema.optional()
});

export const MeshConvergenceRungSchema = z.object({
  requestedPreset: z.enum(["coarse", "medium", "fine"]),
  status: z.enum(["complete", "failed", "skipped"]),
  actualNodeCount: z.number().int().positive().optional(),
  actualElementCount: z.number().int().positive().optional(),
  totalDofs: z.number().int().positive().optional(),
  freeDofs: z.number().int().nonnegative().optional(),
  actualMeshSizeMm: z.number().positive().optional(),
  rawElementPeakVonMises: z.number().nonnegative().optional(),
  stressUnits: z.string().optional(),
  probeDisplacement: z.number().nonnegative().optional(),
  displacementUnits: z.string().optional(),
  /** Largest nodal displacement of the case. Records saved before it was tracked have only the probe. */
  maxDisplacement: z.number().nonnegative().optional(),
  elementType: z.enum(["Tet4", "Tet10"]).optional(),
  /** Where the stress peak sits, for telling a converging peak from a singular corner. */
  peakStressSite: z.enum(["support_edge", "inside_corner", "elsewhere"]).optional(),
  /** Absent in records of earlier versions, which then have only the highest stress of the whole part. */
  regions: StressRegionsSchema.optional().catch(undefined),
  /** Why the optional probe has no value on this rung; the rung itself is still complete. */
  probeSkipReason: z.string().optional(),
  skipReason: z.string().optional()
}).superRefine((rung, context) => {
  if (rung.status !== "complete") {
    if (!rung.skipReason?.trim()) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["skipReason"], message: "Failed or skipped convergence rung requires a reason." });
    }
    return;
  }
  const required = [
    "actualNodeCount",
    "actualElementCount",
    "totalDofs",
    "freeDofs",
    "actualMeshSizeMm",
    "rawElementPeakVonMises",
    "stressUnits",
    "displacementUnits"
  ] as const;
  for (const key of required) {
    if (rung[key] !== undefined) continue;
    context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `Completed convergence rung requires ${key}.` });
  }
  if (rung.maxDisplacement === undefined && rung.probeDisplacement === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["maxDisplacement"], message: "Completed convergence rung requires maxDisplacement or probeDisplacement." });
  }
});

type ConvergenceDisplacementRung = { maxDisplacement?: number; probeDisplacement?: number };

/**
 * The displacement a ladder is judged on: the maximum when every rung has it,
 * otherwise the probe, which is all that older records carry. Never a mix.
 */
export function convergenceDisplacements(rungs: readonly ConvergenceDisplacementRung[]): number[] | null {
  for (const key of ["maxDisplacement", "probeDisplacement"] as const) {
    const values = rungs.map((rung) => rung[key]);
    if (values.every((value): value is number => value !== undefined)) return values;
  }
  return null;
}

export const MeshConvergenceRecordSchema = z.object({
  id: z.string().min(1),
  studyId: z.string().min(1),
  caseId: z.string().min(1),
  createdAt: z.string(),
  completedAt: z.string(),
  /**
   * Optional displacement probe. With `coordinateSpace: "solver"` the point is
   * in millimetres in the solver frame. Older records omit it; their points are
   * in the viewer's display space and carry no usable length unit.
   */
  probe: z.object({
    point: Vec3Schema,
    source: z.enum(["explicit", "primary_load"]),
    label: z.string().optional(),
    coordinateSpace: z.literal("solver").optional(),
    units: z.literal("mm").optional()
  }).optional(),
  /** Digest of everything the ladder solved but the mesh; see `convergenceSetupFingerprint` in the web app. */
  setupFingerprint: z.string().max(64).optional(),
  /** Set when a project file is opened, whatever the file says: the record is then the file's own claim. */
  importedFromFile: z.boolean().optional(),
  rungs: z.array(MeshConvergenceRungSchema).length(3),
  classification: z.enum(["apparent_convergence", "unconverged", "inconclusive"]),
  lastStepChanges: z.object({
    displacement: z.number().nonnegative(),
    stress: z.number().nonnegative()
  }).optional()
}).superRefine((record, context) => {
  const expected = ["coarse", "medium", "fine"] as const;
  record.rungs.forEach((rung, index) => {
    if (rung.requestedPreset === expected[index]) return;
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["rungs", index, "requestedPreset"],
      message: "Convergence rungs must be ordered coarse, medium, fine."
    });
  });

  const completeRungs = record.rungs.filter((rung) =>
    rung.status === "complete"
      && rung.totalDofs !== undefined
      && rung.rawElementPeakVonMises !== undefined
  );
  const displacements = convergenceDisplacements(completeRungs);
  if (completeRungs.length !== 3
    || !displacements
    || completeRungs.some((rung, index) => index > 0 && rung.totalDofs! <= completeRungs[index - 1]!.totalDofs!)) {
    if (record.classification !== "inconclusive") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["classification"],
        message: "Incomplete convergence rungs or non-increasing DOF counts must be classified as inconclusive."
      });
    }
    if (record.lastStepChanges !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["lastStepChanges"],
        message: "Inconclusive convergence records must not include last-step changes."
      });
    }
    return;
  }

  const medium = completeRungs[1]!;
  const fine = completeRungs[2]!;
  const relativeChange = (previous: number, current: number) => {
    const scale = Math.max(Math.abs(previous), Math.abs(current));
    return scale <= Number.MIN_VALUE ? 0 : Math.abs(current - previous) / scale;
  };
  const expectedChanges = {
    displacement: relativeChange(displacements[1]!, displacements[2]!),
    stress: relativeChange(medium.rawElementPeakVonMises!, fine.rawElementPeakVonMises!)
  };
  const expectedClassification = expectedChanges.displacement <= 0.05 + 1e-12
    && expectedChanges.stress <= 0.1 + 1e-12
    ? "apparent_convergence"
    : "unconverged";
  if (record.classification !== expectedClassification) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["classification"],
      message: "Convergence classification must match the recorded rung metrics."
    });
  }
  if (record.lastStepChanges === undefined
    || Math.abs(record.lastStepChanges.displacement - expectedChanges.displacement) > 1e-12
    || Math.abs(record.lastStepChanges.stress - expectedChanges.stress) > 1e-12) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["lastStepChanges"],
      message: "Last-step changes must match the medium and fine rung metrics."
    });
  }
});

const shortText = z.string().max(300);
const SolvedElementTypeSchema = z.enum(["Tet4", "Tet10", "mixed"]);

/** One part of a run's setup in plain words, so that two runs can be compared. */
export const RunSetupItemSchema = z.object({
  key: shortText,
  label: shortText,
  parts: z.array(shortText).max(8),
  /** The same words in US units, where they differ. */
  partsUS: z.array(shortText).max(8).optional(),
  /** Tells apart values that read the same. */
  digest: shortText
});

/** What stays of a finished run once a later one replaces its fields. */
export const RunHistoryRecordSchema = z.object({
  version: z.literal(1),
  runId: boundedId,
  studyId: boundedId,
  /** Its place among all runs of the study, from 1, which its name is made of. Absent in files of earlier versions. */
  number: z.number().int().positive().optional(),
  finishedAt: shortText,
  /** The load case, combination or envelope that the figures belong to, when the run solved several. */
  caseName: shortText.optional(),
  mesh: z.object({
    nodes: z.number().int().positive(),
    elements: z.number().int().positive(),
    elementType: SolvedElementTypeSchema.optional().catch(undefined),
    /** Elements outside the shape limits. */
    flaggedElements: z.number().int().nonnegative().optional().catch(undefined)
  }).optional(),
  /** Share of the load carried, when the part could not take all of it. */
  loadFraction: z.number().min(0).max(1).optional(),
  figures: z.array(z.object({ id: shortText, value: z.number(), units: shortText })).max(12),
  /** Every natural frequency found, lowest first. */
  frequenciesHz: z.array(z.number()).max(MAX_MODE_COUNT).optional().catch(undefined),
  setup: z.array(RunSetupItemSchema).max(200),
  /** Covers everything the solver read, also what `setup` has no words for. */
  setupDigest: shortText,
  /** The same without the mesh: two runs that share it solved one question on two meshes. */
  setupFingerprint: z.string().max(64).optional().catch(undefined),
  /** Set when a project file is opened, whatever the file says: the record is then the file's own claim. */
  importedFromFile: z.boolean().optional(),
  /** The key of the light copy that this browser made of such a run. Taken out when a file is opened, which could name any. */
  keptAs: boundedId.optional()
});
/** Runs kept for each study. */
export const RUN_HISTORY_LIMIT = 20;

/** A record this version cannot read is left out; it never keeps a project from opening. */
const RunHistorySchema = z.array(z.unknown()).transform((records) => records.flatMap((record) => {
  const parsed = RunHistoryRecordSchema.safeParse(record);
  return parsed.success ? [parsed.data] : [];
})).optional().catch(undefined);

export const ProjectSchema = z.object({
  id: boundedId,
  name: z.string().min(1).max(MAX_PROJECT_NAME_LENGTH),
  schemaVersion: z.string(),
  unitSystem: z.enum(["SI", "US"]),
  geometryFiles: z.array(GeometryFileSchema),
  customMaterials: z.array(CustomMaterialSchema).optional(),
  convergenceRecords: z.array(MeshConvergenceRecordSchema).optional(),
  /** Finished runs of every study, oldest first. */
  runHistory: RunHistorySchema,
  studies: z.array(StudySchema),
  createdAt: z.string(),
  updatedAt: z.string()
});

// Keep the public schemas' full diagnostic contract. At the untrusted local
// boundary the same constraints stop after the first cross-reference issue.
const LocalStudySchema = z.preprocess(prepareStoredStudy, z.union([
  StaticStudyBaseSchema.superRefine(firstIssueOnly((study, context) => validateStructuralVariants(study, context, true))),
  DynamicStudyBaseSchema.superRefine(firstIssueOnly((study, context) => validateStructuralVariants(study, context, false))),
  ModalStudySchema,
  BucklingStudySchema,
  HarmonicStudySchema,
  ThermalStudySchema,
  UnsupportedStudySchema
]));
const LocalProjectSchema = ProjectSchema.extend({ studies: z.array(LocalStudySchema) });
export function safeParseLocalProject(value: unknown) {
  return safeParseLocalPayload(LocalProjectSchema, value);
}

export const MeshSummarySchema = z.object({
  nodes: z.number(),
  elements: z.number(),
  warnings: z.array(z.string()),
  analysisSampleCount: z.number().optional(),
  quality: MeshQualitySchema.optional(),
  source: z.string().optional(),
  units: z.string().optional(),
  density: z.record(z.string(), z.unknown()).optional(),
  solverCoordinateSpace: z.string().optional(),
  resultSampleCoordinateSpace: z.string().optional()
});

/**
 * Relative residual above which a linear solve is worth a warning. On the
 * cantilever and beam samples a residual of 1e-6 moves the displacements by
 * about 1e-10 of their maximum. A part a thousand times worse conditioned would
 * still be far inside its own mesh error at this level, which is also where
 * commercial iterative solvers stop by default.
 */
export const SIGNIFICANT_RELATIVE_RESIDUAL = 1e-6;

const PlasticStrainPeakSchema = z.object({
  strain: finiteNumber.nonnegative(),
  /** In the solver frame, in millimetres. */
  pointMm: Vec3Schema
});

/** The largest equivalent plastic strain of a result by where it is, as `StressRegions` tells the places apart. */
const PlasticStrainRegionsSchema = z.object({
  corner: PlasticStrainPeakSchema.optional(),
  held_edge: PlasticStrainPeakSchema.optional(),
  rest: PlasticStrainPeakSchema.optional(),
  /** That of the rest after each load step, in the order of `nonlinear.loadStepHistory`. Absent in an envelope. */
  restSteps: z.array(finiteNumber.nonnegative()).optional()
});
export type PlasticStrainRegions = z.infer<typeof PlasticStrainRegionsSchema>;

/**
 * What the solve itself recorded, kept with its result so labels, checks and
 * the report never have to be re-derived from an editable study. Every field is
 * a measurement; an absent one was not measured.
 */
export const SolveRecordSchema = z.object({
  version: z.literal(1),
  solvedAt: z.string().max(64).optional(),
  /** Wall time of the solve, without meshing. */
  solveMs: z.number().nonnegative().optional(),
  mesh: z.object({
    elementType: SolvedElementTypeSchema,
    nodes: z.number().int().positive(),
    elements: z.number().int().positive(),
    totalDofs: z.number().int().positive(),
    freeDofs: z.number().int().nonnegative(),
    elementSizeMm: z.number().positive().optional(),
    preset: MeshQualitySchema.optional(),
    /** Elements outside the shape thresholds of the mesh quality report. */
    flaggedElements: z.number().int().nonnegative().optional(),
    mesher: MeshMakerSchema.optional().catch(undefined)
  }),
  equations: z.object({
    /** Largest relative residual over every linear solve, or backward error when a direct solver reports that instead. */
    residual: z.number().nonnegative().optional(),
    residualKind: z.enum(["relative_residual", "backward_error"]).optional(),
    /** Unbalanced force over applied force (structural) or heat (thermal). */
    equilibriumError: z.number().nonnegative().optional()
  }),
  stress: z.object({
    /** Unaveraged element peak and the nodal average at the same surface node, in the summary's stress units. */
    elementPeak: z.number().nonnegative(),
    nodalAverageAtPeak: z.number().nonnegative().optional(),
    /** Relative energy-norm error estimate, when the solver reports one. */
    energyNormError: z.number().nonnegative().optional(),
    peakPointMm: Vec3Schema.optional(),
    peakSite: z.enum(["support_edge", "inside_corner", "elsewhere"]).optional(),
    distanceToSupportMm: z.number().nonnegative().optional(),
    /** When the lowest safety factor of a run over time occurs: of all steps where `transient.peakStressTimeSeconds` is present, else of the saved moments. */
    worstMomentSeconds: z.number().optional(),
    regions: StressRegionsSchema.optional().catch(undefined)
  }).optional(),
  /** The body with the lowest safety factor and its material, where the bodies differ in strength. */
  governingBody: z.object({ body: z.string().max(256), material: z.string().max(256) }).optional(),
  /** Where a material can yield. */
  plasticStrain: PlasticStrainRegionsSchema.optional().catch(undefined),
  /** First natural frequency the transient solver used to set its damping. */
  fundamentalFrequencyHz: z.number().positive().optional()
});

export const ResultPeakLocationSchema = z.object({
  surfaceMeshId: boundedId,
  surfaceNodeIndex: z.number().int().min(0),
  elementIndex: z.number().int().min(0).optional()
});

/** Mirrors @openfea/core CoreFrequencyResponse. */
export const FrequencyResponseSummarySchema = z.object({
  analysisType: z.literal("harmonic_response"),
  method: z.literal("mode_superposition"),
  dampingRatio: finiteNumber.positive(),
  minimumHz: finiteNumber.nonnegative(),
  maximumHz: finiteNumber.positive(),
  frequenciesHz: z.array(finiteNumber.nonnegative()).min(1),
  displacementAmplitudes: z.array(finiteNumber.nonnegative()).min(1),
  displacementUnits: z.string().max(MAX_RESULT_UNIT_LENGTH),
  peakFrequencyHz: finiteNumber.nonnegative(),
  modeFrequenciesHz: z.array(finiteNumber.positive()),
  warning: z.string().max(2_048).optional()
}).refine((response) => response.displacementAmplitudes.length === response.frequenciesHz.length, {
  message: "A frequency response needs one amplitude per swept frequency.",
  path: ["displacementAmplitudes"]
});

/** Mirrors @openfea/core CoreNonlinearSummary: forces in N, areas in mm², pressures in MPa, gaps in mm. */
export const NonlinearSummarySchema = z.object({
  loadSteps: z.number().int().min(1),
  /** Share of the load the part carries. Below 1 it gave way, and every result is at that share. */
  loadFraction: finiteNumber.positive().max(1),
  contacts: z.array(z.object({
    source: z.string(),
    target: z.string(),
    force: Vec3Schema,
    /** Its two parts: what the contact pressure pushes, and what friction holds along the surface; the latter absent without friction. */
    normalForce: Vec3Schema.optional().catch(undefined),
    frictionForce: Vec3Schema.optional().catch(undefined),
    areaInContact: finiteNumber.nonnegative(),
    totalArea: finiteNumber.nonnegative(),
    maximumPressure: finiteNumber.nonnegative(),
    maximumGap: finiteNumber.nonnegative(),
    slidingFraction: finiteNumber.min(0).max(1).optional()
  })).optional(),
  plasticity: z.object({
    maxPlasticStrain: finiteNumber.nonnegative(),
    yieldedElements: z.number().int().nonnegative(),
    elementCount: z.number().int().nonnegative()
  }).optional(),
  /** Every solved load step in the order of the load, displacements in mm; the last one is the state shown. Absent in an envelope. */
  loadStepHistory: z.array(z.object({
    loadFraction: finiteNumber.positive().max(1),
    maxDisplacement: finiteNumber.nonnegative(),
    maxPlasticStrain: finiteNumber.nonnegative().optional()
  })).optional().catch(undefined),
  warning: z.string().max(2_048).optional()
});

export const StructuralResultSummarySchema = z.object({
  maxStress: finiteNumber,
  maxStressUnits: z.string().max(MAX_RESULT_UNIT_LENGTH),
  maxDisplacement: finiteNumber,
  maxDisplacementUnits: z.string().max(MAX_RESULT_UNIT_LENGTH),
  safetyFactor: finiteNumber,
  failureAssessment: z
    .object({
      status: z.enum(["pass", "warning", "fail", "unknown"]),
      title: boundedLabel,
      message: z.string().max(2_048)
    })
    .optional(),
  reactionForce: finiteNumber,
  reactionForceUnits: z.string().max(MAX_RESULT_UNIT_LENGTH),
  resultTier: ResultProvenanceTierSchema.optional(),
  provenance: ResultProvenanceSchema.optional(),
  /** Optional and additive: results saved before it existed omit it; an unreadable one is dropped, not fatal. */
  solveRecord: SolveRecordSchema.optional().catch(undefined),
  diagnostics: z.array(DiagnosticSchema).optional().default([]),
  loadSummary: z
    .object({
      /** Magnitudes of the applied forces added up, in `reactionForceUnits`. Absent where something other than a force stresses the part too. */
      appliedLoadMagnitude: z.number().optional(),
      peakReactionForce: z.number().optional(),
      currentFrameReactionForce: z.number().optional(),
      reactionForceSource: z.enum(["computed", "applied_load_estimate", "unavailable"]).optional()
    })
    .optional(),
  transient: z
    .object({
      analysisType: z.literal("dynamic_structural"),
      // Optional: Core Cloud runners up to 0.1.5 omit these two; requiring them made
      // parseResultBundle silently drop restored dynamic cloud results.
      integrationMethod: z.literal("newmark_average_acceleration").optional(),
      startTime: z.number(),
      endTime: z.number(),
      timeStep: z.number(),
      outputInterval: z.number(),
      dampingRatio: z.number().optional(),
      /** What the solver was given; results saved before it was kept omit it. */
      loadProfile: z.string().max(64).optional().catch(undefined),
      frameCount: z.number(),
      peakDisplacementTimeSeconds: z.number(),
      peakDisplacement: z.number(),
      /** Present where stress was looked at in every time step and not only in the saved moments: when the highest occurs. */
      peakStressTimeSeconds: z.number().optional().catch(undefined),
      /** Largest total force of the supports over every time step, in newtons, and when it occurs. */
      peakReactionForce: z.number().nonnegative().optional().catch(undefined),
      peakReactionTimeSeconds: z.number().optional().catch(undefined)
    })
    .optional(),
  /** Present for a frequency response, whose stress and displacement are amplitudes at `peakFrequencyHz`. */
  frequencyResponse: FrequencyResponseSummarySchema.optional(),
  /** Present when contact could open or slide, or materials could yield. */
  nonlinear: NonlinearSummarySchema.optional(),
  /** Reported peaks located on the solver surface mesh; absent when a peak is not on it. */
  peakLocations: z
    .object({
      stress: ResultPeakLocationSchema.optional(),
      displacement: ResultPeakLocationSchema.optional()
    })
    .optional()
});

const FiniteTripleSchema = z.tuple([z.number(), z.number(), z.number()]);

/** Mirrors @openfea/core CoreModalMassParticipation; masses are in solver units (`massUnits`). */
export const ModalMassParticipationSchema = z.object({
  massUnits: z.enum(["kg", "t"]),
  massMatrix: z.literal("lumped"),
  totalMass: z.number().positive(),
  unconstrainedMass: FiniteTripleSchema,
  computedOnProjectedModel: z.boolean(),
  modes: z.array(z.object({
    modeIndex: z.number().int().min(1),
    participationFactor: FiniteTripleSchema,
    effectiveMass: FiniteTripleSchema,
    effectiveMassRatio: FiniteTripleSchema,
    cumulativeEffectiveMassRatio: FiniteTripleSchema
  })).max(MAX_MODE_COUNT)
});

export const ModalResultSummarySchema = z.object({
  analysisType: z.literal("modal_analysis"),
  requestedModeCount: z.number().int().min(1).max(MAX_MODE_COUNT),
  convergedModeCount: z.number().int().min(0).max(MAX_MODE_COUNT),
  modes: z.array(z.object({
    modeIndex: z.number().int().min(1),
    frequencyHz: z.number().positive(),
    eigenvalue: z.number().positive(),
    scaledResidual: z.number().nonnegative(),
    fieldId: z.string()
  })).max(MAX_MODE_COUNT),
  /** Optional: modal results saved before participation was reported omit it. */
  massParticipation: ModalMassParticipationSchema.optional(),
  warning: z.string().optional(),
  resultTier: ResultProvenanceTierSchema.optional(),
  provenance: ResultProvenanceSchema.optional(),
  /** Optional and additive: results saved before it existed omit it; an unreadable one is dropped, not fatal. */
  solveRecord: SolveRecordSchema.optional().catch(undefined),
  diagnostics: z.array(DiagnosticSchema).optional().default([])
}).superRefine((summary, context) => {
  if (summary.modes.length !== summary.convergedModeCount) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["modes"], message: "Modal mode entries must match the converged mode count." });
  }
});

/** Mirrors @openfea/core CoreBucklingSolveSummary. */
export const BucklingResultSummarySchema = z.object({
  analysisType: z.literal("linear_buckling"),
  requestedModeCount: z.number().int().min(1).max(MAX_MODE_COUNT),
  convergedModeCount: z.number().int().min(0).max(MAX_MODE_COUNT),
  modes: z.array(z.object({
    modeIndex: z.number().int().min(1),
    /** Multiplier on every applied load at which this mode appears. */
    loadFactor: finiteNumber.positive(),
    scaledResidual: z.number().nonnegative(),
    fieldId: z.string()
  })).max(MAX_MODE_COUNT),
  /** The linear static solution under the applied loads, which the factors multiply. */
  reference: z.object({
    maxStress: finiteNumber,
    maxStressUnits: z.string().max(MAX_RESULT_UNIT_LENGTH),
    maxDisplacement: finiteNumber,
    maxDisplacementUnits: z.string().max(MAX_RESULT_UNIT_LENGTH),
    /** Load factor at which the part first reaches yield. */
    yieldLoadFactor: finiteNumber.positive().optional()
  }),
  warning: z.string().max(2_048).optional(),
  resultTier: ResultProvenanceTierSchema.optional(),
  provenance: ResultProvenanceSchema.optional(),
  solveRecord: SolveRecordSchema.optional().catch(undefined),
  diagnostics: z.array(DiagnosticSchema).optional().default([])
}).superRefine((summary, context) => {
  if (summary.modes.length !== summary.convergedModeCount) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["modes"], message: "Buckling mode entries must match the converged mode count." });
  }
});

export const ThermalResultSummarySchema = z.object({
  analysisType: z.literal("steady_state_thermal"),
  minTemperature: z.number(),
  maxTemperature: z.number(),
  temperatureUnits: z.string(),
  maxHeatFlux: z.number().nonnegative(),
  heatFluxUnits: z.string(),
  appliedHeat: z.number(),
  generatedHeat: z.number(),
  reactionHeat: z.number(),
  /** Where a face touches a fluid: the heat it gives and takes, and the larger of them as a share of all heat that passes through the part. Results saved before it existed omit it. */
  convectedHeat: z.object({ gained: z.number().nonnegative(), lost: z.number().nonnegative(), share: z.number().min(0).max(1) }).optional().catch(undefined),
  heatRateUnits: z.literal("W"),
  energyBalanceRelativeError: z.number().nonnegative(),
  resultTier: ResultProvenanceTierSchema.optional(),
  provenance: ResultProvenanceSchema.optional(),
  /** Optional and additive: results saved before it existed omit it; an unreadable one is dropped, not fatal. */
  solveRecord: SolveRecordSchema.optional().catch(undefined),
  diagnostics: z.array(DiagnosticSchema).optional().default([])
});

export const ResultSummarySchema = z.union([StructuralResultSummarySchema, ModalResultSummarySchema, BucklingResultSummarySchema, ThermalResultSummarySchema]);

export const RunVariantKindSchema = z.enum(["case", "combination", "envelope"]);
export const GoverningVariantIndexSchema = z.object({
  variantIds: z.array(z.string()),
  stress: z.array(z.number().int().nonnegative()),
  displacement: z.array(z.number().int().nonnegative())
});
export const RunVariantResultSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: RunVariantKindSchema,
  caseId: z.string().optional(),
  combinationId: z.string().optional(),
  summary: ResultSummarySchema,
  fields: z.array(ResultFieldSchema).max(MAX_RESULT_FIELDS),
  governingVariantIndices: GoverningVariantIndexSchema.optional()
});
export const RunVariantRefSchema = RunVariantResultSchema.pick({
  id: true,
  name: true,
  kind: true,
  caseId: true,
  combinationId: true
}).extend({
  persistedSeparately: z.boolean().optional(),
  /** What a case that is persisted separately gave, known without reading it. Results saved before it existed omit it. */
  summary: ResultSummarySchema.optional().catch(undefined)
});

export const RunEventSchema = z.object({
  runId: z.string(),
  type: z.enum(["state", "progress", "message", "log", "diagnostic", "complete", "cancelled", "error"]),
  progress: z.number().min(0).max(100).optional(),
  message: z.string(),
  /** Why a run failed, for error events: the solver's own code, such as `singular-system`. */
  code: z.string().optional(),
  diagnostic: DiagnosticSchema.optional(),
  elapsedMs: z.number().min(0).optional(),
  estimatedDurationMs: z.number().min(0).optional(),
  estimatedRemainingMs: z.number().min(0).optional(),
  timestamp: z.string()
});

export type Diagnostic = z.infer<typeof DiagnosticSchema>;
export type StudyAnalysisType = z.infer<typeof StudyAnalysisTypeSchema>;
/** Includes the inert `"unsupported"` stand-in; `StudyAnalysisType` does not. */
export type StudyType = Study["type"];
export type ConstraintType = Constraint["type"];
export type LoadType = Load["type"];
export type MeshQuality = z.infer<typeof MeshQualitySchema>;
export type SolverBackend = z.infer<typeof SolverBackendSchema>;
export type SimulationFidelity = z.infer<typeof SimulationFidelitySchema>;
export type DynamicSolverSettings = z.infer<typeof DynamicSolverSettingsSchema>;
export type ModalSolverSettings = z.infer<typeof ModalSolverSettingsSchema>;
export type BucklingSolverSettings = z.infer<typeof BucklingSolverSettingsSchema>;
export type HarmonicSolverSettings = z.infer<typeof HarmonicSolverSettingsSchema>;
export type StaticSolverSettings = z.infer<typeof StaticSolverSettingsSchema>;
export type MeshConnection = z.infer<typeof MeshConnectionSchema>;
export type MeshLocalSize = z.infer<typeof MeshLocalSizeSchema>;
export type Material =z.infer<typeof MaterialSchema>;
export type CustomMaterial = z.infer<typeof CustomMaterialSchema>;
export type GeometryReference = z.infer<typeof GeometryReferenceSchema>;
export type NamedSelection = z.infer<typeof NamedSelectionSchema>;
export type Constraint = z.infer<typeof ConstraintSchema>;
export type Load = z.infer<typeof LoadSchema>;
export type LoadCase = z.infer<typeof LoadCaseSchema>;
export type LoadCombinationFactor = z.infer<typeof LoadCombinationFactorSchema>;
export type LoadCombination = z.infer<typeof LoadCombinationSchema>;
export type AnalysisSample = z.infer<typeof AnalysisSampleSchema>;
export type AnalysisMesh = z.infer<typeof AnalysisMeshSchema>;
export type ResultSample = z.infer<typeof ResultSampleSchema>;
export type ResultProvenance = z.infer<typeof ResultProvenanceSchema>;
export type ResultProvenanceTier = z.infer<typeof ResultProvenanceTierSchema>;
export type StressComponent = z.infer<typeof StressComponentSchema>;
export type ResultField = z.infer<typeof ResultFieldSchema>;
export type ResultPeakLocation = z.infer<typeof ResultPeakLocationSchema>;
export type GeometryFile = z.infer<typeof GeometryFileSchema>;
export type MeshMaker = z.infer<typeof MeshMakerSchema>;
export type MeshSummary = z.infer<typeof MeshSummarySchema>;
export type MeshQualityMetrics = z.infer<typeof MeshQualityMetricsSchema>;
export type StructuralResultSummary = Omit<z.infer<typeof StructuralResultSummarySchema>, "diagnostics"> & { diagnostics?: Diagnostic[] };
export type ModalMassParticipation = z.infer<typeof ModalMassParticipationSchema>;
export type ModalResultSummary = Omit<z.infer<typeof ModalResultSummarySchema>, "diagnostics"> & { diagnostics?: Diagnostic[] };
export type BucklingResultSummary = Omit<z.infer<typeof BucklingResultSummarySchema>, "diagnostics"> & { diagnostics?: Diagnostic[] };
export type FrequencyResponseSummary = z.infer<typeof FrequencyResponseSummarySchema>;
export type NonlinearSummary = z.infer<typeof NonlinearSummarySchema>;
export type ThermalResultSummary = Omit<z.infer<typeof ThermalResultSummarySchema>, "diagnostics"> & { diagnostics?: Diagnostic[] };
export type ResultSummary = StructuralResultSummary | ModalResultSummary | BucklingResultSummary | ThermalResultSummary;
export type RunVariantKind = z.infer<typeof RunVariantKindSchema>;
export type GoverningVariantIndex = z.infer<typeof GoverningVariantIndexSchema>;
/** The solid mesh of a result. Mirrors `CoreVolumeMesh` of @openfea/core. */
export interface ResultVolumeMesh {
  /** x, y, z per node, undeformed, in the coordinates of the result surface mesh. */
  nodePositions: Float32Array;
  connectivity: Uint32Array;
  nodesPerElement: 4 | 10;
  /** Yield strength at each node in MPa, 0 where its material has none. */
  yieldStrengths?: Float32Array;
}
/** The fields inside the part at one moment, or of one mode. Mirrors `CoreVolumeState`. */
export interface ResultVolumeState {
  frameIndex?: number;
  modeIndex?: number;
  fields: Array<{ type: ResultFieldType; component?: StressComponent; units: string; values: Float32Array }>;
  /** x, y, z per node, in the unit of the displacement or mode-shape field. */
  displacement?: Float32Array;
}
export type RunVariantResult = Omit<z.infer<typeof RunVariantResultSchema>, "summary"> & {
  summary: ResultSummary;
  /** Values inside the part. Kept out of the schema: they are typed arrays, stored on this device only or encoded in a project file. */
  volumeStates?: ResultVolumeState[];
};
export type RunVariantRef = Omit<z.infer<typeof RunVariantRefSchema>, "summary"> & { summary?: ResultSummary };
export type StressRegions = z.infer<typeof StressRegionsSchema>;
export type StressCurve = z.infer<typeof StressCurveSchema>;
export type StressRegion = keyof StressRegions;
export type MeshConvergenceRung = z.infer<typeof MeshConvergenceRungSchema>;
export type MeshConvergenceRecord = z.infer<typeof MeshConvergenceRecordSchema>;
export type RunSetupItem = z.infer<typeof RunSetupItemSchema>;
export type RunHistoryRecord = z.infer<typeof RunHistoryRecordSchema>;
export type SolveRecord = z.infer<typeof SolveRecordSchema>;
export type StudyRun = z.infer<typeof StudyRunSchema>;
export type Study = z.infer<typeof StudySchema>;
export type Project = z.infer<typeof ProjectSchema>;
export type RunEvent = z.infer<typeof RunEventSchema>;
export type FailureAssessment = NonNullable<StructuralResultSummary["failureAssessment"]>;
export type SafetyFactorStrength = z.infer<typeof SafetyFactorStrengthSchema>;
export type SafetyFactorBasis = z.infer<typeof SafetyFactorBasisSchema>;
export type StudyGoal = z.infer<typeof StudyGoalSchema>;
export type AcceptedPoint = z.infer<typeof AcceptedPointSchema>;
export type JudgedFromMm = z.infer<typeof JudgedFromMmSchema>;

export type RunTimingEstimate = Pick<RunEvent, "elapsedMs" | "estimatedDurationMs" | "estimatedRemainingMs">;

export function classifyResultProvenance(provenance: ResultProvenance | undefined): ResultProvenanceTier {
  if (provenance?.solver === IMPORTED_PROJECT_SOLVER) return "imported_file";
  const tier = claimedProvenanceTier(provenance);
  // A file can claim a finite element solve; only a run here can show it.
  return tier === "production_fea" && provenance?.importedFromFile ? "imported_file" : tier;
}

function claimedProvenanceTier(provenance: ResultProvenance | undefined): ResultProvenanceTier {
  if (!provenance) return "unknown";
  if (isLegacyResultProvenance(provenance)) return "imported_legacy";
  if (provenance.kind === "analytical_benchmark") return "analytical_benchmark";
  if (isPreviewResultProvenance(provenance)) return "core_preview";
  if (provenance.kind === "local_estimate") return "local_estimate";
  if (CoreCloudResultProvenanceSchema.safeParse(provenance).success) return "production_fea";
  if (provenance.kind === "opencae_core_fea" && provenance.resultSource === "computed" && (provenance.meshSource === "actual_volume_mesh" || provenance.meshSource === "opencae_core_tet4" || provenance.meshSource === "structured_block_core")) {
    return "production_fea";
  }
  return "unknown";
}

export function runStatusForResultProvenance(provenance: ResultProvenance | undefined): Extract<StudyRun["status"], "complete" | "complete_preview" | "complete_estimate" | "complete_benchmark" | "complete_legacy"> {
  const tier = classifyResultProvenance(provenance);
  if (tier === "production_fea") return "complete";
  if (tier === "core_preview") return "complete_preview";
  if (tier === "analytical_benchmark") return "complete_benchmark";
  if (tier === "imported_legacy") return "complete_legacy";
  return "complete_estimate";
}

export function isRunResultReadyStatus(status: StudyRun["status"]): boolean {
  return terminalRunResultStatuses.has(status);
}

/** Core solvers that assemble and solve real volume elements. */
const CORE_VOLUME_SOLVERS: ReadonlySet<string> = new Set([
  "opencae-core-cloud",
  "opencae-core-sparse-tet",
  "opencae-core-nonlinear-tet",
  "opencae-core-mdof-tet",
  "opencae-core-modal-tet",
  "opencae-core-buckling-tet",
  "opencae-core-harmonic-tet",
  "opencae-core-steady-thermal"
]);

export function isPreviewResultProvenance(provenance: ResultProvenance | undefined): boolean {
  if (!provenance) return false;
  return provenance.solver === "opencae-core-preview-sdof" ||
    provenance.solver === "opencae-core-preview-tet4" ||
    // A structured block is the exact geometry of the built-in block models (an
    // upload always needs a volume mesh), so a Core solve on it is computed FEA.
    // Any other solver claiming that mesh source stays a preview.
    (provenance.meshSource === "structured_block_core" && !CORE_VOLUME_SOLVERS.has(provenance.solver)) ||
    provenance.meshSource === "structured_block_proxy" ||
    provenance.meshSource === "display_bounds_proxy" ||
    provenance.resultSource === "computed_preview";
}

export function isLegacyResultProvenance(provenance: ResultProvenance | undefined): boolean {
  return new RegExp(["calcu", "lix"].join(""), "i").test(provenance?.solver ?? "");
}

/**
 * The verdict wording per safety-factor basis (plan 036 R3.4). The yield entry
 * is the wording every result carried before the basis existed.
 */
const FAILURE_ASSESSMENT_WORDING: Record<SafetyFactorStrength, { limit: string; failTitle: string; passTitle: string }> = {
  yield: { limit: "the assigned material yield limit", failTitle: "Likely to fail", passTitle: "Unlikely to yield" },
  ultimate: { limit: "the assigned material ultimate strength", failTitle: "Likely to fail", passTitle: "Below ultimate strength" },
  allowable: { limit: "the allowable stress", failTitle: "Exceeds allowable stress", passTitle: "Within allowable stress" }
};

/**
 * `strength` names what the summary's safety factor divides by; callers pass
 * the study's basis after re-basing the summary. It defaults to yield.
 */
export function assessResultFailure(
  summary: Pick<StructuralResultSummary, "safetyFactor" | "maxStress" | "maxStressUnits" | "solveRecord">,
  strength: SafetyFactorStrength = "yield"
): FailureAssessment {
  const wording = FAILURE_ASSESSMENT_WORDING[strength] ?? FAILURE_ASSESSMENT_WORDING.yield;
  const safetyFactor = Number(summary.safetyFactor);
  if (summary.maxStress === 0) {
    return {
      status: "unknown",
      title: "No stress in the part",
      message: "The loads do not strain the part. A load on a face that is fixed goes straight into the support. Check where the loads and supports are."
    };
  }
  if (!Number.isFinite(safetyFactor) || safetyFactor <= 0) {
    return {
      status: "unknown",
      title: "Failure check unavailable",
      message: "Run the simulation with a valid material, support, load, and mesh to assess failure risk."
    };
  }

  // The highest stress of a part with several materials can sit in a stronger body than the one that yields.
  const governing = summary.solveRecord?.governingBody;
  const factorText = `Safety factor is ${formatAssessmentNumber(safetyFactor)}${governing ? `, lowest in ${governing.body} (${governing.material})` : ""}.`;
  if (safetyFactor < 1) {
    return {
      status: "fail",
      title: wording.failTitle,
      message: `${factorText} ${governing ? "The stress there" : "Where it is lowest, the stress"} exceeds ${wording.limit}.`
    };
  }

  if (safetyFactor < 1.5) {
    return {
      status: "warning",
      title: "Low safety margin",
      message: `${factorText} Increase material strength, section size, or reduce load.`
    };
  }

  return {
    status: "pass",
    title: wording.passTitle,
    message: `${factorText} The highest stress is below ${wording.limit}.`
  };
}

/**
 * Mirrors the web app's adaptive display formatter (at least three significant
 * digits, fewer decimals at larger magnitudes) so the verdict sentence and the
 * KPI card beside it never print the same safety factor two different ways
 * ("128.569" against "128.6").
 */
function formatAssessmentNumber(value: number): string {
  if (!Number.isFinite(value)) return "unknown";
  const magnitude = Math.abs(value);
  if (magnitude === 0) return "0";
  if (magnitude >= 100) return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  if (magnitude >= 10) return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (magnitude >= 0.1) return value.toLocaleString(undefined, { maximumFractionDigits: 3 });
  return value.toLocaleString(undefined, { maximumSignificantDigits: 4 });
}

export interface DisplayFace {
  id: string;
  label: string;
  color: string;
  center: [number, number, number];
  normal: [number, number, number];
  stressValue: number;
  /** Real B-rep face area in mm^2 (STEP imports only; A-M3 face registry). */
  area?: number;
  /** STEP surface classification. A `curved` face with a `surfaceAxis` is part of a cylinder, such as half of a split hole. */
  surfaceType?: "planar" | "cylindrical" | "curved";
  /** Unit cylinder axis in display-model coordinates. */
  surfaceAxis?: [number, number, number];
  /** Cylinder radius in normalized viewer units. */
  surfaceRadius?: number;
  /** Cylinder axial length in normalized viewer units. */
  surfaceLength?: number;
  /** True when a cylindrical surface is the inside wall of a hole. */
  interiorSurface?: boolean;
}

export interface DisplayModel {
  id: string;
  name: string;
  bodyCount: number;
  faces: DisplayFace[];
  orientation?: {
    x: number;
    y: number;
    z: number;
  };
  dimensions?: {
    x: number;
    y: number;
    z: number;
    units: string;
  };
  nativeCad?: {
    format: "step";
    filename: string;
    contentBase64?: string;
  };
  visualMesh?: {
    format: "stl" | "obj";
    filename: string;
    contentBase64: string;
  };
  coreCloudGeometry?: {
    kind: "sample_procedural" | "uploaded_cad" | "uploaded_mesh" | "structured_block";
    sampleId?: "cantilever" | "beam" | "bracket";
    format?: "step" | "stl" | "obj" | "msh" | "json";
    filename?: string;
    contentBase64?: string;
    units?: "mm" | "m";
    descriptor?: Record<string, unknown>;
    geometryDescriptor?: Record<string, unknown>;
  };
}

const Base64PayloadSchema = z.string()
  .min(4)
  .max(MAX_EMBEDDED_MODEL_BASE64_LENGTH)
  .refine((value) => value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value), "Invalid base64 payload.");

const VisualMeshBase64PayloadSchema = z.string()
  .min(4)
  .max(MAX_VISUAL_MESH_BASE64_LENGTH)
  .refine((value) => value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value), "Invalid base64 payload.");

export const DisplayFaceSchema = z.object({
  id: boundedId,
  label: boundedLabel,
  color: z.string().min(1).max(64),
  center: Vec3Schema,
  normal: Vec3Schema,
  stressValue: finiteNumber,
  area: finiteNumber.nonnegative().optional(),
  surfaceType: z.enum(["planar", "cylindrical", "curved"]).optional(),
  surfaceAxis: Vec3Schema.optional(),
  surfaceRadius: finiteNumber.positive().optional(),
  surfaceLength: finiteNumber.positive().optional(),
  interiorSurface: z.boolean().optional()
});

export const DisplayModelSchema: z.ZodType<DisplayModel> = z.object({
  id: boundedId,
  name: z.string().min(1).max(256),
  bodyCount: z.number().int().min(0).max(10_000),
  faces: z.array(DisplayFaceSchema).max(MAX_DISPLAY_MODEL_FACES),
  orientation: z.object({ x: finiteNumber, y: finiteNumber, z: finiteNumber }).optional(),
  dimensions: z.object({
    x: finiteNumber.nonnegative(),
    y: finiteNumber.nonnegative(),
    z: finiteNumber.nonnegative(),
    units: z.string().min(1).max(MAX_RESULT_UNIT_LENGTH)
  }).optional(),
  nativeCad: z.object({
    format: z.literal("step"),
    filename: z.string().min(1).max(256),
    contentBase64: Base64PayloadSchema.optional()
  }).optional(),
  visualMesh: z.object({
    format: z.enum(["stl", "obj"]),
    filename: z.string().min(1).max(256),
    contentBase64: VisualMeshBase64PayloadSchema
  }).optional(),
  coreCloudGeometry: z.object({
    kind: z.enum(["sample_procedural", "uploaded_cad", "uploaded_mesh", "structured_block"]),
    sampleId: z.enum(["cantilever", "beam", "bracket"]).optional(),
    format: z.enum(["step", "stl", "obj", "msh", "json"]).optional(),
    filename: z.string().min(1).max(256).optional(),
    contentBase64: Base64PayloadSchema.optional(),
    units: z.enum(["mm", "m"]).optional(),
    descriptor: z.record(z.string(), z.unknown()).optional(),
    geometryDescriptor: z.record(z.string(), z.unknown()).optional()
  }).optional()
}).superRefine((model, context) => {
  if (model.faces.length > model.bodyCount * MAX_DISPLAY_MODEL_FACES && model.bodyCount > 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["faces"], message: "Display face count is inconsistent with the body count." });
  }
});

export interface ResultRenderBounds {
  min: [number, number, number];
  max: [number, number, number];
  coordinateSpace: "display_model";
}
