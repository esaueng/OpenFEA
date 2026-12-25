import type { Study } from "@openfea/schema";
import type { StepId } from "./state/steps";

export interface RunFailure {
  message: string;
  /** The section where it can be put right. */
  step?: StepId;
  isFreeToMove?: boolean;
}

const FREE_TO_MOVE = "Something is free to move, so there is no steady position.";

/** Says a failed run in terms of the study, and where to put it right, when the solver's code tells. */
export function describeRunFailure(study: Pick<Study, "contacts">, message: string, code?: string): RunFailure {
  const slides = study.contacts.some((connection) => connection.type === "contact");
  switch (code) {
    case "singular-system":
    case "unconstrained":
    case "insufficient-modal-constraints":
    case "insufficient-buckling-constraints":
      return slides
        ? { isFreeToMove: true, step: "connections", message: `${FREE_TO_MOVE} Bodies that are only in contact can slide or come apart: tie them, or support each one.` }
        : { isFreeToMove: true, step: "supports", message: `${FREE_TO_MOVE} Add a support, or hold more directions on the supports it has.` };
    case "contact-surfaces-apart":
    case "missing-contact-surface":
      return { step: "connections", message };
    case "conflicting-prescribed-displacement":
      return { step: "supports", message: `${message} Give them the same distance, or put them on faces that do not touch.` };
    case "not-converged":
      return { step: slides ? "connections" : "supports", message };
    case "no-buckling-shape":
      return { step: "loads", message };
    case "factor-exceeds-memory":
    case "max-dofs-exceeded":
      return { step: "mesh", message };
    case "missing-material-density":
      return { step: "material", message };
    default:
      return { message };
  }
}
