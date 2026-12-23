/** The sections of a study, in order. A study type names the ones it uses. */
export const STUDY_STEPS = ["model", "material", "supports", "loads", "connections", "mesh", "run", "goal", "results"] as const;

export type StudyStep = (typeof STUDY_STEPS)[number];
