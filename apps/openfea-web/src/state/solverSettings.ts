import { BucklingSolverSettingsSchema, HarmonicSolverSettingsSchema, ModalSolverSettingsSchema } from "@openfea/schema";
import type { BucklingSolverSettings, DynamicSolverSettings, HarmonicSolverSettings, ModalSolverSettings, StaticSolverSettings, Study } from "@openfea/schema";
import { outputIntervalFor } from "@openfea/study-core";
import { patchedStudy, type StudyEdit } from "./studyEdit";

export type SolverSettingsPatch = Partial<StaticSolverSettings & DynamicSolverSettings & ModalSolverSettings & BucklingSolverSettings & HarmonicSolverSettings>;

export function updateSolverSettingsInStudy(study: Study, settings: SolverSettingsPatch): StudyEdit {
  const solverSettings = nextSolverSettings(study, settings);
  const isMeasured = (of: Study["solverSettings"]) => "dampingMeasured" in of && of.dampingMeasured === true;
  const isUnticked = !("dampingMeasured" in settings) && isMeasured(study.solverSettings) && !isMeasured(solverSettings);
  return { study: patchedStudy(study, { solverSettings } as Partial<Study>), message: `Solver settings updated.${isUnticked ? " The new damping is not marked as measured." : ""}` };
}

function nextSolverSettings(study: Study, patch: SolverSettingsPatch): Study["solverSettings"] {
  // Another damping was not measured until someone says so.
  const changesDamping = "dampingRatio" in patch && "dampingRatio" in study.solverSettings && patch.dampingRatio !== study.solverSettings.dampingRatio;
  const settings = changesDamping ? { dampingMeasured: undefined, ...patch } : patch;
  switch (study.type) {
    case "dynamic_structural": return normalizedDynamicSolverSettings(study.solverSettings, settings);
    case "modal_analysis": return ModalSolverSettingsSchema.parse({ ...study.solverSettings, ...settings });
    case "linear_buckling": return BucklingSolverSettingsSchema.parse({ ...study.solverSettings, ...settings });
    case "harmonic_response": return HarmonicSolverSettingsSchema.parse({ ...study.solverSettings, ...settings });
    case "static_stress": return withoutUnset({ ...study.solverSettings, ...settings });
    case "steady_state_thermal":
    case "unsupported":
      return { ...study.solverSettings, ...settings };
  }
}

/** Settings turned off are absent, as before they were ever set, so results from then read as current again. */
function withoutUnset<Settings extends object>(settings: Settings): Settings {
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as Settings;
}

export function normalizedDynamicSolverSettings(current: DynamicSolverSettings, patch: Partial<DynamicSolverSettings>): DynamicSolverSettings {
  const merged = { ...current, ...patch };
  return {
    ...merged,
    loadProfile: isDynamicLoadProfile(merged.loadProfile) ? merged.loadProfile : "ramp",
    outputInterval: outputIntervalFor(merged.timeStep, merged.outputInterval)
  };
}

function isDynamicLoadProfile(value: unknown): value is DynamicSolverSettings["loadProfile"] {
  return value === "ramp" || value === "step" || value === "quasi_static" || value === "sinusoidal";
}
