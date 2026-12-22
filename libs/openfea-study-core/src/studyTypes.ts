import type { CustomMaterial, DynamicSolverSettings, GeometryReference, ModalSolverSettings, NamedSelection, ResultFieldType, Study, StudyType, SupportedStudyType } from "@openfea/schema";
import type { Physics } from "./boundaryDefinition";
import { STUDY_STEPS, type StudyStep } from "./studySteps";
import { STUDY_TYPE_LABELS } from "./studyTypeLabels";
import {
  diagnostic,
  drivenByImposedMotion,
  dynamicSettingsDiagnostics,
  elasticRestraintDiagnostics,
  hasHeatFlowDriver,
  loadCaseDiagnostics,
  loadDiagnostics,
  materialDiagnostics,
  meshDiagnostics,
  supportDiagnostics,
  unsupportedStudyDiagnostic,
  type StudyDiagnostic,
  type StudyEntryRules,
  type StudyValidationContext
} from "./validation";

/** The words a study type uses for its supports and loads. */
export interface StudyTerms {
  support: string;
  supports: string;
  load: string;
  loads: string;
  /** Headings of the two setup steps. */
  supportsTitle: string;
  loadsTitle: string;
}

type StudyOf<K extends StudyType> = Extract<Study, { type: K }>;
type Validate = (study: Study, customMaterials: readonly CustomMaterial[], context: StudyValidationContext) => StudyDiagnostic[];

/**
 * Everything the app knows about an analysis type except how to solve it. No
 * solver and no React is imported here, so the interface can use the whole
 * registry without loading either.
 */
export interface StudyTypeDefinition<K extends StudyType> extends StudyEntryRules {
  type: K;
  label: string;
  fullLabel: string;
  description: string;
  physics: Physics | null;
  steps: readonly StudyStep[];
  usesLoads: boolean;
  usesLoadCases: boolean;
  usesLoadCombinations: boolean;
  terms: StudyTerms;
  /** Fields its results can hold; the first is shown when a run finishes. */
  resultFields: readonly ResultFieldType[];
  defaultSettings: () => StudyOf<K>["solverSettings"];
  validate: Validate;
  /** Names the numerical method. The run's provenance stays the record of what actually ran. */
  solver: { method: string; label: string } | null;
}

const STRUCTURAL_TERMS: StudyTerms = { support: "support", supports: "supports", load: "load", loads: "loads", supportsTitle: "Supports", loadsTitle: "Loads" };
const THERMAL_TERMS: StudyTerms = { support: "fixed temperature", supports: "fixed temperatures", load: "heat load", loads: "heat loads", supportsTitle: "Temperatures", loadsTitle: "Heat loads" };

const STRUCTURAL_LOADS = ["force", "pressure", "surface_traction", "volume_force", "remote_force", "gravity"] as const;

export const STUDY_TYPES: { [K in StudyType]: StudyTypeDefinition<K> } = {
  static_stress: {
    type: "static_stress",
    ...STUDY_TYPE_LABELS.static_stress,
    studyPhrase: "a static study",
    physics: "structural",
    steps: STUDY_STEPS,
    usesLoads: true,
    usesLoadCases: true,
    usesLoadCombinations: true,
    constraintTypes: ["fixed", "prescribed_displacement", "symmetry", "elastic_support"],
    loadTypes: [...STRUCTURAL_LOADS, "bolt_preload"],
    requiredMaterialProperties: ["youngsModulus", "poissonRatio", "yieldStrength"],
    terms: STRUCTURAL_TERMS,
    resultFields: ["stress", "displacement", "safety_factor"],
    defaultSettings: () => ({ analysisType: "linear_static", smallDisplacement: true }),
    validate: validateStaticStressStudy,
    solver: { method: "sparse_static", label: "Sparse linear static" }
  },
  dynamic_structural: {
    type: "dynamic_structural",
    ...STUDY_TYPE_LABELS.dynamic_structural,
    studyPhrase: "a dynamic study",
    physics: "structural",
    steps: STUDY_STEPS,
    usesLoads: true,
    usesLoadCases: true,
    usesLoadCombinations: false,
    constraintTypes: ["fixed", "prescribed_displacement", "symmetry", "elastic_support"],
    loadTypes: STRUCTURAL_LOADS,
    requiredMaterialProperties: ["youngsModulus", "poissonRatio", "density", "yieldStrength"],
    terms: STRUCTURAL_TERMS,
    resultFields: ["stress", "displacement", "safety_factor", "velocity", "acceleration"],
    defaultSettings: () => ({
      startTime: 0,
      endTime: 0.1,
      timeStep: 0.005,
      outputInterval: 0.005,
      dampingRatio: 0.02,
      integrationMethod: "newmark_average_acceleration",
      loadProfile: "ramp"
    }),
    validate: validateDynamicStructuralStudy,
    solver: { method: "mdof_dynamic", label: "Newmark time integration" }
  },
  modal_analysis: {
    type: "modal_analysis",
    ...STUDY_TYPE_LABELS.modal_analysis,
    studyPhrase: "a modal study",
    physics: "structural",
    steps: STUDY_STEPS.filter((step) => step !== "loads"),
    // Frequencies depend on stiffness and mass alone. Loads kept from another
    // study type stay in the file and are ignored.
    usesLoads: false,
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: ["fixed", "symmetry", "elastic_support"],
    carriedConstraintTypes: ["prescribed_displacement"],
    loadTypes: [],
    requiredMaterialProperties: ["youngsModulus", "poissonRatio", "density"],
    terms: STRUCTURAL_TERMS,
    resultFields: ["mode_shape"],
    defaultSettings: () => ({ modeCount: 6 }),
    validate: validateModalStudy,
    solver: { method: "block_shift_invert_modal", label: "Shift-invert eigenvalue" }
  },
  steady_state_thermal: {
    type: "steady_state_thermal",
    ...STUDY_TYPE_LABELS.steady_state_thermal,
    studyPhrase: "a thermal study",
    physics: "thermal",
    steps: STUDY_STEPS,
    usesLoads: true,
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: ["prescribed_temperature"],
    loadTypes: ["heat_flux", "heat_generation"],
    requiredMaterialProperties: ["thermalConductivity"],
    terms: THERMAL_TERMS,
    resultFields: ["temperature", "heat_flux"],
    defaultSettings: () => ({ backend: "auto", fidelity: "standard" }),
    validate: validateSteadyStateThermalStudy,
    solver: { method: "sparse_steady_thermal", label: "Sparse steady conduction" }
  },
  unsupported: {
    type: "unsupported",
    ...STUDY_TYPE_LABELS.unsupported,
    studyPhrase: "this study",
    physics: null,
    steps: STUDY_STEPS,
    usesLoads: true,
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: [],
    loadTypes: [],
    requiredMaterialProperties: [],
    terms: STRUCTURAL_TERMS,
    resultFields: [],
    defaultSettings: () => ({}),
    validate: (study) => [unsupportedStudyDiagnostic(study)],
    solver: null
  }
};

/** The definition of a study's type, widened for callers that hold any study. */
export function studyTypeDefinition(study: Pick<Study, "type">): StudyTypeDefinition<StudyType> {
  return STUDY_TYPES[study.type] as unknown as StudyTypeDefinition<StudyType>;
}

export function isStructuralStudyType(type: StudyType): boolean {
  return STUDY_TYPES[type].physics === "structural";
}

/** Everything that keeps `study` from being solved. Only the study's own definition can clear it. */
export function validateStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const definition = Object.hasOwn(STUDY_TYPES, study.type) ? studyTypeDefinition(study) : undefined;
  return definition ? definition.validate(study, customMaterials, context) : [unsupportedStudyDiagnostic(study)];
}

export function validateStaticStressStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const rules = STUDY_TYPES.static_stress;
  return [
    ...materialDiagnostics(study, rules, customMaterials, context),
    ...(study.constraints.length ? [] : [diagnostic("supports", "validation-support", "Choose where the part is held fixed.")]),
    ...supportDiagnostics(study, rules),
    ...elasticRestraintDiagnostics(study),
    ...(study.loads.length || drivenByImposedMotion(study) ? [] : [diagnostic("loads", "validation-load", "Choose where force, pressure, or payload weight is applied.")]),
    ...loadCaseDiagnostics(study, rules.usesLoadCombinations),
    ...loadDiagnostics(study, rules),
    ...meshDiagnostics(study)
  ];
}

export function validateDynamicStructuralStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const rules = STUDY_TYPES.dynamic_structural;
  const settings = study.solverSettings as DynamicSolverSettings;
  return [
    ...materialDiagnostics(study, rules, customMaterials, context),
    ...loadDiagnostics(study, rules),
    ...(study.loads.length ? [] : [diagnostic("loads", "validation-load", "Choose where force, pressure, or payload weight is applied.")]),
    ...loadCaseDiagnostics(study, rules.usesLoadCombinations),
    ...meshDiagnostics(study),
    ...(study.constraints.length || settings.allowFreeMotion === true ? [] : [diagnostic("supports", "validation-dynamic-support", "Add at least one support or enable free motion for the dynamic run.")]),
    ...supportDiagnostics(study, rules),
    ...elasticRestraintDiagnostics(study),
    ...dynamicSettingsDiagnostics(settings)
  ];
}

export function validateModalStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const rules = STUDY_TYPES.modal_analysis;
  const { modeCount } = study.solverSettings as ModalSolverSettings;
  return [
    ...materialDiagnostics(study, rules, customMaterials, context),
    ...(study.constraints.length ? [] : [diagnostic("supports", "validation-modal-support", "Add at least one support for modal analysis.")]),
    ...supportDiagnostics(study, rules),
    ...elasticRestraintDiagnostics(study),
    ...meshDiagnostics(study),
    ...(Number.isInteger(modeCount) && modeCount >= 1 && modeCount <= 10 ? [] : [diagnostic("run", "validation-modal-mode-count", "Modal mode count must be from 1 through 10.")])
  ];
}

export function validateSteadyStateThermalStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const rules = STUDY_TYPES.steady_state_thermal;
  // Without a prescribed temperature the conduction system is singular: every
  // solution shifted by a constant is equally valid.
  const held = study.constraints.some((constraint) => constraint.type === "prescribed_temperature");
  return [
    ...materialDiagnostics(study, rules, customMaterials, context),
    ...(held ? [] : [diagnostic("supports", "validation-thermal-support", "Prescribe at least one boundary temperature.")]),
    ...supportDiagnostics(study, rules),
    ...(hasHeatFlowDriver(study) ? [] : [diagnostic("loads", "validation-thermal-load", "Add a heat load, or fix two faces at different temperatures so heat flows between them.")]),
    ...loadDiagnostics(study, rules),
    ...meshDiagnostics(study)
  ];
}

export interface NewStudy {
  id: string;
  projectId: string;
  name?: string;
  geometryScope?: GeometryReference[];
  namedSelections?: NamedSelection[];
}

/** An empty study of `type` with its default solver settings. */
export function createStudy<K extends SupportedStudyType>(type: K, { id, projectId, name, geometryScope = [], namedSelections = [] }: NewStudy): StudyOf<K> {
  const definition = STUDY_TYPES[type];
  return {
    id,
    projectId,
    name: name ?? definition.fullLabel,
    type,
    geometryScope,
    materialAssignments: [],
    namedSelections,
    contacts: [],
    constraints: [],
    loads: [],
    ...(definition.usesLoadCases ? { loadCases: [{ id: "case-default", name: "Default", enabled: true, loadIds: [] }], loadCombinations: [] } : {}),
    meshSettings: { preset: "medium", status: "not_started" },
    solverSettings: definition.defaultSettings(),
    validation: [],
    runs: []
  } as unknown as StudyOf<K>;
}
