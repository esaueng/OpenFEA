import type { Constraint, SupportComponent, SupportedConstraintType } from "@openfea/schema";
import { CONSTRAINT_DEFINITIONS, createConstraint, selectionRefsFor } from "@openfea/study-core";
import { fixedSupportParameters } from "./supportDescriptions";
import { nextSupportLabel } from "./supportLabels";

/** What the Supports panel asks for: a type and its parameters in stored units. */
export type SupportOptions = { type: SupportedConstraintType } & Record<string, unknown>;

/** A new support from the panel's form, with the message that reports it. */
export function newSupport(
  constraints: readonly Constraint[],
  { type, ...parameters }: SupportOptions,
  selectionRef: string,
  additionalRefs: readonly string[] = []
): { constraint: Constraint; message: string } {
  const selectionRefs = [...new Set(additionalRefs.filter((ref) => ref && ref !== selectionRef))];
  const { noun } = CONSTRAINT_DEFINITIONS[type];
  return {
    constraint: createConstraint(type, {
      id: `constraint-${crypto.randomUUID()}`,
      selectionRef,
      selectionRefs,
      label: nextSupportLabel(constraints, type),
      parameters: Array.isArray(parameters.components) ? fixedSupportParameters(parameters, parameters.components as SupportComponent[]) : parameters
    }),
    message: `${noun.charAt(0).toUpperCase()}${noun.slice(1)} added${selectionRefs.length ? ` on ${selectionRefs.length + 1} faces` : ""}.`
  };
}

/**
 * The support already on a face that rules out another one there. Displacements
 * along different axes are one motion, so they may share a face.
 */
export function supportBlocking(constraints: readonly Constraint[], selectionRef: string, { type, component }: SupportOptions): Constraint | undefined {
  return constraints.find((support) => selectionRefsFor(support).includes(selectionRef)
    && !(type === "prescribed_displacement" && support.type === type && support.parameters.component !== component));
}
