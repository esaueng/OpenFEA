// What keeps a study from being solved, by its type. Apart from the registry,
// so that a program can solve a study without loading the schemas of entries.
import type { BucklingSolverSettings, CustomMaterial, DynamicSolverSettings, HarmonicSolverSettings, ModalSolverSettings, Study, StudyType } from "@openfea/schema";
import { STUDY_TYPES } from "./studyTypes";
import {
  diagnostic,
  missingDiagnostic,
  drivenByImposedMotion,
  dynamicSettingsDiagnostics,
  elasticRestraintDiagnostics,
  harmonicSettingsDiagnostics,
  hasHeatFlowDriver,
  loadCaseDiagnostics,
  loadDiagnostics,
  materialDiagnostics,
  modeCountDiagnostics,
  openingContactDiagnostics,
  supportDiagnostics,
  unsupportedStudyDiagnostic,
  yieldingDiagnostics,
  type StudyDiagnostic,
  type StudyValidationContext
} from "./validation";

type Validate = (study: Study, customMaterials: readonly CustomMaterial[], context: StudyValidationContext) => StudyDiagnostic[];

const VALIDATIONS: Record<StudyType, Validate> = {
  static_stress: validateStaticStressStudy,
  linear_buckling: validateBucklingStudy,
  harmonic_response: validateHarmonicStudy,
  dynamic_structural: validateDynamicStructuralStudy,
  modal_analysis: validateModalStudy,
  steady_state_thermal: validateSteadyStateThermalStudy,
  unsupported: (study) => [unsupportedStudyDiagnostic(study)]
};

/** Everything that keeps `study` from being solved. Only the study's own definition can clear it. */
export function validateStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const validate = Object.hasOwn(VALIDATIONS, study.type) ? VALIDATIONS[study.type] : undefined;
  return validate ? validate(study, customMaterials, context) : [unsupportedStudyDiagnostic(study)];
}

export function validateStaticStressStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const rules = STUDY_TYPES.static_stress;
  return [
    ...materialDiagnostics(study, rules, customMaterials, context),
    ...(study.constraints.length ? [] : [missingDiagnostic("support", "validation-support", "Choose where the part is held fixed.")]),
    ...supportDiagnostics(study, rules),
    ...elasticRestraintDiagnostics(study),
    ...(study.loads.length || drivenByImposedMotion(study) ? [] : [missingDiagnostic("load", "validation-load", "Choose where a force, a pressure or a weight acts.")]),
    ...loadCaseDiagnostics(study, rules),
    ...loadDiagnostics(study, rules),
    ...yieldingDiagnostics(study)
  ];
}

export function validateDynamicStructuralStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const rules = STUDY_TYPES.dynamic_structural;
  const settings = study.solverSettings as DynamicSolverSettings;
  return [
    ...materialDiagnostics(study, rules, customMaterials, context),
    ...loadDiagnostics(study, rules),
    ...(study.loads.length ? [] : [missingDiagnostic("load", "validation-load", "Choose where a force, a pressure or a weight acts.")]),
    ...loadCaseDiagnostics(study, rules),
    ...(study.constraints.length ? [] : [missingDiagnostic("support", "validation-dynamic-support", "Add at least one support for a load over time.")]),
    ...supportDiagnostics(study, rules),
    ...elasticRestraintDiagnostics(study),
    ...openingContactDiagnostics(study, rules),
    ...dynamicSettingsDiagnostics(settings)
  ];
}

export function validateModalStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const rules = STUDY_TYPES.modal_analysis;
  return [
    ...materialDiagnostics(study, rules, customMaterials, context),
    ...(study.constraints.length ? [] : [missingDiagnostic("support", "validation-modal-support", "Add at least one support for a vibration study.")]),
    ...supportDiagnostics(study, rules),
    ...elasticRestraintDiagnostics(study),
    ...openingContactDiagnostics(study, rules),
    ...modeCountDiagnostics((study.solverSettings as ModalSolverSettings).modeCount, "validation-modal-mode-count")
  ];
}

export function validateBucklingStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const rules = STUDY_TYPES.linear_buckling;
  return [
    ...materialDiagnostics(study, rules, customMaterials, context),
    ...(study.constraints.length ? [] : [missingDiagnostic("support", "validation-support", "Choose where the part is held fixed.")]),
    ...supportDiagnostics(study, rules),
    ...elasticRestraintDiagnostics(study),
    ...(study.loads.length || drivenByImposedMotion(study) ? [] : [missingDiagnostic("load", "validation-load", "Choose the load that could buckle the part.")]),
    ...loadDiagnostics(study, rules),
    ...openingContactDiagnostics(study, rules),
    ...modeCountDiagnostics((study.solverSettings as BucklingSolverSettings).modeCount, "validation-buckling-mode-count")
  ];
}

export function validateHarmonicStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const rules = STUDY_TYPES.harmonic_response;
  return [
    ...materialDiagnostics(study, rules, customMaterials, context),
    ...(study.constraints.length ? [] : [missingDiagnostic("support", "validation-support", "Choose where the part is held fixed.")]),
    ...supportDiagnostics(study, rules),
    ...elasticRestraintDiagnostics(study),
    // A steady imposed displacement has no frequency.
    ...(drivenByImposedMotion(study) ? [diagnostic("supports", "validation-harmonic-imposed-motion", "A frequency response study cannot move a support by a set distance. Set the distance to zero or remove the support.")] : []),
    ...(study.loads.length ? [] : [missingDiagnostic("load", "validation-load", "Choose the load that repeats, such as an unbalanced motor or a shaking force.")]),
    ...loadDiagnostics(study, rules),
    ...openingContactDiagnostics(study, rules),
    ...harmonicSettingsDiagnostics(study.solverSettings as HarmonicSolverSettings)
  ];
}

export function validateSteadyStateThermalStudy(study: Study, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): StudyDiagnostic[] {
  const rules = STUDY_TYPES.steady_state_thermal;
  // Without a prescribed temperature the conduction system is singular: every
  // solution shifted by a constant is equally valid.
  const held = study.constraints.some((constraint) => constraint.type === "prescribed_temperature" || constraint.type === "convection");
  return [
    ...materialDiagnostics(study, rules, customMaterials, context),
    ...(held ? [] : [missingDiagnostic("support", "validation-thermal-support", "Fix the temperature of at least one face, or let one exchange heat by convection.")]),
    ...supportDiagnostics(study, rules),
    ...(hasHeatFlowDriver(study) ? [] : [missingDiagnostic("load", "validation-thermal-load", "Add a heat load, or two different temperatures so heat flows between them.")]),
    ...loadDiagnostics(study, rules)
  ];
}
