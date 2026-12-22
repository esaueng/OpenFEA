import { elasticSupportStiffness } from "@openfea/schema/supports";
import {
  connectedComponents,
  elevateTet4MeshToTet10,
  finiteExtrema,
  solverSurfaceMeshFromModel,
  validateModelJson,
  volumeMeshToModelJson,
  OPENFEA_MODEL_SCHEMA_VERSION,
  type OpenFEAModelJson,
  type CoreStructuralSolveResult,
  type StepJson
} from "@openfea/core";
import { solveSteadyStateThermal, type CpuSolverOptions, type DynamicLoadProfile } from "@openfea/solver-cpu";
import { CPU_TET_DOF_THRESHOLD, MAX_WEBGPU_TET4_DOFS, WEBGPU_TET4_AUTOMATIC_ENABLED, solveStaticTet4ModelWebGpu } from "@openfea/solver-webgpu";
import {
  BROWSER_SOLVE_LIMITS,
  solveDynamicVariantsWithCorePipeline,
  solveStaticVariantsWithCorePipeline,
  solveStudyModelWithCorePipeline,
  type SolverHooks
} from "@openfea/solve-pipeline";
import {
  addDistinctMaterial,
  bodyIdFromElementBlockName,
  bodyLabelForId,
  effectiveMaterialProperties,
  hasPerBodyMaterialAssignments,
  materialAssignmentForBody,
  resolveMaterial
} from "@openfea/materials";
import {
  MAX_MODE_COUNT,
  SIGNIFICANT_RELATIVE_RESIDUAL,
  type CustomMaterial,
  type Diagnostic,
  type DisplayModel,
  type DynamicSolverSettings,
  type ModalSolverSettings,
  type ResultField,
  type ResultProvenance,
  type ResultSummary,
  type LoadCase,
  type LoadCombination,
  type RunVariantResult,
  type RunVariantRef,
  type Study,
  type SupportedStudyType
} from "@openfea/schema";
import { STUDY_TYPES, inferGlobalCriticalPrintAxis } from "@openfea/study-core";
import { loadLabel } from "./entryLabels";
import type { SelectionMappingDiagnostic } from "./faceMapping";
import {
  dimensionMeters,
  displayModelUsesUprightSolverFrame,
  vector3,
  type DisplayFrameTransform,
  type Vec3
} from "./frames";
import { displayFaceSurfaceSets, loadActs, PRESSURE_AS_TRACTION_DIAGNOSTIC_ID, studyConditionsOnMesh, thermalSourceOf, type PayloadContact } from "./studyConditions";

import {
  COMPLEX_CORE_MESH_REQUIRED_REASON,
  DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS,
  MIN_DYNAMIC_OUTPUT_INTERVAL_SECONDS,
  OPENFEA_CORE_MESH_REQUIRED_REASON,
  type CoreSolveCapabilities,
  type OpenFeaCoreEligibility,
  type OpenFeaCoreSolveOutcome
} from "./backend";

export {
  autoSolverBackend,
  COMPLEX_CORE_MESH_REQUIRED_REASON,
  DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS,
  explicitSolverBackend,
  MIN_DYNAMIC_OUTPUT_INTERVAL_SECONDS,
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

export { WEBGPU_DEVICE_LOST_CODE, WEBGPU_OUT_OF_MEMORY_CODE } from "@openfea/solver-webgpu";

export { displayComponentToSolverFrame, displayDirectionToSolverFrame, displayPointToSolverFrame, type DisplayFrameTransform } from "./frames";
export { UnmappedFaceError, type SelectionMappingDiagnostic, type SelectionMappingMode } from "./faceMapping";
export { mapStudySelections, payloadContactKey, thermalSourceOf, type PayloadContact } from "./studyConditions";
export { TOPOLOGY_MAPPING_POLICY, topologySpanIsUsable, topologySpanTolerance } from "./topology-policy";

type CoreStudyModel = {
  model: OpenFEAModelJson;
  selectionMapping: SelectionMappingDiagnostic[];
  /** Approximations made while applying a load, by study load id. */
  diagnosticsByLoadId: ReadonlyMap<string, Diagnostic>;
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

export type LocalSolveResult = {
  summary: ResultSummary;
  fields: ResultField[];
  variants?: RunVariantResult[];
  variantRefs?: RunVariantRef[];
  activeVariantId?: string;
  /** Solver-space render surface mesh returned by the local Core worker. */
  surfaceMesh?: unknown;
  /** Solver diagnostics entries (core-solve-diagnostics, phase diagnostics, ...). */
  diagnostics?: unknown[];
  artifacts?: Record<string, unknown> & {
    meshConnectivity?: {
      connectedComponents: number;
    };
    meshStatistics?: CoreMeshStatistics;
  };
};


export function isSimpleBlockLikeDisplayModel(displayModel: DisplayModel | undefined): boolean {
  if (!displayModel?.dimensions || !positiveDimensions(displayModel.dimensions)) return false;
  if (displayModel.bodyCount !== 1) return false;
  if (displayModel.nativeCad || displayModel.visualMesh) return false;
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
    return { ok: false, reason: "OpenFEA Core browser solve does not support this analysis type." };
  }
  if (study.constraints.some((constraint) => constraint.type === "unsupported") || (usesLoads && study.loads.some((load) => load.type === "unsupported"))) {
    return { ok: false, reason: "This study has a support or load made by a newer version of OpenFEA. Remove it before solving here." };
  }
  if (study.meshSettings.status !== "complete") return { ok: false, reason: "OpenFEA Core requires a completed mesh step." };
  if (!displayModel?.dimensions || !positiveDimensions(displayModel.dimensions)) {
    return { ok: false, reason: "OpenFEA Core requires usable block-like display dimensions." };
  }
  if (isComplexGeometry(displayModel, study) && !hasActualCoreVolumeMesh(study, displayModel) && !capabilities?.canMeshOnDemand) {
    // Complex geometry without a stored volume mesh is only runnable when the
    // caller can mesh it for real before the solve (A-M4 local-first meshing);
    // otherwise fail honestly — never estimate.
    return { ok: false, reason: COMPLEX_CORE_MESH_REQUIRED_REASON };
  }
  if (!study.materialAssignments.length) return { ok: false, reason: "OpenFEA Core requires an assigned material." };
  let assignedMaterials: MaterialStudyResolution[];
  try {
    assignedMaterials = study.materialAssignments.map((assignment) => materialResolutionForAssignment(assignment, customMaterials));
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "OpenFEA Core could not resolve the assigned material." };
  }
  // Without a stored mesh the run meshes first, with body identity.
  const storedModel = actualCoreVolumeMeshArtifact(study)?.model;
  const perBodyMeshReason = storedModel ? perBodyMaterialMeshMismatch(study, storedModel) : undefined;
  if (perBodyMeshReason) return { ok: false, reason: perBodyMeshReason };
  if (study.type === "steady_state_thermal") {
    if (assignedMaterials.some((assigned) => !assigned.material.thermalConductivity)) return { ok: false, reason: "Steady thermal analysis requires material thermal conductivity." };
    if (!study.constraints.some((constraint) => constraint.type === "prescribed_temperature" || constraint.type === "convection")) return { ok: false, reason: "Steady thermal analysis requires a fixed temperature or convection on at least one face." };
    if (study.loads.some((load) => load.type !== "heat_flux" && load.type !== "heat_generation")) return { ok: false, reason: "Steady thermal studies accept heat flux and heat generation only." };
    return { ok: true };
  }
  if (!study.constraints.some((constraint) => constraint.type === "fixed" || constraint.type === "prescribed_displacement" || constraint.type === "symmetry" || constraint.type === "elastic_support")) {
    return { ok: false, reason: "OpenFEA Core requires at least one fixed, symmetry, elastic or prescribed-displacement support." };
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
    if (study.loads.some((load) => load.type === "bolt_preload")) return { ok: false, reason: "Equivalent bolt preload is supported for static and buckling studies only." };
    if (study.loads.some((load) => load.type === "temperature")) return { ok: false, reason: "A temperature load is steady, so it applies to static and buckling studies only." };
  }
  if (study.loads.some((load) => load.type === "temperature") && assignedMaterials.some(({ material }) => material.thermalExpansionCoefficient === undefined)) {
    return { ok: false, reason: "A temperature load needs a material with a thermal expansion coefficient." };
  }
  // A prescribed displacement IS a load driver: imposed motion stresses the
  // part with no applied force. Studies driven only by imposed motion skip
  // the applied-load gate but keep the load-case gate below.
  const drivenByImposedMotion = study.loads.length === 0 &&
    study.constraints.some((constraint) => constraint.type === "prescribed_displacement" && Number(constraint.parameters.value) !== 0);
  if (!study.loads.length && !drivenByImposedMotion) return { ok: false, reason: "OpenFEA Core requires at least one load." };
  const combinations = structuralLoadCombinations(study).filter((combination) => combination.enabled);
  const requiredCaseIds = new Set([
    ...structuralLoadCases(study).filter((loadCase) => loadCase.enabled).map((loadCase) => loadCase.id),
    ...combinations.flatMap((combination) => combination.factors.map((factor) => factor.caseId))
  ]);
  const requiredLoadIds = new Set(structuralLoadCases(study).filter((loadCase) => requiredCaseIds.has(loadCase.id)).flatMap((loadCase) => loadCase.loadIds));
  if (!requiredCaseIds.size) return { ok: false, reason: "OpenFEA Core requires at least one enabled load case or combination." };
  const hasNonzeroLoad = study.loads.some((load) => requiredLoadIds.has(load.id) && loadActs(load));
  if (!hasNonzeroLoad && !drivenByImposedMotion) {
    return { ok: false, reason: "OpenFEA Core requires a load with a finite positive value and direction." };
  }
  return { ok: true };
}

/**
 * Browser-local solve using the high-fidelity model builder (surface sets,
 * surfaceForce/pressure loads, and solver-frame rotation) and the local
 * pipeline in @openfea/solve-pipeline under BROWSER_SOLVE_LIMITS.
 */
export function trySolveOpenFeaCoreStudy({ study, sourceStudies = [], runId, displayModel, customMaterials = [], hooks, kernel, onVariantComplete }: {
  study: Study;
  /** The thermal studies that temperature loads of `study` read; each is solved on the mesh of `study`. */
  sourceStudies?: readonly Study[];
  runId: string;
  displayModel?: DisplayModel;
  customMaterials?: readonly CustomMaterial[];
  hooks?: SolverHooks;
  /** Numerical kernel to solve with, for example one with helper threads. */
  kernel?: CpuSolverOptions["kernel"];
  onVariantComplete?: (variant: RunVariantResult, surfaceMesh?: unknown, diagnostics?: unknown[]) => void;
}): OpenFeaCoreSolveOutcome {
  const eligibility = openFeaCoreEligibility(study, displayModel, undefined, customMaterials);
  if (!eligibility.ok) return eligibility;

  try {
    const kernelOptions = { hooks, kernel };
    if (study.type === "steady_state_thermal") {
      const coreBuild = buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials);
      const solved = solveThermalModel(coreBuild.model, kernelOptions);
      return solved.ok ? thermalOutcome(coreBuild, solved, runId) : solveFailure(solved.error, "OpenFEA Core thermal solve failed");
    }
    const sources = temperaturesFromThermalStudies(study, sourceStudies, displayModel, customMaterials, kernelOptions);
    if (!sources.ok) return sources;
    const coreBuild = buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials, sources.nodalTemperatures);
    if (study.type === "static_stress") {
      const loadCases = structuralLoadCases(study);
      const enabledCombinations = structuralLoadCombinations(study).filter((combination) => combination.enabled);
      const requiredCaseIds = new Set([
        ...loadCases.filter((loadCase) => loadCase.enabled).map((loadCase) => loadCase.id),
        ...enabledCombinations.flatMap((combination) => combination.factors.map((factor) => factor.caseId))
      ]);
      const solveCases = loadCases.filter((loadCase) => requiredCaseIds.has(loadCase.id));
      const solved = solveStaticVariantsWithCorePipeline({
        model: coreBuild.model,
        cases: solveCases.map((loadCase) => ({ id: loadCase.id, stepIndex: coreStepIndexForLoadCase(coreBuild.model, loadCase.id) })),
        combinations: enabledCombinations.map((combination) => ({ id: combination.id, factors: combination.factors })),
        solverSettings: pipelineSolverSettingsForStudy(study),
        limits: BROWSER_SOLVE_LIMITS,
        hooks,
        kernel
      });
      if (!solved.ok) return solveFailure(solved.error);
      const caseById = new Map(loadCases.map((loadCase) => [loadCase.id, loadCase]));
      const combinationById = new Map(enabledCombinations.map((combination) => [combination.id, combination]));
      const solvedCaseById = new Map(solved.cases.map((entry) => [entry.id, entry.result]));
      const variants: RunVariantResult[] = [
        ...solved.cases
          .filter((entry) => caseById.get(entry.id)?.enabled)
          .map((entry) => runVariantFromCoreResult({
            id: `case:${entry.id}`,
            name: caseById.get(entry.id)?.name ?? entry.id,
            kind: "case",
            caseId: entry.id,
            result: entry.result,
            runId,
            loadDiagnostics: loadDiagnosticsForCases(coreBuild, caseById.get(entry.id))
          })),
        ...solved.combinations.map((entry) => runVariantFromCoreResult({
          id: `combination:${entry.id}`,
          name: combinationById.get(entry.id)?.name ?? entry.id,
          kind: "combination",
          combinationId: entry.id,
          result: entry.result,
          runId,
          convergenceInputs: combinationById.get(entry.id)?.factors.flatMap(({ caseId, factor }) => {
            const input = solvedCaseById.get(caseId);
            return factor !== 0 && input ? input.diagnostics : [];
          }),
          loadDiagnostics: loadDiagnosticsForCases(coreBuild, ...(combinationById.get(entry.id)?.factors ?? [])
            .map(({ caseId, factor }) => factor !== 0 ? caseById.get(caseId) : undefined))
        }))
      ];
      if (variants.length > 1) variants.push(staticEnvelopeVariant(variants, runId));
      const active = variants[0];
      if (!active) return { ok: false, code: "missing-load-cases", reason: "OpenFEA Core requires at least one enabled load case or combination." };
      const surfaceMesh = solved.cases[0]?.result.surfaceMesh;
      return {
        ok: true,
        solverBackend: solverOf(active.summary, study),
        result: {
          summary: active.summary,
          fields: active.fields,
          variants,
          activeVariantId: active.id,
          surfaceMesh,
          diagnostics: solved.cases.flatMap((entry) => entry.result.diagnostics),
          artifacts: {
            ...(solved.cases[0]?.result.artifacts ?? {}),
            ...(coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}),
            meshStatistics: meshStatisticsForCoreModel(coreBuild)
          }
        }
      };
    }
    if (study.type === "dynamic_structural") {
      const loadCases = structuralLoadCases(study).filter((loadCase) => loadCase.enabled);
      let firstCompleted: RunVariantResult | undefined;
      const solved = solveDynamicVariantsWithCorePipeline({
        model: coreBuild.model,
        cases: loadCases.map((loadCase) => ({ id: loadCase.id, stepIndex: coreStepIndexForLoadCase(coreBuild.model, loadCase.id) })),
        solverSettings: pipelineSolverSettingsForStudy(study),
        limits: BROWSER_SOLVE_LIMITS,
        hooks,
        kernel,
        onCaseComplete: (entry) => {
          const loadCase = loadCases.find((candidate) => candidate.id === entry.id)!;
          const variant = runVariantFromCoreResult({
            id: `case:${entry.id}`,
            name: loadCase.name,
            kind: "case",
            caseId: entry.id,
            result: entry.result,
            runId,
            loadDiagnostics: loadDiagnosticsForCases(coreBuild, loadCase)
          });
          if (!firstCompleted) firstCompleted = variant;
          onVariantComplete?.(variant, entry.result.surfaceMesh, entry.result.diagnostics);
        }
      });
      if (!solved.ok) return solveFailure(solved.error);
      const active = firstCompleted;
      const firstCore = solved.cases[0]?.result;
      if (!active || !firstCore) return { ok: false, code: "missing-load-cases", reason: "OpenFEA Core requires at least one enabled dynamic load case." };
      return {
        ok: true,
        solverBackend: "opencae-core-mdof-tet",
        result: {
          summary: active.summary,
          fields: active.fields,
          variants: [active],
          variantRefs: loadCases.map((loadCase) => ({
            id: `case:${loadCase.id}`,
            name: loadCase.name,
            kind: "case",
            caseId: loadCase.id,
            persistedSeparately: true
          })),
          activeVariantId: active.id,
          surfaceMesh: firstCore.surfaceMesh,
          diagnostics: firstCore.diagnostics,
          artifacts: {
            ...(firstCore.artifacts ?? {}),
            ...(coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}),
            meshStatistics: meshStatisticsForCoreModel(coreBuild)
          }
        }
      };
    }
    const solved = solveStudyModelWithCorePipeline({
      model: coreBuild.model,
      analysisType: study.type as Exclude<SupportedStudyType, "steady_state_thermal">,
      solverSettings: pipelineSolverSettingsForStudy(study),
      limits: BROWSER_SOLVE_LIMITS,
      hooks,
      kernel
    });
    if (!solved.ok) return solveFailure(solved.error);
    // The local pipeline returns the stable mm-N-s-MPa summary, surface-aligned
    // fields, and solver-surface mesh contract.
    const result = solved.result as unknown as Omit<LocalSolveResult, "artifacts"> & { artifacts?: Record<string, unknown> };
    return {
      ok: true,
      solverBackend: solverOf(result.summary, study),
      result: {
        ...result,
        summary: { ...result.summary, diagnostics: [...solverWarnings(result.diagnostics ?? []), ...coreBuild.diagnosticsByLoadId.values()] },
        artifacts: {
          ...(result.artifacts ?? {}),
          ...(coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}),
          meshStatistics: meshStatisticsForCoreModel(coreBuild)
        }
      }
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "OpenFEA Core solve failed." };
  }
}

function solveFailure(error: { code: string; message: string }, prefix = "OpenFEA Core solve failed"): { ok: false; code: string; reason: string } {
  return { ok: false, code: error.code, reason: error.code === "cancelled" ? "OpenFEA Core solve cancelled." : `${prefix}: ${error.message}` };
}

/** The Core solver that made a result; the study type's usual one when the result does not say. */
function solverOf(summary: ResultSummary, study: Study): string {
  return summary.provenance?.solver ?? STUDY_TYPES[study.type].solver?.id ?? "opencae-core-sparse-tet";
}

function solveThermalModel(model: OpenFEAModelJson, options: Pick<CpuSolverOptions, "hooks" | "kernel">) {
  const { maxDofs, maxIterations, tolerance } = BROWSER_SOLVE_LIMITS;
  return solveSteadyStateThermal(model, { maxDofs, maxIterations, tolerance, ...options });
}

/**
 * Solves the thermal studies that the study's temperature loads name, on the
 * study's own mesh, so their temperatures need no transfer between meshes.
 */
function temperaturesFromThermalStudies(
  study: Study,
  sourceStudies: readonly Study[],
  displayModel: DisplayModel | undefined,
  customMaterials: readonly CustomMaterial[],
  options: Pick<CpuSolverOptions, "hooks" | "kernel">
): { ok: true; nodalTemperatures: Map<string, readonly number[]> } | { ok: false; code?: string; reason: string } {
  const nodalTemperatures = new Map<string, readonly number[]>();
  for (const load of study.loads) {
    const sourceId = thermalSourceOf(load);
    if (sourceId === undefined || nodalTemperatures.has(sourceId)) continue;
    const source = sourceStudies.find((candidate) => candidate.id === sourceId);
    if (source?.type !== "steady_state_thermal") {
      return { ok: false, reason: `${loadLabel(study, load)}: the thermal study it takes its temperatures from no longer exists. Choose another one or enter a temperature.` };
    }
    const onThisMesh: Study = { ...source, meshSettings: study.meshSettings };
    const eligibility = openFeaCoreEligibility(onThisMesh, displayModel, undefined, customMaterials);
    if (!eligibility.ok) return { ok: false, reason: `${loadLabel(study, load)}: ${source.name} cannot be solved. ${eligibility.reason}` };
    const solved = solveThermalModel(buildOpenFeaCoreModelForStudy(onThisMesh, displayModel, customMaterials).model, options);
    if (!solved.ok) return solveFailure(solved.error, `OpenFEA Core could not solve ${source.name}`);
    nodalTemperatures.set(sourceId, Array.from(solved.result.temperature));
  }
  return { ok: true, nodalTemperatures };
}

function thermalOutcome(coreBuild: CoreStudyModel, { result, diagnostics }: Extract<ReturnType<typeof solveSteadyStateThermal>, { ok: true }>, runId: string): OpenFeaCoreSolveOutcome {
  const surfaceMesh = solverSurfaceMeshFromModel(coreBuild.model, `${runId}-surface`);
  const nodeMap = surfaceMesh.nodeMap ?? [];
  const temperature = nodeMap.map((node) => result.temperature[node] ?? 0);
  const heatFlux = nodeMap.map((node) => result.heatFluxMagnitude[node] ?? 0);
  const heatFluxVectors = nodeMap.map((node) => [result.heatFlux[node * 3] ?? 0, result.heatFlux[node * 3 + 1] ?? 0, result.heatFlux[node * 3 + 2] ?? 0] as Vec3);
  const { min: minTemperature, max: maxTemperature } = finiteExtrema(temperature) ?? { min: 0, max: 0 };
  const { min: minHeatFlux, max: maxHeatFlux } = finiteExtrema(heatFlux) ?? { min: 0, max: 0 };
  const warnings = solverWarnings([diagnostics]);
  const solver = "opencae-core-steady-thermal";
  const provenance = { kind: "opencae_core_fea" as const, solver, meshSource: coreBuild.meshSource, resultSource: "computed" as const, units: coreBuild.model.coordinateSystem?.solverUnits ?? "m-N-s-Pa" };
  const field = { runId, location: "node" as const, surfaceMeshRef: surfaceMesh.id, provenance };
  return {
    ok: true,
    solverBackend: solver,
    result: {
      summary: {
        analysisType: "steady_state_thermal",
        minTemperature,
        maxTemperature,
        temperatureUnits: "°C",
        maxHeatFlux,
        heatFluxUnits: result.units.heatFlux,
        appliedHeat: diagnostics.appliedSurfaceHeatW,
        generatedHeat: diagnostics.generatedHeatW,
        reactionHeat: diagnostics.reactionHeatW,
        heatRateUnits: "W",
        energyBalanceRelativeError: diagnostics.energyBalanceRelativeError,
        ...(warnings.length ? { diagnostics: warnings } : {}),
        provenance
      },
      fields: [
        { ...field, id: `${runId}-temperature`, type: "temperature", values: temperature, min: minTemperature, max: maxTemperature, units: "°C" },
        { ...field, id: `${runId}-heat-flux`, type: "heat_flux", values: heatFlux, vectors: heatFluxVectors, min: minHeatFlux, max: maxHeatFlux, units: result.units.heatFlux }
      ],
      surfaceMesh,
      diagnostics: [diagnostics],
      artifacts: { ...(coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}), meshStatistics: meshStatisticsForCoreModel(coreBuild) }
    }
  };
}

/** Automatic browser route: CPU through 150k DOFs. The experimental WebGPU
 * matrix-free operator is gated until its CG loop is GPU-resident and the
 * end-to-end large-model route has a benchmark-derived release ceiling. */
export async function trySolveOpenFeaCoreStudyAutomatic(args: {
  study: Study;
  sourceStudies?: readonly Study[];
  runId: string;
  displayModel?: DisplayModel;
  customMaterials?: readonly CustomMaterial[];
  hooks?: SolverHooks;
  /** Numerical kernel to solve with, for example one with helper threads. */
  kernel?: CpuSolverOptions["kernel"];
  onVariantComplete?: (variant: RunVariantResult, surfaceMesh?: unknown, diagnostics?: unknown[]) => void;
}): Promise<OpenFeaCoreSolveOutcome> {
  const { study, runId, displayModel, customMaterials = [], hooks, onVariantComplete } = args;
  if (study.type !== "static_stress") return trySolveOpenFeaCoreStudy(args);
  const eligibility = openFeaCoreEligibility(study, displayModel, undefined, customMaterials);
  if (!eligibility.ok) return eligibility;
  try {
    const coreBuild = buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials);
    const dofs = coreBuild.model.nodes.coordinates.length;
    if (dofs <= CPU_TET_DOF_THRESHOLD) return trySolveOpenFeaCoreStudy(args);
    if (!WEBGPU_TET4_AUTOMATIC_ENABLED) {
      return {
        ok: false,
        code: "webgpu-automatic-route-disabled",
        reason: `Model has ${dofs.toLocaleString()} DOFs, above the verified ${CPU_TET_DOF_THRESHOLD.toLocaleString()}-DOF browser CPU ceiling. Automatic WebGPU CG is disabled until its iteration loop is GPU-resident and benchmarked end to end.`
      };
    }
    if (dofs > MAX_WEBGPU_TET4_DOFS) {
      return { ok: false, code: "max-dofs-exceeded", reason: `Model has ${dofs.toLocaleString()} DOFs, above the WebGPU Tet4 ceiling of ${MAX_WEBGPU_TET4_DOFS.toLocaleString()}.` };
    }
    if (coreBuild.model.elementBlocks.some((block) => block.type !== "Tet4")) {
      return { ok: false, code: "webgpu-tet4-required", reason: `Models above ${CPU_TET_DOF_THRESHOLD.toLocaleString()} DOFs require an all-Tet4 mesh for automatic WebGPU execution.` };
    }
    if ((coreBuild.model.meshConnections?.length ?? 0) > 0) {
      return { ok: false, code: "webgpu-connections-unsupported", reason: "Large tie/contact assembly models currently require the CPU penalty-operator route; the WebGPU matrix-free operator does not omit connection stiffness." };
    }
    const enabledCombinations = structuralLoadCombinations(study).filter((combination) => combination.enabled);
    if (enabledCombinations.length) {
      return { ok: false, code: "webgpu-combinations-unsupported", reason: "WebGPU matrix-free execution currently supports independent static load cases, not load combinations." };
    }
    const loadCases = structuralLoadCases(study).filter((loadCase) => loadCase.enabled);
    if (!loadCases.length) return { ok: false, code: "missing-load-cases", reason: "OpenFEA Core requires at least one enabled static load case." };
    const variants: RunVariantResult[] = [];
    let firstCore: CoreStructuralSolveResult | undefined;
    for (const loadCase of loadCases) {
      if (hooks?.shouldCancel?.()) return { ok: false, code: "cancelled", reason: "OpenFEA Core solve cancelled." };
      const stepIndex = coreStepIndexForLoadCase(coreBuild.model, loadCase.id);
      const solved = await solveStaticTet4ModelWebGpu(coreBuild.model, stepIndex, {
        tolerance: Math.max(BROWSER_SOLVE_LIMITS.tolerance, 1e-6),
        maxIterations: BROWSER_SOLVE_LIMITS.maxIterations,
        hooks
      });
      if (!solved.ok) return { ok: false, code: solved.error.code, reason: `OpenFEA Core WebGPU solve failed: ${solved.error.message}` };
      firstCore ??= solved.result;
      const variant = runVariantFromCoreResult({ id: `case:${loadCase.id}`, name: loadCase.name, kind: "case", caseId: loadCase.id, result: solved.result, runId, loadDiagnostics: loadDiagnosticsForCases(coreBuild, loadCase) });
      variants.push(variant);
      onVariantComplete?.(variant, solved.result.surfaceMesh, solved.result.diagnostics);
    }
    const active = variants[0];
    if (!active || !firstCore) return { ok: false, code: "missing-load-cases", reason: "WebGPU solve returned no completed load case." };
    return {
      ok: true,
      solverBackend: "opencae-core-webgpu-matrix-free-tet4",
      result: {
        summary: active.summary,
        fields: active.fields,
        variants,
        activeVariantId: active.id,
        surfaceMesh: firstCore.surfaceMesh,
        diagnostics: firstCore.diagnostics,
        artifacts: {
          ...(firstCore.artifacts ?? {}),
          ...(coreBuild.meshConnectivity ? { meshConnectivity: coreBuild.meshConnectivity } : {}),
          meshStatistics: meshStatisticsForCoreModel(coreBuild)
        }
      }
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "OpenFEA Core automatic solve failed." };
  }
}

/**
 * Solver settings handed to the local browser pipeline. Static studies pass
 * their study settings through (bounded by the pipeline); dynamic studies pass
 * the same clamped transient settings that were written into the model's
 * dynamicLinear step, so the run matches both the step and the UI's frame
 * estimates.
 */
function pipelineSolverSettingsForStudy(study: Study): Record<string, unknown> {
  if (study.type === "modal_analysis") {
    return { ...study.solverSettings, modeCount: modalSettingsForStudy(study).modeCount };
  }
  if (study.type !== "dynamic_structural") return { ...study.solverSettings };
  const settings = dynamicSettingsForStudy(study);
  return {
    ...study.solverSettings,
    startTime: settings.startTime,
    endTime: settings.endTime,
    timeStep: settings.timeStep,
    outputInterval: settings.outputInterval,
    dampingRatio: settings.dampingRatio,
    loadProfile: dynamicLoadProfileForCore(settings.loadProfile)
  };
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
  nodalTemperatures?: ReadonlyMap<string, readonly number[]>
): CoreStudyModel {
  if (!displayModel?.dimensions) throw new Error("OpenFEA Core Local requires display dimensions before generating a Core model.");
  const actualMesh = actualCoreVolumeMeshArtifact(study);
  const material = materialForStudy(study, customMaterials);
  const criticalLayerAxis = inferGlobalCriticalPrintAxis(study, displayModel.faces.map((face) => ({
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
      throw new Error("OpenFEA Core Local requires an actual Core volume mesh with actual_volume_mesh provenance and a connected or explicitly joined assembly.");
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
          "This complex geometry must be meshed into a Core volume mesh before solving (the run flow meshes it in-browser first); no mesh artifact was stored."
        );
      }
      throw new Error(OPENFEA_CORE_MESH_REQUIRED_REASON);
    }
    const mesh = tetMeshForDisplayModel(displayModel, study.meshSettings.preset, LOCAL_STRUCTURED_BLOCK_TET10_NODE_BUDGET);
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
  if (!boundaryConditions.length) throw new Error(study.type === "steady_state_thermal" ? "OpenFEA Core requires a fixed temperature or convection." : "OpenFEA Core requires at least one support.");
  const drivenByImposedMotion = study.constraints.some(
    (constraint) => constraint.type === "prescribed_displacement" && Number(constraint.parameters.value) !== 0
  );
  if (STUDY_TYPES[study.type].usesLoads && study.type !== "steady_state_thermal" && !loads.length && !drivenByImposedMotion) throw new Error("OpenFEA Core requires at least one load.");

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
    throw new Error(`OpenFEA Core Local generated an invalid Core model: ${first?.message ?? "validation failed"}`);
  }

  return {
    model,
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

/** Generate the same Tet10 grid used by the block solver, without requiring a material or boundary setup. */
export function structuredBlockMeshCounts(displayModel: DisplayModel, preset: Study["meshSettings"]["preset"]): Pick<CoreMeshStatistics, "nodes" | "elements"> {
  if (!displayModel.dimensions || !positiveDimensions(displayModel.dimensions) || displayModel.bodyCount !== 1 || isComplexGeometry(displayModel)) {
    throw new Error("Structured meshing requires block-like geometry.");
  }
  const mesh = tetMeshForDisplayModel(displayModel, preset);
  return { nodes: mesh.solverCoordinates.length / 3, elements: mesh.connectivity.length / 10 };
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
  if (study.type === "unsupported") throw new Error("OpenFEA Core browser solve does not support this analysis type.");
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
function structuralLoadCases(study: Study): LoadCase[] {
  return hasLoadCases(study) && study.loadCases?.length
    ? study.loadCases
    : [{ id: "case-default", name: "Default", enabled: true, loadIds: study.loads.map((load) => load.id) }];
}

function hasLoadCases(study: Study): study is Extract<Study, { type: "static_stress" | "dynamic_structural" }> {
  return study.type === "static_stress" || study.type === "dynamic_structural";
}

function structuralLoadCombinations(study: Study): LoadCombination[] {
  return hasLoadCases(study) ? study.loadCombinations ?? [] : [];
}

function coreStepIndexForLoadCase(model: OpenFEAModelJson, caseId: string): number {
  const index = model.steps.findIndex((step) => step.name === `loadCase:${caseId}`);
  if (index < 0) throw new Error(`OpenFEA Core model is missing the step for load case ${caseId}.`);
  return index;
}

/**
 * Solver warnings a user should see with the result. A partial-convergence
 * warning counts only when the residual can matter: a solve that stopped at
 * 1.2e-10 against a 1e-10 target is converged for every engineering purpose.
 * The measured value always stays in the solver diagnostics.
 */
export function solverWarnings(entries: readonly unknown[]): Diagnostic[] {
  const warnings = new Map<string, Diagnostic>();
  const add = (id: string, message: unknown): void => {
    if (typeof message === "string" && message) warnings.set(message, solverWarning(id, message));
  };
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const { id, partialConvergenceWarning, trueRelativeResidual, precisionLimitWarning, linearSolver } = entry as {
      id?: unknown;
      partialConvergenceWarning?: unknown;
      trueRelativeResidual?: unknown;
      precisionLimitWarning?: unknown;
      linearSolver?: { unconstrainedMotionWarning?: unknown; fallbackReason?: unknown };
    };
    const negligible = typeof trueRelativeResidual === "number" && trueRelativeResidual <= SIGNIFICANT_RELATIVE_RESIDUAL;
    // A modal summary already states missing modes in its own warning.
    if (id !== "modal-solve-diagnostics" && !negligible) add("partial-convergence", partialConvergenceWarning);
    add("modal-precision-limit", precisionLimitWarning);
    add("unconstrained-motion", linearSolver?.unconstrainedMotionWarning);
    if (linearSolver?.fallbackReason === "factor-exceeds-memory") {
      add("iterative-solver", "The model is too large for the direct solver in this browser, so an iterative solver was used. Slender parts are less accurate with it.");
    }
  }
  return [...warnings.values()];
}

function solverWarning(id: string, message: string): Diagnostic {
  return { id, severity: "warning", source: "solver", message, suggestedActions: [] };
}

function loadDiagnosticsForCases(coreBuild: CoreStudyModel, ...loadCases: Array<LoadCase | undefined>): Diagnostic[] {
  const loadIds = new Set(loadCases.flatMap((loadCase) => loadCase?.loadIds ?? []));
  return [...loadIds].flatMap((loadId) => coreBuild.diagnosticsByLoadId.get(loadId) ?? []);
}

function runVariantFromCoreResult({ id, name, kind, caseId, combinationId, result, runId, convergenceInputs = [], loadDiagnostics }: {
  id: string;
  name: string;
  kind: "case" | "combination";
  caseId?: string;
  combinationId?: string;
  result: CoreStructuralSolveResult;
  runId: string;
  convergenceInputs?: unknown[];
  loadDiagnostics: readonly Diagnostic[];
}): RunVariantResult {
  const diagnostics = [...solverWarnings([...result.diagnostics, ...convergenceInputs]), ...loadDiagnostics];
  return {
    id,
    name,
    kind,
    ...(caseId ? { caseId } : {}),
    ...(combinationId ? { combinationId } : {}),
    summary: { ...result.summary, ...(diagnostics.length ? { diagnostics } : {}) } as unknown as ResultSummary,
    fields: result.fields.map((field) => ({ ...field, runId, variantId: id })) as unknown as ResultField[]
  };
}

/** Pointwise static envelope; governing arrays index the compact variantIds table. */
export function staticEnvelopeVariant(variants: RunVariantResult[], runId: string): RunVariantResult {
  if (!variants.length) throw new Error("A static envelope requires at least one case or combination.");
  const stressFields = variants.map((variant) => variant.fields.find((field) =>
    field.type === "stress" && field.location === "node" && (field.component === undefined || field.component === "von_mises")
  ));
  const displacementFields = variants.map((variant) => variant.fields.find((field) => field.type === "displacement" && field.location === "node"));
  const stressLength = stressFields[0]?.values.length ?? 0;
  const displacementLength = displacementFields[0]?.values.length ?? 0;
  if (!stressLength || !displacementLength || stressFields.some((field) => field?.values.length !== stressLength) || displacementFields.some((field) => field?.values.length !== displacementLength)) {
    throw new Error("Static envelope fields must share aligned surface stress and displacement arrays.");
  }
  const stress = new Array<number>(stressLength).fill(Number.NEGATIVE_INFINITY);
  const stressGoverning = new Array<number>(stressLength).fill(0);
  for (let variantIndex = 0; variantIndex < stressFields.length; variantIndex += 1) {
    const values = stressFields[variantIndex]!.values;
    for (let node = 0; node < values.length; node += 1) {
      if (values[node]! > stress[node]!) {
        stress[node] = values[node]!;
        stressGoverning[node] = variantIndex;
      }
    }
  }
  const displacement = new Array<number>(displacementLength).fill(0);
  const displacementVectors = new Array<[number, number, number]>(displacementLength).fill([0, 0, 0]);
  const displacementGoverning = new Array<number>(displacementLength).fill(0);
  for (let variantIndex = 0; variantIndex < displacementFields.length; variantIndex += 1) {
    const field = displacementFields[variantIndex]!;
    for (let node = 0; node < field.values.length; node += 1) {
      const vector = field.vectors?.[node] ?? [0, 0, 0];
      const magnitude = Math.hypot(vector[0], vector[1], vector[2]);
      if (magnitude > displacement[node]!) {
        displacement[node] = magnitude;
        displacementVectors[node] = [...vector];
        displacementGoverning[node] = variantIndex;
      }
    }
  }
  const referenceStress = stressFields[0]!;
  const referenceDisplacement = displacementFields[0]!;
  const structuralSummaries = variants.map((variant) => variant.summary).filter((summary): summary is Extract<ResultSummary, { maxStress: number }> => "maxStress" in summary);
  const stressExtent = finiteExtrema(stress) ?? { min: 0, max: 0 };
  const displacementExtent = finiteExtrema(displacement) ?? { min: 0, max: 0 };
  const safetyFactor = finiteExtrema(structuralSummaries, (summary) => {
    const value = summary.safetyFactor;
    return Number.isFinite(value) && value > 0 ? value : Number.NaN;
  })?.min ?? Number.POSITIVE_INFINITY;
  const reactionForce = finiteExtrema(structuralSummaries, (summary) => summary.reactionForce)?.max ?? 0;
  // The surface field is nodally averaged; the reported peak and the safety factor
  // beside it are the unaveraged element values of the governing variant.
  const governing = structuralSummaries.reduce((worst, summary) => summary.maxStress > worst.maxStress ? summary : worst, structuralSummaries[0]!);
  const maxFieldStress = Math.max(stressExtent.max, 0);
  const maxStress = Math.max(maxFieldStress, governing?.maxStress ?? 0);
  const maxDisplacement = Math.max(displacementExtent.max, 0);
  const peakLocations = envelopePeakLocations(referenceStress, stress, maxFieldStress, referenceDisplacement, displacement, maxDisplacement);
  const governingPeak = governing && governing.maxStress >= maxFieldStress ? governing.peakLocations?.stress : undefined;
  return {
    id: "envelope",
    name: "Envelope",
    kind: "envelope",
    summary: {
      maxStress,
      maxStressUnits: referenceStress.units,
      maxDisplacement,
      maxDisplacementUnits: referenceDisplacement.units,
      safetyFactor: Number.isFinite(safetyFactor) ? safetyFactor : 0,
      reactionForce: Math.max(reactionForce, 0),
      reactionForceUnits: structuralSummaries[0]?.reactionForceUnits ?? "N",
      provenance: structuralSummaries[0]?.provenance,
      diagnostics: [...new Map(structuralSummaries.flatMap((summary) => (summary.diagnostics ?? [])
        .filter((diagnostic) => diagnostic.id === "partial-convergence" || diagnostic.id === PRESSURE_AS_TRACTION_DIAGNOSTIC_ID)
        .map((diagnostic) => [diagnostic.message, diagnostic] as const))).values()],
      ...(governingPeak ? { peakLocations: { ...peakLocations.peakLocations, stress: governingPeak } } : peakLocations)
    },
    fields: [
      {
        ...referenceStress,
        id: "envelope-stress-surface",
        runId,
        variantId: "envelope",
        component: "von_mises",
        values: stress,
        min: stressExtent.min,
        max: maxFieldStress
      },
      {
        ...referenceDisplacement,
        id: "envelope-displacement-surface",
        runId,
        variantId: "envelope",
        values: displacement,
        vectors: displacementVectors,
        min: displacementExtent.min,
        max: maxDisplacement
      }
    ],
    governingVariantIndices: {
      variantIds: variants.map((variant) => variant.id),
      stress: stressGoverning,
      displacement: displacementGoverning
    }
  };
}

/** The envelope peaks are maxima of surface-node arrays, so their index is the location. */
function envelopePeakLocations(
  stressField: ResultField,
  stress: number[],
  maxStress: number,
  displacementField: ResultField,
  displacement: number[],
  maxDisplacement: number
): { peakLocations?: NonNullable<Extract<ResultSummary, { maxStress: number }>["peakLocations"]> } {
  const locate = (field: ResultField, values: number[], peak: number) => {
    if (!field.surfaceMeshRef || !(peak > 0)) return undefined;
    const surfaceNodeIndex = values.indexOf(peak);
    return surfaceNodeIndex >= 0 ? { surfaceMeshId: field.surfaceMeshRef, surfaceNodeIndex } : undefined;
  };
  const stressLocation = locate(stressField, stress, maxStress);
  const displacementLocation = locate(displacementField, displacement, maxDisplacement);
  if (!stressLocation && !displacementLocation) return {};
  return {
    peakLocations: {
      ...(stressLocation ? { stress: stressLocation } : {}),
      ...(displacementLocation ? { displacement: displacementLocation } : {})
    }
  };
}

function modalSettingsForStudy(study: Extract<Study, { type: "modal_analysis" }>): ModalSolverSettings {
  const count = Number(study.solverSettings.modeCount);
  return {
    ...study.solverSettings,
    modeCount: Number.isInteger(count) ? Math.min(MAX_MODE_COUNT, Math.max(1, count)) : 6
  };
}

function dynamicSettingsForStudy(study: Study): DynamicSolverSettings {
  const raw = study.solverSettings as Partial<DynamicSolverSettings>;
  const timeStep = finiteOr(raw.timeStep, DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS);
  return {
    backend: "opencae_core_local",
    fidelity: raw.fidelity ?? "standard",
    startTime: finiteOr(raw.startTime, 0),
    endTime: finiteOr(raw.endTime, 0.1),
    timeStep,
    outputInterval: Math.max(finiteOr(raw.outputInterval, DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS), timeStep, MIN_DYNAMIC_OUTPUT_INTERVAL_SECONDS),
    dampingRatio: finiteOr(raw.dampingRatio, 0.02),
    integrationMethod: "newmark_average_acceleration",
    loadProfile: isDynamicLoadProfile(raw.loadProfile) ? raw.loadProfile : "ramp",
    ...(raw.allowFreeMotion === true ? { allowFreeMotion: true } : {})
  };
}

function dynamicLoadProfileForCore(value: DynamicSolverSettings["loadProfile"]): DynamicLoadProfile {
  return value === "quasi_static" ? "quasiStatic" : value;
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
  if (!assignment) throw new Error("OpenFEA Core requires an assigned material.");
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
function perBodyMaterialMeshMismatch(study: Study, model: OpenFEAModelJson): string | undefined {
  if (!hasPerBodyMaterialAssignments(study.materialAssignments)) return undefined;
  const distinct = new Set(study.materialAssignments.map((assignment) => JSON.stringify([
    assignment.materialId,
    Object.entries(assignment.parameters ?? {}).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b))
  ])));
  if (distinct.size <= 1) return undefined;
  if (model.elementBlocks.some((block) => bodyIdFromElementBlockName(block.name) !== undefined)) return undefined;
  return "The mesh was generated before the bodies had their own materials. Generate the mesh again so each body carries its material.";
}

const NODES_PER_ELEMENT: Record<string, number> = { Tet4: 4, Tet10: 10 };

function meshStatisticsForCoreModel(coreModel: CoreStudyModel): CoreMeshStatistics {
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


function tetMeshForDisplayModel(
  displayModel: DisplayModel,
  preset: Study["meshSettings"]["preset"],
  nodeBudget = LOCAL_STRUCTURED_BLOCK_TET10_NODE_BUDGET
): CoreTetMesh {
  const dimensions = displayModel.dimensions;
  if (!dimensions) throw new Error("OpenFEA Core requires display dimensions.");
  const [physicalX, physicalY, physicalZ] = dimensionMeters(dimensions);
  const [cellsX, cellsY, cellsZ] = meshDivisionsForDimensions([physicalX, physicalY, physicalZ], preset, nodeBudget);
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
  const elevatedNodes = ([x, y, z]: [number, number, number]) => (2 * x + 1) * (2 * y + 1) * (2 * z + 1);
  while (elevatedNodes(divisions) > nodeBudget && divisions.some((value) => value > 2)) {
    const scale = Math.cbrt(nodeBudget / elevatedNodes(divisions));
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
