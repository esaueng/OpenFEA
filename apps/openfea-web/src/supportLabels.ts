import type { Constraint, Load } from "@openfea/schema";
import { CONSTRAINT_DEFINITIONS } from "@openfea/study-core";

/**
 * Entry labels are assigned once, at creation, and stored in `parameters.label`
 * (2026-09 review F2, stable ids). They used to be derived from an entry's
 * position among its type, so changing FS 1 to a prescribed type renamed FS 2
 * to FS 1 and every note, log line and callout that said "FS 2" drifted.
 * Entries created before the label existed fall back to the ordinal.
 */
export function storedEntryLabel(entry: { parameters?: Record<string, unknown> }): string | undefined {
  const label = entry.parameters?.label;
  return typeof label === "string" && label.trim() ? label.trim() : undefined;
}

export function supportLabelPrefix(type: Constraint["type"]): string {
  return CONSTRAINT_DEFINITIONS[type].labelPrefix;
}

export function supportDisplayLabel(support: Pick<Constraint, "type"> & { parameters?: Record<string, unknown> }, ordinal: number) {
  return storedEntryLabel(support) ?? `${supportLabelPrefix(support.type)} ${ordinal}`;
}

/**
 * Every support's label by id. The support list, the viewer markers and the next
 * free label all read this one numbering.
 */
export function supportDisplayLabels(constraints: readonly Constraint[]): Map<string, string> {
  const ordinals = new Map<string, number>();
  return new Map(constraints.map((support) => {
    const prefix = supportLabelPrefix(support.type);
    const ordinal = (ordinals.get(prefix) ?? 0) + 1;
    ordinals.set(prefix, ordinal);
    return [support.id, supportDisplayLabel(support, ordinal)];
  }));
}

/** The next free label for a new support of `type`, never reusing one already on the study. */
export function nextSupportLabel(constraints: readonly Constraint[], type: Constraint["type"]): string {
  return nextFreeLabel([...supportDisplayLabels(constraints).values()], `${supportLabelPrefix(type)} `);
}

/** Every load's label by id: the stored one, or its place in the list for loads older than stored labels. */
export function loadDisplayLabels(loads: readonly Load[]): Map<string, string> {
  return new Map(loads.map((load, index) => [load.id, storedEntryLabel(load) ?? `L${index + 1}`]));
}

/** The next free load label (`L1`, `L2`, …), never reusing one already on the study. */
export function nextLoadLabel(loads: readonly Load[]): string {
  return nextFreeLabel([...loadDisplayLabels(loads).values()], "L");
}

function nextFreeLabel(used: readonly string[], prefix: string): string {
  let highest = 0;
  for (const label of used) {
    if (!label.startsWith(prefix)) continue;
    const ordinal = Number(label.slice(prefix.length));
    if (Number.isInteger(ordinal) && ordinal > highest) highest = ordinal;
  }
  return `${prefix}${highest + 1}`;
}
