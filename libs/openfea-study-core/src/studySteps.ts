/** The sections of a study, in order. A study type names the ones it uses. */
export const STUDY_STEPS = ["model", "material", "supports", "loads", "connections", "mesh", "run", "goal", "results"] as const;

/** Of a study whose results are not held against a goal. */
export const STEPS_WITHOUT_GOAL = STUDY_STEPS.filter((step) => step !== "goal");

export type StudyStep = (typeof STUDY_STEPS)[number];
