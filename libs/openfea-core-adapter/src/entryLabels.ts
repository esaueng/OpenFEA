import type { Constraint, Load, Study } from "@openfea/schema";
import { CONSTRAINT_DEFINITIONS } from "@openfea/study-core";

/**
 * The label the workspace shows for an entry: the one stored at creation, else
 * the entry's position among its type. Errors use it so the user can find the
 * load or support the message is about.
 */
export function loadLabel(study: Pick<Study, "loads">, load: Load): string {
  return `Load ${storedLabel(load) ?? `L${study.loads.indexOf(load) + 1}`}`;
}

export function supportLabel(study: Pick<Study, "constraints">, constraint: Constraint): string {
  const prefix = CONSTRAINT_DEFINITIONS[constraint.type].labelPrefix;
  const peers = study.constraints.filter((candidate) => CONSTRAINT_DEFINITIONS[candidate.type].labelPrefix === prefix);
  return `Support ${storedLabel(constraint) ?? `${prefix} ${peers.indexOf(constraint) + 1}`}`;
}

function storedLabel(entry: { parameters: Record<string, unknown> }): string | undefined {
  const label = entry.parameters.label;
  return typeof label === "string" && label.trim() ? label.trim() : undefined;
}
