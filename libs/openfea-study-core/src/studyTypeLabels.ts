import type { StudyType } from "@openfea/schema";

export interface StudyTypeLabels {
  /** The name everywhere, also of a new study. */
  label: string;
  /** What other simulation programs call it. */
  term: string;
  /** One plain sentence for the study picker. */
  description: string;
}

/**
 * Display names, apart from `STUDY_TYPES` only so that the start screen can
 * show them without loading the validators.
 */
export const STUDY_TYPE_LABELS: Record<StudyType, StudyTypeLabels> = {
  static_stress: { label: "Static stress", term: "Static structural", description: "Stress and deflection under steady loads." },
  dynamic_structural: { label: "Load over time", term: "Transient dynamic", description: "Motion and stress over time under changing loads." },
  linear_buckling: { label: "Buckling", term: "Linear eigenvalue buckling", description: "How far a load can grow before a slender part buckles." },
  harmonic_response: { label: "Frequency response", term: "Harmonic response", description: "How strongly the part vibrates under a repeating load, at each frequency." },
  modal_analysis: { label: "Vibration", term: "Modal analysis", description: "The natural frequencies, and how the part moves at each." },
  steady_state_thermal: { label: "Heat", term: "Steady-state thermal", description: "Temperature and heat flow once the part has settled." },
  unsupported: { label: "Not supported by this version", term: "Unknown analysis", description: "Made by a newer version of OpenFEA. It is kept and saved, but cannot be solved here." }
};
