import { MAX_MODE_COUNT, type Constraint, type CustomMaterial, type Diagnostic, type DynamicSolverSettings, type HarmonicSolverSettings, type Load, type Material, type Study, type SupportedConstraintType, type SupportedLoadType } from "@openfea/schema";
import { bodyLabelForId, hasPerBodyMaterialAssignments, manufacturingProcessCompatibilityError, materialAssignmentForBody, resolveMaterial } from "@openfea/materials";
import { boundaryEntryName, parameterProblems, type BoundaryDefinition } from "./boundaryDefinition";
import { missingQuantity, selectionRefsFor } from "./boundaryEntries";
import { CONSTRAINT_DEFINITIONS } from "./constraintTypes";
import { loadColumns } from "./loadColumns";
import { LOAD_DEFINITIONS } from "./loadTypes";
import { openingContacts, yields } from "./solverSettings";
import type { StudyStep } from "./studySteps";
import { MATERIAL_PROPERTIES, missingMaterialProperties, type MaterialProperty } from "./materialProperties";

export const MAX_DYNAMIC_INTEGRATION_STEPS = 2_000_000;

/** Facts about the loaded geometry that the study alone does not record. */
export interface StudyValidationContext {
  /** Body ids of a multi-body model (STEP preview bodies are `step-object-<n>`), when known. */
  bodyIds?: readonly string[];
}

/** What a study type accepts; the shared checks below read it instead of naming types. */
export interface StudyEntryRules {
  /** The study's name inside a sentence: "a thermal study". */
  studyPhrase: string;
  constraintTypes: readonly SupportedConstraintType[];
  /** Kept when another study type is switched to this one: still applied, not offered for new supports. */
  carriedConstraintTypes?: readonly SupportedConstraintType[];
  loadTypes: readonly SupportedLoadType[];
  requiredMaterialProperties: readonly MaterialProperty[];
}

/** A problem that keeps a study from running, and the workflow step that resolves it. */
export interface StudyDiagnostic extends Diagnostic {
  step: StudyStep;
  /** The support or load with the problem; absent when the problem is not in one entry. */
  entryId?: string;
  /** The load case with the problem. */
  caseId?: string;
  /** What has not been given yet. Absent for something that is wrong. */
  missing?: StudyGap;
}

/** What a study needs. The size and the face are those of the entry the diagnostic names, and the loads those of its load case. */
export type StudyGap = "material" | "support" | "load" | "size" | "face" | "case_loads";

export function diagnostic(step: StudyStep, id: string, message: string, entryId?: string): StudyDiagnostic {
  return { id, severity: "warning", source: "validation", message, suggestedActions: [], step, ...(entryId ? { entryId } : {}) };
}

export function unsupportedStudyDiagnostic(study: { type: string; unsupportedType?: string }): StudyDiagnostic {
  const type = study.unsupportedType ?? study.type;
  return diagnostic("model", "validation-unsupported-study", `This study was made by a newer version of OpenFEA (${type}). It is kept and saved, but cannot be solved here.`);
}

const STEP_OF_GROUP = { material: "material", support: "supports", load: "loads" } as const;

export function missingDiagnostic(missing: keyof typeof STEP_OF_GROUP, id: string, message: string): StudyDiagnostic {
  return { ...diagnostic(STEP_OF_GROUP[missing], id, message), missing };
}

function unsupportedEntryDiagnostic(group: "support" | "load", entry: Constraint | Load): StudyDiagnostic {
  const type = entry.unsupportedType ? ` (${entry.unsupportedType})` : "";
  const noun = group === "support" ? "Support" : "Load";
  return diagnostic(STEP_OF_GROUP[group], `validation-${group}-unsupported-${entry.id}`, `${noun} ${boundaryEntryName(entry)} was made by a newer version of OpenFEA${type}. Remove it, or solve this study in that version.`, entry.id);
}

export function materialDiagnostics(study: Study, rules: StudyEntryRules, customMaterials: readonly CustomMaterial[], context: StudyValidationContext): StudyDiagnostic[] {
  if (study.materialAssignments.length === 0) return [missingDiagnostic("material", "validation-material", "Choose what the part is made of.")];
  return [
    ...materialProcessDiagnostics(study, rules, customMaterials),
    ...bodyMaterialDiagnostics(study, context)
  ];
}

export function supportDiagnostics(study: Study, rules: StudyEntryRules): StudyDiagnostic[] {
  const accepted: readonly string[] = [...rules.constraintTypes, ...(rules.carriedConstraintTypes ?? [])];
  return study.constraints.flatMap((constraint) => {
    if (constraint.type === "unsupported") return [unsupportedEntryDiagnostic("support", constraint)];
    return entryDiagnostics("support", constraint, CONSTRAINT_DEFINITIONS[constraint.type], accepted.includes(constraint.type), study, rules);
  });
}

export function loadDiagnostics(study: Study, rules: StudyEntryRules): StudyDiagnostic[] {
  const accepted: readonly string[] = rules.loadTypes;
  return study.loads.flatMap((load) => {
    if (load.type === "unsupported") return [unsupportedEntryDiagnostic("load", load)];
    const diagnostics = entryDiagnostics("load", load, LOAD_DEFINITIONS[load.type], accepted.includes(load.type), study, rules);
    const opposingFace = load.parameters.secondarySelectionRef;
    if (load.type !== "bolt_preload" || !accepted.includes(load.type) || typeof opposingFace !== "string" || !opposingFace) return diagnostics;
    const selection = study.namedSelections.find((item) => item.id === opposingFace);
    if (selection?.entityType === "face" && !selectionRefsFor(load).includes(opposingFace)) return diagnostics;
    const problem = LOAD_DEFINITIONS.bolt_preload.problems.secondarySelectionRef!;
    return [...diagnostics, diagnostic("loads", `validation-load-${problem.id}-${load.id}`, problem.message(boundaryEntryName(load)), load.id)];
  });
}

function entryDiagnostics(group: "support" | "load", entry: Constraint | Load, definition: BoundaryDefinition, accepted: boolean, study: Study, rules: StudyEntryRules): StudyDiagnostic[] {
  const name = boundaryEntryName(entry);
  const noun = group === "support" ? "Support" : "Load";
  if (!accepted) {
    return [definition.restriction
      ? diagnostic(STEP_OF_GROUP[group], `validation-${group}-${definition.restriction.id}-${entry.id}`, definition.restriction.message(name), entry.id)
      : diagnostic(STEP_OF_GROUP[group], `validation-${group}-type-${entry.id}`, `${noun} ${name} (${definition.label.toLowerCase()}) does not apply to ${rules.studyPhrase}. Remove it.`, entry.id)];
  }
  const diagnostics: StudyDiagnostic[] = [];
  const refs = selectionRefsFor(entry);
  const missing = refs.some((ref) => study.namedSelections.find((item) => item.id === ref)?.entityType !== definition.selection);
  if (missing || !refs.length) {
    diagnostics.push(diagnostic(STEP_OF_GROUP[group], `validation-${group}-selection-${entry.id}`, `${noun} ${name} must reference a ${definition.selection} selection.`, entry.id));
  }
  for (const problem of parameterProblems(definition, entry.parameters)) {
    const isAbsent = entry.parameters[problem.key] === undefined;
    const quantity = isAbsent ? definition.quantities.find(({ key }) => key === problem.key) : undefined;
    const lacksFace = isAbsent && problem.key === "secondarySelectionRef";
    const lacks = lacksFace ? "opposing face" : quantity?.label.toLowerCase();
    diagnostics.push({
      ...diagnostic(STEP_OF_GROUP[group], `validation-${group}-${problem.id}-${entry.id}`, lacks ? `${noun} ${name} has no ${lacks} yet.` : problem.message(name), entry.id),
      ...(quantity && missingQuantity(entry) ? { missing: "size" as const } : lacksFace ? { missing: "face" as const } : {})
    });
  }
  return diagnostics;
}

/**
 * A study held only by elastic supports (plan 036 R1.5) needs one with both
 * normal and tangential stiffness: a normal-only or tangential-only foundation
 * on its own leaves rigid-body motion free.
 */
export function elasticRestraintDiagnostics(study: Study): StudyDiagnostic[] {
  const elastic = study.constraints.filter((constraint) => constraint.type === "elastic_support");
  if (!elastic.length || elastic.length < study.constraints.length || elastic.some(missingQuantity)) return [];
  const holdsAllDirections = elastic.some((constraint) => Number(constraint.parameters.normalStiffness) > 0 && Number(constraint.parameters.tangentialStiffness) > 0);
  return holdsAllDirections
    ? []
    : [diagnostic("supports", "validation-elastic-support-rigid-body", "An elastic support with only normal or only tangential stiffness cannot hold the part on its own. Give one elastic support both stiffnesses, or add a fixed support.")];
}

/** A nonzero imposed displacement stresses the part by itself, so the study needs no applied load. */
export function drivenByImposedMotion(study: Study): boolean {
  return study.constraints.some((constraint) => constraint.type === "prescribed_displacement" && !missingQuantity(constraint) && Number(constraint.parameters.value) !== 0);
}

/**
 * Heat flows with a heat load, or between two different temperatures of held
 * faces or surrounding fluids. One temperature alone gives a part at that
 * temperature everywhere.
 */
export function hasHeatFlowDriver(study: Study): boolean {
  if (study.loads.length || study.constraints.some(missingQuantity)) return true;
  const temperatures = study.constraints.flatMap(({ type, parameters }) =>
    type === "prescribed_temperature" ? [Number(parameters.value)] : type === "convection" ? [Number(parameters.ambientTemperature)] : []);
  return new Set(temperatures.filter(Number.isFinite)).size > 1;
}

export function modeCountDiagnostics(modeCount: unknown, id: string, subject: string): StudyDiagnostic[] {
  return Number.isInteger(modeCount) && Number(modeCount) >= 1 && Number(modeCount) <= MAX_MODE_COUNT
    ? []
    : [diagnostic("run", id, `${subject} mode count must be from 1 through ${MAX_MODE_COUNT}.`)];
}

export function harmonicSettingsDiagnostics(settings: HarmonicSolverSettings): StudyDiagnostic[] {
  const { minimumFrequency, maximumFrequency, dampingRatio } = settings;
  return [
    ...(minimumFrequency >= 0 && maximumFrequency > minimumFrequency
      ? []
      : [diagnostic("run", "validation-harmonic-range", "The highest frequency must be above the lowest, and neither can be negative.")]),
    // Without damping the response at a resonance is infinite.
    ...(dampingRatio > 0 && dampingRatio < 1 ? [] : [diagnostic("run", "validation-harmonic-damping", "The damping ratio must be above 0 and below 1.")])
  ];
}

/** Only a static solve can follow contact as it opens and slides; the others need faces that stay together. */
export function openingContactDiagnostics(study: Study, rules: StudyEntryRules): StudyDiagnostic[] {
  const faceName = (ref: string) => study.namedSelections.find((selection) => selection.id === ref)?.name ?? ref;
  return openingContacts(study).map((connection) => diagnostic(
    "connections",
    `validation-contact-separation-${connection.id}`,
    `The contact between ${faceName(connection.source)} and ${faceName(connection.target)} may open, which ${rules.studyPhrase} cannot follow. Turn off “Can open” for it, or tie the faces.`
  ));
}

/** Linear tetrahedra lock when a material flows, so the solver refuses them. */
export function yieldingDiagnostics(study: Study): StudyDiagnostic[] {
  const elementOrder = Number(study.meshSettings.summary?.density?.elementOrder);
  return yields(study) && elementOrder === 1
    ? [diagnostic("run", "validation-yielding-linear-elements", "Yielding needs quadratic elements, and this mesh has linear ones. Generate the mesh again, with a coarser size if it falls back to linear elements, or turn off “Material can yield”.")]
    : [];
}

export function dynamicSettingsDiagnostics(settings: DynamicSolverSettings): StudyDiagnostic[] {
  const diagnostics: StudyDiagnostic[] = [];
  if (!(settings.endTime > settings.startTime)) {
    diagnostics.push(diagnostic("run", "validation-dynamic-end-time", "Dynamic end time must be greater than start time."));
  }
  if (!(settings.timeStep > 0)) {
    diagnostics.push(diagnostic("run", "validation-dynamic-time-step", "Dynamic time step must be greater than zero."));
  } else if (settings.endTime > settings.startTime && (settings.endTime - settings.startTime) / settings.timeStep > MAX_DYNAMIC_INTEGRATION_STEPS) {
    diagnostics.push(diagnostic("run", "validation-dynamic-step-count", `Dynamic run would need more than ${MAX_DYNAMIC_INTEGRATION_STEPS.toLocaleString("en-US")} integration steps. Increase the time step or shorten the time range.`));
  }
  if (!(settings.outputInterval > 0 && settings.outputInterval >= settings.timeStep)) {
    diagnostics.push(diagnostic("run", "validation-dynamic-output-interval", "Dynamic output interval must be greater than zero and no smaller than the time step."));
  }
  if (!(settings.dampingRatio >= 0)) {
    diagnostics.push(diagnostic("run", "validation-dynamic-damping", "Dynamic damping ratio cannot be negative."));
  }
  return diagnostics;
}

/** Load-case and combination bookkeeping for the study types that use them. */
export function loadCaseDiagnostics(study: Study, { usesLoadCombinations, studyPhrase }: { usesLoadCombinations: boolean; studyPhrase: string }): StudyDiagnostic[] {
  const loadCases = study.loadCases;
  if (loadCases === undefined) return []; // Legacy in-memory studies behave as one synthesized Default case.
  if (!loadCases.length) return [diagnostic("loads", "validation-load-case-required", "Add at least one load case.")];
  const diagnostics: StudyDiagnostic[] = [];
  const caseIds = new Set<string>();
  const assignmentCounts = new Map(study.loads.map((load) => [load.id, 0]));
  const nameOf = (loadId: string) => boundaryEntryName(study.loads.find(({ id }) => id === loadId)!);
  for (const loadCase of loadCases) {
    if (caseIds.has(loadCase.id)) diagnostics.push(diagnostic("loads", `validation-load-case-duplicate-${loadCase.id}`, `Load case ID ${loadCase.id} is duplicated.`));
    caseIds.add(loadCase.id);
    for (const loadId of loadCase.loadIds) {
      const count = assignmentCounts.get(loadId);
      if (count === undefined) {
        diagnostics.push(diagnostic("loads", `validation-load-case-unknown-load-${loadCase.id}-${loadId}`, `Load case ${loadCase.name} references unknown load ${loadId}.`));
      } else {
        assignmentCounts.set(loadId, count + 1);
      }
    }
  }
  for (const [loadId, count] of assignmentCounts) {
    if (count === 0) diagnostics.push(diagnostic("loads", `validation-load-case-unassigned-${loadId}`, `Load ${nameOf(loadId)} must belong to exactly one load case.`));
    if (count > 1) diagnostics.push(diagnostic("loads", `validation-load-case-repeated-${loadId}`, `Load ${nameOf(loadId)} belongs to more than one load case.`));
  }
  const combinations = study.loadCombinations ?? [];
  if (!usesLoadCombinations && combinations.length) {
    return [...diagnostics, ...combinations.map(({ id, name }) => diagnostic("loads", `validation-dynamic-combinations-${id}`, `Load case ${name} has a load with a factor, or one that another load case has too, which ${studyPhrase} cannot solve.`))];
  }
  // An enabled case with no loads still solves, and its numerical-noise result
  // was reported as a verdict ("Unlikely to yield, safety factor 2.8e12"). Only
  // flag it once the study has loads, so a fresh Default case is not double-reported.
  if (study.loads.length > 0) {
    const enabled = loadColumns(study).filter((column) => column.enabled);
    if (!enabled.length) diagnostics.push(diagnostic("loads", "validation-load-case-enabled", "Switch on a load case that has loads."));
    diagnostics.push(...enabled.filter(({ factors }) => !factors.size).map(({ id, name }): StudyDiagnostic => ({
      ...diagnostic("loads", `validation-load-case-empty-${id}`, `${name} has no loads. Add one or switch it off.`),
      caseId: id,
      missing: "case_loads"
    })));
  }
  for (const combination of combinations) {
    for (const factor of combination.factors) {
      if (!caseIds.has(factor.caseId)) {
        diagnostics.push(diagnostic("loads", `validation-combination-case-${combination.id}-${factor.caseId}`, `Load case ${combination.name} is made of a load case that does not exist (${factor.caseId}).`));
      }
      if (!Number.isFinite(factor.factor)) {
        diagnostics.push(diagnostic("loads", `validation-combination-factor-${combination.id}-${factor.caseId}`, `Load case ${combination.name} has a factor that is not a number.`));
      }
    }
  }
  return [...diagnostics, ...reversedOneWayLoads(study).map(({ columnId, loadId, message }) => diagnostic("loads", `validation-load-case-one-way-${columnId}-${loadId}`, message))];
}

/** Loads that act one way only and that an enabled load case multiplies by a negative factor: a bearing would pull on its hole, a bolt push its faces apart. */
export function reversedOneWayLoads(study: Pick<Study, "loads" | "loadCases" | "loadCombinations">): Array<{ columnId: string; loadId: string; message: string }> {
  const oneWay = study.loads.filter(({ type }) => type === "bearing_load" || type === "bolt_preload");
  return !oneWay.length ? [] : loadColumns(study).filter(({ enabled }) => enabled).flatMap((column) => oneWay.filter(({ id }) => column.factors.get(id)! < 0).map((load) => ({
    columnId: column.id,
    loadId: load.id,
    message: load.type === "bearing_load"
      ? `Load case ${column.name} multiplies bearing load ${boundaryEntryName(load)} by a negative factor, but it can only push. Use a positive factor, or add a bearing load in the other direction.`
      : `Load case ${column.name} multiplies bolt preload ${boundaryEntryName(load)} by a negative factor, but it can only clamp. Use a positive factor.`
  })));
}

/**
 * Per-body materials (plan 036 R1.3): once any assignment names a body, every
 * known body needs its own assignment or a whole-model default to fall back on.
 */
function bodyMaterialDiagnostics(study: Study, context: StudyValidationContext): StudyDiagnostic[] {
  if (!hasPerBodyMaterialAssignments(study.materialAssignments)) return [];
  return (context.bodyIds ?? [])
    .filter((bodyId) => !materialAssignmentForBody(study.materialAssignments, bodyId))
    .map((bodyId) => missingDiagnostic("material", `validation-material-body-${bodyId}`, `Choose what ${bodyLabelForId(bodyId)} is made of.`));
}

function materialProcessDiagnostics(study: Study, rules: StudyEntryRules, customMaterials: readonly CustomMaterial[]): StudyDiagnostic[] {
  return study.materialAssignments.flatMap((assignment) => {
    let material: Material;
    try {
      material = resolveMaterial(assignment.materialId, customMaterials);
    } catch (error) {
      return [diagnostic(
        "material",
        `validation-material-resolution-${assignment.id}`,
        error instanceof Error ? error.message : `Unknown material "${assignment.materialId}".`
      )];
    }
    const missing = (properties: readonly MaterialProperty[], user: string) => missingMaterialProperties(material, properties).map((property) => diagnostic(
      "material",
      `validation-material-property-${assignment.id}-${property}`,
      `${material.name} has no ${MATERIAL_PROPERTIES[property].label.toLowerCase()}, which ${user} needs. Add it to the material or choose another.`
    ));
    const demanding = [...new Set(study.loads.map((load) => LOAD_DEFINITIONS[load.type]))].filter((definition) => definition.requiredMaterialProperties);
    const diagnostics = [
      ...missing(rules.requiredMaterialProperties, rules.studyPhrase),
      ...demanding.flatMap((definition) => missing(definition.requiredMaterialProperties!, `a ${definition.noun} load`))
    ];
    const processId = assignment.parameters?.manufacturingProcessId;
    if (processId === undefined) return diagnostics;
    const error = manufacturingProcessCompatibilityError(assignment.materialId, processId, customMaterials);
    return error ? [...diagnostics, diagnostic("material", `validation-material-process-${assignment.id}`, error)] : diagnostics;
  });
}
