import type { Constraint, DisplayModel, Study } from "@openfea/schema";
import { constraintsWithHold, freeMotionOf, freeMotionText, movementText } from "./freeMotion";
import type { FreeMovement } from "./freeMovements";
import { pushesOf } from "./loadPushes";
import { partShape, type Vec3 } from "./partShape";
import type { StepFaceRegistry } from "./stepFaces";

/** What the faces of the part say about the setup of a study. Worked out by code that is loaded when it is needed. */
export interface SetupFindings {
  isHeld: boolean;
  /** How the part can still move. Null when it is held, or when that is not known. */
  movement: MovementNote | null;
  /** All loads added up, in newtons. Null when a size or a face is missing. */
  totalForce: number | null;
}

/** A body that can move, with what its arrows mean. In the frame of the display model. */
export interface FreeBody {
  text: string;
  center: Vec3;
  radius: number;
  movements: FreeMovement[];
}

export interface MovementNote {
  /** A run would stop because of it. */
  isRefused: boolean;
  title: string;
  detail: string;
  /** In a few words, for a row of the outline. */
  short: string;
  step: "supports" | "connections";
  bodies: FreeBody[];
  /** The supports with the smallest addition that holds the part. */
  supportsThatHold: Constraint[] | null;
}

export interface SetupFindingsInput {
  study: Study;
  displayModel: DisplayModel;
  registry: StepFaceRegistry | null;
  /** A run of just this setup stopped because something was free to move. */
  wasRefused: boolean;
}

export function setupFindings(input: SetupFindingsInput): SetupFindings {
  const { study, displayModel, registry, wasRefused } = input;
  const totalForce = totalForceOf(input);
  // Without a support that is known without looking.
  const found = study.constraints.length ? freeMotionOf({ study, displayModel, registry }) : null;
  const motion = found?.outcome === "accepted" && wasRefused ? { ...found, outcome: "refused" as const } : found;
  const text = motion && freeMotionText(motion, study.type);
  if (!motion || !text) return { isHeld: motion?.outcome === "held", movement: null, totalForce };
  const { outcome, bodies, isWholePart, hold } = motion;
  return {
    isHeld: false,
    totalForce,
    movement: {
      ...text,
      isRefused: outcome === "refused",
      // Bodies that are only in contact slide on each other, whatever holds the rest.
      step: !isWholePart && study.contacts.some(({ type }) => type === "contact") ? "connections" : "supports",
      bodies: bodies.map(({ center, radius, movements }) => ({ text: movementText(movements), center, radius, movements })),
      supportsThatHold: hold ? constraintsWithHold(study, displayModel, hold) : null
    }
  };
}

function totalForceOf({ study, displayModel, registry }: SetupFindingsInput): number | null {
  const shape = partShape(displayModel, registry);
  if (!shape || !study.loads.length || study.loads.some(({ parameters }) => parameters.value === undefined)) return null;
  const pushes = study.loads.map((load) => pushesOf(study, load, shape, undefined));
  if (pushes.some((some) => !some)) return null;
  const forces = pushes.flatMap((some) => some!.map(({ force }) => force));
  return Math.hypot(...[0, 1, 2].map((axis) => forces.reduce((sum, force) => sum + force[axis]!, 0)));
}
