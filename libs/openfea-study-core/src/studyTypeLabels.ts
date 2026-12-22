import type { StudyType } from "@openfea/schema";

export interface StudyTypeLabels {
  /** Short name for segmented controls and badges. */
  label: string;
  /** Default name of a new study. */
  fullLabel: string;
  /** One plain sentence for the study picker. */
  description: string;
}

/**
 * Display names, apart from `STUDY_TYPES` only so that the start screen can
 * show them without loading the validators.
 */
export const STUDY_TYPE_LABELS: Record<StudyType, StudyTypeLabels> = {
  static_stress: { label: "Static", fullLabel: "Static Stress", description: "Stress and deflection under steady loads." },
  dynamic_structural: { label: "Dynamic", fullLabel: "Dynamic Structural", description: "Motion and stress over time under changing loads." },
  linear_buckling: { label: "Buckling", fullLabel: "Linear Buckling", description: "How far a load can grow before a slender part buckles." },
  harmonic_response: { label: "Frequency response", fullLabel: "Frequency Response", description: "How strongly the part vibrates under a repeating load, at each frequency." },
  modal_analysis: { label: "Modal", fullLabel: "Modal Analysis", description: "Natural frequencies and mode shapes." },
  steady_state_thermal: { label: "Thermal", fullLabel: "Steady-State Thermal", description: "Temperature and heat flow once the part has settled." },
  unsupported: { label: "Not supported", fullLabel: "Not supported by this version", description: "Made by a newer version of OpenFEA. It is kept and saved, but cannot be solved here." }
};
