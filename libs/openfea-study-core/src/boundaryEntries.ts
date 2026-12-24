import type { Constraint, Load, SupportedConstraintType, SupportedLoadType } from "@openfea/schema";
import type { BoundaryDefinition, QuantityInput } from "./boundaryDefinition";
import { CONSTRAINT_DEFINITIONS } from "./constraintTypes";
import { LOAD_DEFINITIONS } from "./loadTypes";

/**
 * Multi-face BCs (Decision 2, plans/030): a support/load targets its primary
 * selectionRef plus any selectionRefs extras. Old single-face studies carry
 * no extras and behave exactly as before.
 */
export function selectionRefsFor(entry: { selectionRef: string; selectionRefs?: string[] }): string[] {
  const refs = [entry.selectionRef, ...(entry.selectionRefs ?? [])];
  return [...new Set(refs.filter((ref) => typeof ref === "string" && ref.length > 0))];
}

export function boundaryDefinition(type: Constraint["type"] | Load["type"]): BoundaryDefinition {
  return type in LOAD_DEFINITIONS ? LOAD_DEFINITIONS[type as Load["type"]] : CONSTRAINT_DEFINITIONS[type as Constraint["type"]];
}

/** The first number of a support or load that was not given yet. A temperature from a thermal study needs none. */
export function missingQuantity({ type, parameters }: Pick<Constraint | Load, "type" | "parameters">): QuantityInput | undefined {
  return typeof parameters.sourceStudyId === "string" ? undefined : boundaryDefinition(type).quantities.find(({ key }) => parameters[key] === undefined);
}

export interface NewBoundaryEntry {
  id: string;
  selectionRef: string;
  selectionRefs?: string[];
  label?: string;
  /** Overrides the type's default parameters. */
  parameters?: Record<string, unknown>;
}

export function createConstraint(type: SupportedConstraintType, entry: NewBoundaryEntry): Constraint {
  return { ...newEntry(entry, CONSTRAINT_DEFINITIONS[type].defaultParameters()), type };
}

export function createLoad(type: SupportedLoadType, entry: NewBoundaryEntry): Load {
  return { ...newEntry(entry, LOAD_DEFINITIONS[type].defaultParameters()), type };
}

function newEntry({ id, selectionRef, selectionRefs, label, parameters }: NewBoundaryEntry, defaults: Record<string, unknown>) {
  return {
    id,
    selectionRef,
    ...(selectionRefs?.length ? { selectionRefs } : {}),
    parameters: { ...(label ? { label } : {}), ...defaults, ...parameters },
    status: "complete" as const
  };
}
