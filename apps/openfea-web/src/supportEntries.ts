import type { Constraint, Study, SupportedConstraintType } from "@openfea/schema";
import { CONSTRAINT_DEFINITIONS, createConstraint, selectionRefsFor } from "@openfea/study-core";
import { selectionFaceIds } from "./namedSelections";
import { nextSupportLabel } from "./supportLabels";

/** A support to be made: its type and its parameters in stored units. */
export type SupportOptions = { type: SupportedConstraintType } & Record<string, unknown>;

/** A new support, with the message that reports it. */
export function newSupport(
  constraints: readonly Constraint[],
  { type, ...parameters }: SupportOptions,
  selectionRef: string,
  additionalRefs: readonly string[] = []
): { constraint: Constraint; message: string } {
  const selectionRefs = [...new Set(additionalRefs.filter((ref) => ref && ref !== selectionRef))];
  const label = nextSupportLabel(constraints, type);
  return {
    constraint: createConstraint(type, {
      id: `constraint-${crypto.randomUUID()}`,
      selectionRef,
      selectionRefs,
      label,
      parameters
    }),
    message: `${label} ${CONSTRAINT_DEFINITIONS[type].noun} added${selectionRefs.length ? ` on ${selectionRefs.length + 1} faces` : ""}.`
  };
}

/**
 * The support already on one of these faces that rules out another one there.
 * Displacements along different axes are one motion, so they may share a face.
 */
export function supportOnFaces(study: Pick<Study, "constraints" | "namedSelections">, faceIds: readonly string[], { type, component }: SupportOptions, exceptId?: string): Constraint | undefined {
  return study.constraints.find((support) => support.id !== exceptId
    && !(type === "prescribed_displacement" && support.type === type && support.parameters.component !== component)
    && selectionRefsFor(support).some((ref) => selectionFaceIds(study, ref).some((faceId) => faceIds.includes(faceId))));
}
