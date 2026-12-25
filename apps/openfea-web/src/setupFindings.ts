import type { Constraint, DisplayModel, Study } from "@openfea/schema";
import { solvedColumns } from "@openfea/study-core";
import { constraintsWithHold, freeMotionOf, freeMotionText, holdText, movementText } from "./freeMotion";
import type { FreeMovement } from "./freeMovements";
import { pushesOf, timesFactor } from "./loadPushes";
import { partShape, type Vec3 } from "./partShape";
import type { StepFaceRegistry } from "./stepFaces";
import { supportConflictOf, type SupportConflict } from "./supportConflicts";

/** What the faces of the part say about the setup of a study. Worked out by code that is loaded when it is needed. */
export interface SetupFindings {
  /** Null when the faces do not tell. */
  isHeld: boolean | null;
  /** How the part can still move. Null when it is held, or when that is not known. */
  movement: MovementNote | null;
  /** Two supports that contradict each other. */
  conflict: SupportConflict | null;
  /** The loads of the run added up, in newtons; 0 where they cancel out. Null when a size or a face is missing, or when the run solves several sets of loads. */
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
  /** The smallest addition to a support that holds the part: the supports with it, and what it does. */
  hold: { constraints: Constraint[]; does: string } | null;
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
  const shape = partShape(displayModel, registry);
  const conflict = shape && supportConflictOf(study, displayModel, shape, registry);
  // Without a support that is known without looking.
  const found = study.constraints.length ? freeMotionOf({ study, displayModel, registry }) : null;
  const motion = found?.outcome === "accepted" && wasRefused ? { ...found, outcome: "refused" as const } : found;
  const text = motion && freeMotionText(motion, study.type);
  if (!motion || !text) return { isHeld: wasRefused ? false : motion ? true : null, movement: null, conflict, totalForce };
  const { outcome, bodies, isWholePart, hold } = motion;
  // Bodies that are only in contact slide on each other, whatever holds the rest.
  const step = !isWholePart && study.contacts.some(({ type }) => type === "contact") ? "connections" : "supports";
  const advice = outcome !== "refused" || hold ? "" : step === "connections" ? " Tie the faces that slide, or give the body a support of its own." : " Add a support that stops it.";
  return {
    isHeld: false,
    conflict,
    totalForce,
    movement: {
      ...text,
      detail: `${text.detail}${advice}`,
      isRefused: outcome === "refused",
      step,
      bodies: bodies.map(({ center, radius, movements }) => ({ text: movementText(movements), center, radius, movements })),
      hold: hold ? { constraints: constraintsWithHold(study, displayModel, hold), does: holdText(study, hold) } : null
    }
  };
}

function totalForceOf({ study, displayModel, registry }: SetupFindingsInput): number | null {
  const shape = partShape(displayModel, registry);
  const [only, ...others] = solvedColumns(study);
  if (!shape || !only || others.length) return null;
  const loads = study.loads.filter(({ id }) => only.factors.has(id));
  if (loads.some(({ parameters }) => parameters.value === undefined)) return null;
  const pushes = loads.map((load) => pushesOf(study, load, shape, undefined)?.map((push) => timesFactor(push, only.factors.get(load.id)!)));
  const forces = pushes.flatMap((some) => (some ?? []).map(({ force }) => force));
  if (!forces.length || pushes.some((some) => !some)) return null;
  const total = Math.hypot(...[0, 1, 2].map((axis) => forces.reduce((sum, force) => sum + force[axis]!, 0)));
  return total > 1e-9 * forces.reduce((sum, force) => sum + Math.hypot(...force), 0) ? total : 0;
}
