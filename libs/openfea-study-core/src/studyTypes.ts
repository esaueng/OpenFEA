import type { GeometryReference, NamedSelection, ResultFieldType, Study, StudyGoal, StudyType, SupportedStudyType } from "@openfea/schema";
import type { Physics } from "./boundaryDefinition";
import { STUDY_STEPS, type StudyStep } from "./studySteps";
import { STUDY_TYPE_LABELS } from "./studyTypeLabels";
import type { StudyEntryRules } from "./validation";

/** The words a study type uses for its supports and loads. */
export interface StudyTerms {
  support: string;
  supports: string;
  load: string;
  loads: string;
  /** Headings of the two setup steps. */
  supportsTitle: string;
  loadsTitle: string;
  /** How the app asks for the first support and the first load. */
  askSupport: SetupQuestion;
  askLoad: SetupQuestion;
}

export interface SetupQuestion {
  question: string;
  hint: string;
  /** What to do, for a row of a list. */
  task: string;
}

type StudyOf<K extends StudyType> = Extract<Study, { type: K }>;

/**
 * Everything the app knows about an analysis type except how to solve it. No
 * solver and no React is imported here, so the interface can use the whole
 * registry without loading either.
 */
export interface StudyTypeDefinition<K extends StudyType> extends StudyEntryRules {
  type: K;
  label: string;
  term: string;
  description: string;
  physics: Physics | null;
  steps: readonly StudyStep[];
  /** What it can be asked, the one to offer first in front. */
  goals: readonly (keyof StudyGoal)[];
  usesLoads: boolean;
  usesLoadCases: boolean;
  usesLoadCombinations: boolean;
  terms: StudyTerms;
  /** Fields its results can hold; the first is shown when a run finishes. */
  resultFields: readonly ResultFieldType[];
  defaultSettings: () => StudyOf<K>["solverSettings"];
  /** Names the numerical method and the solver a run starts with. The run's provenance stays the record of what actually ran. */
  solver: { method: string; label: string; id: string } | null;
}

const STRUCTURAL_TERMS: StudyTerms = {
  support: "support", supports: "supports", load: "load", loads: "loads", supportsTitle: "Supports", loadsTitle: "Loads",
  askSupport: { question: "What holds it? Click that face.", hint: "Where it is bolted, welded or resting on something.", task: "Hold the part" },
  askLoad: { question: "What pushes or pulls on it? Click that face.", hint: "Add a force or a pressure. More can follow.", task: "Add a load" }
};
const THERMAL_TERMS: StudyTerms = {
  support: "temperature", supports: "temperatures", load: "heat load", loads: "heat loads", supportsTitle: "Temperatures", loadsTitle: "Heat loads",
  askSupport: { question: "Where does the heat go out? Click that face.", hint: "A face that is kept at a temperature, or that air or water cools.", task: "Add a temperature" },
  askLoad: { question: "Where does the heat go in? Click that face.", hint: "Such as a heater or a chip. A second, different temperature also makes heat flow.", task: "Add a heat load" }
};

const STRUCTURAL_LOADS = ["force", "pressure", "bearing_load", "surface_traction", "volume_force", "remote_force", "gravity"] as const;
/** A load that swings pulls half of the time, which a bearing load cannot do. */
const SWINGING_LOADS = STRUCTURAL_LOADS.filter((type) => type !== "bearing_load");

export const STUDY_TYPES: { [K in StudyType]: StudyTypeDefinition<K> } = {
  static_stress: {
    type: "static_stress",
    ...STUDY_TYPE_LABELS.static_stress,
    studyPhrase: "a static stress study",
    physics: "structural",
    steps: STUDY_STEPS,
    goals: ["safetyFactor", "maxDisplacementMm", "maxPlasticStrain"],
    usesLoads: true,
    usesLoadCases: true,
    usesLoadCombinations: true,
    constraintTypes: ["fixed", "prescribed_displacement", "symmetry", "elastic_support"],
    loadTypes: [...STRUCTURAL_LOADS, "bolt_preload", "temperature"],
    requiredMaterialProperties: ["youngsModulus", "poissonRatio", "yieldStrength"],
    terms: STRUCTURAL_TERMS,
    resultFields: ["stress", "displacement", "safety_factor", "contact_pressure", "plastic_strain"],
    defaultSettings: () => ({ analysisType: "linear_static", smallDisplacement: true }),
    solver: { method: "sparse_static", label: "Sparse linear static", id: "opencae-core-sparse-tet" }
  },
  linear_buckling: {
    type: "linear_buckling",
    ...STUDY_TYPE_LABELS.linear_buckling,
    studyPhrase: "a buckling study",
    physics: "structural",
    steps: STUDY_STEPS,
    goals: ["minLoadFactor"],
    usesLoads: true,
    // One reference load: the answer is the factor on all of it.
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: ["fixed", "prescribed_displacement", "symmetry", "elastic_support"],
    loadTypes: [...STRUCTURAL_LOADS, "bolt_preload", "temperature"],
    requiredMaterialProperties: ["youngsModulus", "poissonRatio"],
    terms: { ...STRUCTURAL_TERMS, askLoad: { ...STRUCTURAL_TERMS.askLoad, hint: "The load that could make the part buckle." } },
    resultFields: ["mode_shape"],
    defaultSettings: () => ({ modeCount: 3 }),
    solver: { method: "shift_invert_buckling", label: "Linear eigenvalue buckling", id: "opencae-core-buckling-tet" }
  },
  harmonic_response: {
    type: "harmonic_response",
    ...STUDY_TYPE_LABELS.harmonic_response,
    studyPhrase: "a frequency response study",
    physics: "structural",
    steps: STUDY_STEPS,
    goals: ["maxDisplacementMm"],
    usesLoads: true,
    // Every load swings together at the same frequency.
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: ["fixed", "symmetry", "elastic_support"],
    carriedConstraintTypes: ["prescribed_displacement"],
    loadTypes: SWINGING_LOADS,
    requiredMaterialProperties: ["youngsModulus", "poissonRatio", "density", "yieldStrength"],
    terms: { ...STRUCTURAL_TERMS, askLoad: { ...STRUCTURAL_TERMS.askLoad, hint: "The load that repeats, such as a motor out of balance." } },
    resultFields: ["displacement", "stress", "safety_factor"],
    defaultSettings: () => ({ minimumFrequency: 0, maximumFrequency: 2_000, dampingRatio: 0.02, frequencyCount: 120 }),
    solver: { method: "modal_superposition", label: "Superposition of vibration shapes", id: "opencae-core-harmonic-tet" }
  },
  dynamic_structural: {
    type: "dynamic_structural",
    ...STUDY_TYPE_LABELS.dynamic_structural,
    studyPhrase: "a load over time study",
    physics: "structural",
    steps: STUDY_STEPS,
    goals: ["safetyFactor", "maxDisplacementMm"],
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
    solver: { method: "mdof_dynamic", label: "Newmark time integration", id: "opencae-core-mdof-tet" }
  },
  modal_analysis: {
    type: "modal_analysis",
    ...STUDY_TYPE_LABELS.modal_analysis,
    studyPhrase: "a vibration study",
    physics: "structural",
    steps: STUDY_STEPS.filter((step) => step !== "loads"),
    goals: ["minFrequencyHz", "clearBandHz"],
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
    solver: { method: "block_shift_invert_modal", label: "Shift-invert eigenvalue", id: "opencae-core-modal-tet" }
  },
  steady_state_thermal: {
    type: "steady_state_thermal",
    ...STUDY_TYPE_LABELS.steady_state_thermal,
    studyPhrase: "a heat study",
    physics: "thermal",
    steps: STUDY_STEPS,
    goals: ["maxTemperatureC", "minTemperatureC"],
    usesLoads: true,
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: ["prescribed_temperature", "convection"],
    loadTypes: ["heat_flux", "heat_generation"],
    requiredMaterialProperties: ["thermalConductivity"],
    terms: THERMAL_TERMS,
    resultFields: ["temperature", "heat_flux"],
    defaultSettings: () => ({ backend: "auto", fidelity: "standard" }),
    solver: { method: "sparse_steady_thermal", label: "Sparse steady conduction", id: "opencae-core-steady-thermal" }
  },
  unsupported: {
    type: "unsupported",
    ...STUDY_TYPE_LABELS.unsupported,
    studyPhrase: "this study",
    physics: null,
    steps: STUDY_STEPS.filter((step) => step !== "goal"),
    goals: [],
    usesLoads: true,
    usesLoadCases: false,
    usesLoadCombinations: false,
    constraintTypes: [],
    loadTypes: [],
    requiredMaterialProperties: [],
    terms: STRUCTURAL_TERMS,
    resultFields: [],
    defaultSettings: () => ({}),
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
    name: name ?? definition.label,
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
