import type { Study } from "@openfea/schema";

export const STUDY_TYPE_LABELS: Record<Study["type"], string> = {
  static_stress: "Static",
  dynamic_structural: "Dynamic",
  modal_analysis: "Modal",
  steady_state_thermal: "Thermal"
};

/**
 * What choosing another analysis type does. Each type is a study of its own,
 * so the open study is never changed: the project's study of that type opens,
 * or a new one is added from the open study.
 */
export function studyTypeSwitchHint(study: Study, target: Study["type"], studies: readonly Study[]): string | null {
  if (study.type === target) return null;
  const existing = studies.find((item) => item.type === target);
  if (existing) return `Opens the ${existing.name} study.`;
  const crossesPhysics = (study.type === "steady_state_thermal") !== (target === "steady_state_thermal");
  const dropped = crossesPhysics ? droppedSetup(study) : null;
  return `Adds a ${STUDY_TYPE_LABELS[target]} study that starts from this one.${dropped ? ` The ${dropped} here do not apply to it and are not copied.` : ""}`;
}

function droppedSetup(study: Study): string | null {
  const thermal = study.type === "steady_state_thermal";
  const parts = [
    study.constraints.length ? (thermal ? "temperatures" : "supports") : null,
    study.loads.length ? (thermal ? "heat loads" : "loads") : null
  ].filter((part) => part !== null);
  return parts.length ? parts.join(" and ") : null;
}
