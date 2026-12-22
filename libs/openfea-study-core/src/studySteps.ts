/** The workflow steps, in order. A study type names the ones it uses. */
export const STUDY_STEPS = ["model", "material", "supports", "loads", "mesh", "run", "results"] as const;

export type StudyStep = (typeof STUDY_STEPS)[number];
