import { RigidResistance } from "@openfea/core";
import { displayComponentToSolverFrame } from "@openfea/core-adapter";
import { bodyLabelForId } from "@openfea/materials";
import { elasticSupportStiffness, fixedSupportComponents, SUPPORT_COMPONENTS, type Constraint, type DisplayModel, type Load, type Study, type SupportComponent } from "@openfea/schema";
import { drivenByImposedMotion, elasticRestraintDiagnostics, missingQuantity, selectionRefsFor } from "@openfea/study-core";
import { freeMovementsOf, type FreeMovement, type HoleAxis } from "./freeMovements";
import { pushesOf, summed, type Push } from "./loadPushes";
import { selectionFaceIds } from "./namedSelections";
import { assemblyOf, type Assembly, type Joint } from "./partAssembly";
import { across, cross, dot, isFlat, minus, partShape, type FaceShape, type Vec3 } from "./partShape";
import type { StepFaceRegistry } from "./stepFaces";
import { displayFacesForEntry, facesInGlobalAxes, fixedSupportParameters, isPartialFixedSupport, swapComponentFrame, symmetryCheckForFaces } from "./supportDescriptions";
import { newSupport } from "./supportEntries";
import { supportDisplayLabels } from "./supportLabels";
import { capitalize, joinWords } from "./textCase";

/**
 * How a part can still move as a whole under its supports and connections, and
 * what a run makes of it. The solver decides that on its mesh
 * (packages/solver-cpu/src/free-motion.ts); this is the same reckoning on the
 * faces of the part, before there is a mesh.
 */
export interface FreeMotion {
  /**
   * "held": nothing can move. "refused": a run stops, because the load pushes it
   * that way or the analysis needs every body held. "accepted": the run goes
   * ahead, and in a static study its displacements are only relative.
   */
  outcome: "held" | "refused" | "accepted";
  /** The bodies that can move. Several ids when the mesh makes them one. Everything in space is in the frame of the display model. */
  bodies: Array<{ ids: string[]; movements: FreeMovement[]; center: Vec3; radius: number }>;
  /** Every body can move in the same ways. */
  isWholePart: boolean;
  /** The smallest addition to a support that holds the part. */
  hold?: Hold;
}

/** Holds the faces of a support along more global axes. */
export interface Hold {
  supportId: string;
  components: SupportComponent[];
}

/** Null when the part or the study does not say enough to know what a run will do. */
export function freeMotionOf({ study, displayModel, registry }: { study: Study; displayModel: DisplayModel; registry: StepFaceRegistry | null }): FreeMotion | null {
  if (study.type === "steady_state_thermal") return null;
  const shape = partShape(displayModel, registry);
  const assembly = shape && assemblyOf(study, shape, registry);
  if (!assembly || !study.loads.every((load) => isLoadOnMesh(study, load, assembly))) return null;
  const motion = motionOf(study, displayModel, assembly);
  const hold = motion && holdFor(study, displayModel, assembly, motion);
  return hold ? { ...motion, hold } : motion;
}

/** Whether every face of a load is one of the mesh. A carried body rests on another one. */
function isLoadOnMesh(study: Study, load: Load, { indexOf, shape, plan }: Assembly): boolean {
  if (plan?.payloadContactFaceByLoadId[load.id]) return true;
  const opposing = load.type === "bolt_preload" ? [String(load.parameters.secondarySelectionRef)] : [];
  return [...selectionRefsFor(load), ...opposing].flatMap((ref) => selectionFaceIds(study, ref)).every((id) => {
    const face = shape.face(id);
    return face && indexOf(face.body) !== undefined;
  });
}

/** What this addition does, such as "FS 1 also holds X". */
export function holdText({ constraints }: Pick<Study, "constraints">, { supportId, components }: Hold): string {
  const label = supportDisplayLabels(constraints).get(supportId);
  const axes = joinWords(components.map((component) => component.toUpperCase()));
  return constraints.find(({ id }) => id === supportId)?.type === "fixed" ? `${label} also holds ${axes}` : `The face of ${label} is also held along ${axes}`;
}

/** The supports with this addition, for the study to take in one step. */
export function constraintsWithHold({ constraints }: Pick<Study, "constraints">, displayModel: DisplayModel, { supportId, components }: Hold): Constraint[] {
  const support = constraints.find(({ id }) => id === supportId);
  if (!support) return constraints;
  if (support.type === "fixed") {
    const held = [...fixedSupportComponents(support), ...swapComponentFrame(components, displayModel)];
    return constraints.map((other) => (other === support ? { ...support, parameters: fixedSupportParameters(support.parameters, held) } : other));
  }
  return components.reduce((all, component) => [
    ...all, newSupport(all, { type: "prescribed_displacement", component, value: 0 }, support.selectionRef, support.selectionRefs).constraint
  ], constraints);
}

/** The movements in plain words, what they mean for a run of this analysis, and both in a few words for a row of a list. Null when nothing can move. */
export function freeMotionText({ outcome, bodies, isWholePart }: FreeMotion, type: Study["type"], bodyLabel: (bodyId: string) => string = bodyLabelForId): { title: string; detail: string; short: string } | null {
  if (outcome === "held") return null;
  const movers = new Map<string, string[]>();
  for (const { ids, movements } of bodies) {
    const ways = waysOf(movements);
    movers.set(ways, isWholePart ? ["the part"] : [...(movers.get(ways) ?? []), ...ids.map(bodyLabel)]);
  }
  const title = [...movers].map(([ways, names]) => (ways ? `${capitalize(joinWords(names))} can ${ways}.` : `Nothing holds ${joinWords(names)}.`)).join(" ");
  const [joint, meaning] = meaningOf(outcome, type);
  const names = isWholePart ? [] : bodies.flatMap(({ ids }) => ids).map(bodyLabel);
  const ways = shortWaysOf(bodies[0]!.movements);
  const short = names.length > 1 ? `${names.length} bodies can move` : names.length ? `${names[0]}: ${ways}` : capitalize(ways);
  if ([...movers.keys()].every((ways) => !ways)) return { title, detail: `${capitalize(meaning)}.`, short };
  return { title, detail: `Nothing holds ${names.length > 1 ? "them" : "it"} there, ${joint} ${meaning}.`, short };
}

/** What the arrows at a body mean. */
export function movementText(movements: readonly FreeMovement[]): string {
  return movements.length === 6 ? "Nothing holds it" : capitalize(phrasesOf(movements, "slides along", "turns about").join(", "));
}

/** Such as "slide along X and turn about Z". Empty for a body that can move in every way. */
function waysOf(movements: readonly FreeMovement[]): string {
  return movements.length === 6 ? "" : joinWords(phrasesOf(movements, "slide along", "turn about"));
}

/** Such as "X, Y free", without the turns that come with it. */
function shortWaysOf(movements: readonly FreeMovement[]): string {
  if (movements.length === 6) return "not held";
  const slides = movements.filter(({ kind }) => kind === "slide");
  if (!slides.length) return "can turn";
  return slides.every(({ along }) => along) ? `${slides.map(nameOf).join(", ")} free` : "can slide";
}

function phrasesOf(movements: readonly FreeMovement[], slide: string, turn: string): string[] {
  return ([["slide", slide], ["turn", turn]] as const).flatMap(([kind, verb]) => {
    const names = movements.filter((movement) => movement.kind === kind).map(nameOf);
    return names.length ? [`${verb} ${joinWords([...new Set(names)])}`] : [];
  });
}

function meaningOf(outcome: "refused" | "accepted", type: Study["type"]): [joint: string, meaning: string] {
  if (type === "dynamic_structural" && outcome === "accepted") return ["so", "the run follows the free motion"];
  if (outcome === "accepted") return ["but", "the load does not push that way: stresses are valid, displacements are only relative"];
  return type === "static_stress" || type === "dynamic_structural" ? ["so", "a run has no single answer"] : ["and", "this analysis needs the whole part held"];
}

function nameOf({ kind, along }: FreeMovement): string {
  if (along === "hole") return "the hole";
  return along ? along.toUpperCase() : kind === "slide" ? "the direction shown" : "the axis shown";
}

/** Motion at a support, relative to that of the body, which the solver may or may not take for none: its own limit is 1e-4, spread over the nodes of a face. */
const LOOSE = 3e-3;
const FIRM = 1e-5;
/** The solver excuses up to 0.01 at the facets of a round joint. */
const LOOSE_ROUND_JOINT = 0.03;
/** Share of a load along a free motion, around the solver's limit: 1e-3, and up to 0.01 with round joints. */
const PUSHES = 3e-3;
const PUSHES_ROUND_JOINT = 0.03;
const PUSHES_NOT = 5e-4;
/** Motion at the load, relative to the largest, that is taken for none. */
const STILL = 1e-4;

function motionOf(study: Study, displayModel: DisplayModel, assembly: Assembly): FreeMotion | null {
  const resisted = supportsOf(study, displayModel, assembly);
  if (!resisted) return null;

  const free = (joints: readonly Joint[], isLoose: boolean) => freeMotions(assembly, resisted, joints, isLoose);
  /** Null when the facets of a mesh may or may not hold what the exact faces leave free. */
  const freeWith = (joints: readonly Joint[]) => {
    const motions = free(joints, true);
    return motions.length === free(joints, false).length ? motions : null;
  };
  const lasting = assembly.joints.filter(({ mayOpen }) => !mayOpen);
  const mayOpen = lasting.length < assembly.joints.length;
  // Faces that may come apart: the part is held if it is so without them, and pushed away if it is so with them.
  const apart = freeWith(lasting);
  const motions = mayOpen && apart?.length ? freeWith(assembly.joints) : apart;
  if (!motions || (!motions.length && apart?.length)) return null;
  const isRefusedAnyway = !assembly.isJoined || !study.constraints.length || elasticRestraintDiagnostics(study).length > 0;
  if (!motions.length) return isRefusedAnyway ? null : { outcome: "held", bodies: [], isWholePart: false };

  const outcome = isRefusedAnyway ? "refused" : outcomeOf(study, assembly, motions);
  if (!outcome || (outcome === "accepted" && mayOpen)) return null;
  const moving = movementsByBody(assembly, motions, resisted);
  return moving && { outcome, ...moving };
}

/** The directions that a support holds at a face: some for certain, more where the facets of a mesh may brake the part. */
interface Resisted {
  face: FaceShape;
  part: number;
  loose: (point: number) => readonly Vec3[];
  firm: (point: number) => readonly Vec3[];
}

const AXES: Record<SupportComponent, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const ALL_AXES = Object.values(AXES);

function supportsOf(study: Study, displayModel: DisplayModel, { indexOf, shape }: Assembly): Resisted[] | null {
  const resisted: Resisted[] = [];
  for (const support of study.constraints) {
    const faces = selectionRefsFor(support).flatMap((ref) => selectionFaceIds(study, ref)).map(shape.face);
    const holds = heldBy(support, study, displayModel);
    if (!faces.length || !holds) return null;
    for (const face of faces) {
      const part = face && indexOf(face.body);
      if (!face || part === undefined) return null;
      resisted.push({ face, part, ...holds(face) });
    }
  }
  return resisted;
}

function heldBy(support: Constraint, study: Study, displayModel: DisplayModel): ((face: FaceShape) => Pick<Resisted, "loose" | "firm">) | null {
  const along = (components: readonly SupportComponent[]) => {
    const directions = components.map((component) => AXES[component]);
    return () => ({ loose: () => directions, firm: () => directions });
  };
  switch (support.type) {
    case "fixed":
      return along(fixedSupportComponents(support).map((component) => displayComponentToSolverFrame(component, displayModel)));
    case "prescribed_displacement":
      return along(SUPPORT_COMPONENTS.filter((component) => component === support.parameters.component));
    case "symmetry": {
      const check = symmetryCheckForFaces(facesInGlobalAxes(displayFacesForEntry(study, displayModel, support), displayModel));
      return check?.ok ? along([check.component]) : null;
    }
    case "elastic_support": {
      if (missingQuantity(support)) return null;
      const { normal, tangential } = elasticSupportStiffness(support);
      if (normal > 0 && tangential > 0) return along(SUPPORT_COMPONENTS);
      if (!normal && !tangential) return along([]);
      return (face) => ({
        loose: (point) => {
          const direction = face.normals?.[point];
          return direction ? (normal ? [direction] : across(direction)) : [];
        },
        firm: normal && isFlat(face) ? () => [face.normals![0]!] : () => ALL_AXES
      });
    }
    default:
      return null;
  }
}

function freeMotions({ parts }: Assembly, supports: readonly Resisted[], joints: readonly Joint[], isLoose: boolean): Float64Array[] {
  const resistance = new RigidResistance(parts);
  const weight = (isLoose ? LOOSE : FIRM) ** -2;
  for (const { face, part, loose, firm } of supports) {
    face.points.forEach((point, index) => {
      for (const direction of (isLoose ? loose : firm)(index)) resistance.resist([{ part, point, factor: 1 }], direction, weight);
    });
  }
  for (const { face, parts: [one, other], holdsSliding, isRound, mayBrake } of joints) {
    face.points.forEach((point, index) => {
      const normal = face.normals?.[index];
      const directions = holdsSliding || (!isLoose && (mayBrake || !normal)) ? ALL_AXES : normal ? [normal] : [];
      for (const direction of directions) {
        resistance.resist([{ part: one, point, factor: 1 }, { part: other, point, factor: -1 }], direction, isLoose && isRound ? LOOSE_ROUND_JOINT ** -2 : weight);
      }
    });
  }
  return resistance.freeMotions();
}

/** What a run does with motions that nothing holds. */
function outcomeOf(study: Study, assembly: Assembly, motions: readonly Float64Array[]): "refused" | "accepted" | null {
  // The part moves off in time, which a dynamic run follows.
  if (study.type === "dynamic_structural") return "accepted";
  if (study.type !== "static_stress") return "refused";
  if (!study.loads.length) return drivenByImposedMotion(study) ? "accepted" : null;

  const cases = study.loadCases?.length ? study.loadCases : [{ id: "", enabled: true, loadIds: study.loads.map(({ id }) => id) }];
  const combined = new Set((study.loadCombinations ?? []).filter(({ enabled }) => enabled).flatMap(({ factors }) => factors.map(({ caseId }) => caseId)));
  let isAccepted: boolean | null = false;
  for (const { loadIds } of cases.filter(({ id, enabled }) => enabled || combined.has(id))) {
    const loads = study.loads.filter(({ id, type, parameters: { value } }) => loadIds.includes(id) && (value === undefined || type === "temperature" || (Number.isFinite(value) && Number(value) > 0)));
    // Heat strains the part with forces of its own, beside which the solver may not notice the push.
    const isHeated = loads.some(({ type }) => type === "temperature");
    // Any size of a load that has none yet pushes the same way, whatever the others do.
    const sized = loads.filter(({ parameters }) => parameters.value !== undefined);
    for (const together of [sized, ...loads.filter((load) => !sized.includes(load)).map((load) => [load])]) {
      if (!together.length) continue;
      const pushes = together.map((load) => pushesOf(study, load, assembly.shape, assembly.plan?.payloadContactFaceByLoadId[load.id]));
      const isPushed = pushes.some((some) => !some) ? null : pushesAlong(pushes.flatMap((some) => some!), motions, assembly);
      if (isPushed && !isHeated) return "refused";
      if (isAccepted !== null) isAccepted = isPushed === false ? true : null;
    }
  }
  return isAccepted ? "accepted" : null;
}

/** Null when it is too close to tell. */
function pushesAlong(pushes: readonly Push[], motions: readonly Float64Array[], { parts, indexOf, joints }: Assembly): boolean | null {
  const total = pushes.reduce((sum, { size }) => sum + size, 0);
  const sums = summed(pushes);
  let isClose = false;
  for (const motion of motions) {
    let [power, unsure, most] = [0, 0, 0];
    for (const { body, force, moment, size, points, doubt } of sums) {
      const part = indexOf(body);
      if (part === undefined) return null;
      const { center, radius } = parts[part]!;
      const middle: Vec3 = [center[0]!, center[1]!, center[2]!];
      const shift = [...motion.subarray(part * 6, part * 6 + 3)] as Vec3;
      const turn = [...motion.subarray(part * 6 + 3, part * 6 + 6)].map((value) => value / radius) as Vec3;
      const moved = points.map((point) => minus(shift, cross(turn, minus(point, middle)), -1));
      const mean = (lengthOf: (motion: Vec3) => number) => size * moved.reduce((sum, motion) => sum + lengthOf(motion), 0) / moved.length;
      power += dot(force, shift) + dot(minus(moment, cross(middle, force)), turn);
      unsure += size * doubt.arm * Math.hypot(...turn) + doubt.share * mean((motion) => (doubt.along ? Math.abs(dot(motion, doubt.along)) : Math.hypot(...motion)));
      most += mean((motion) => Math.hypot(...motion));
    }
    if (most >= STILL * total && Math.abs(power) - unsure > (joints.some(({ isRound }) => isRound) ? PUSHES_ROUND_JOINT : PUSHES) * most) return true;
    // Where the loads cancel, or act on a body that does not take part, the solver compares two rounding errors.
    if (Math.abs(power) + unsure > PUSHES_NOT * most || most < STILL * total) isClose = true;
  }
  return isClose ? null : false;
}

function movementsByBody({ bodies, parts, joints, shape }: Assembly, motions: readonly Float64Array[], supports: readonly Resisted[]): Pick<FreeMotion, "bodies" | "isWholePart"> | null {
  // One of the two faces of a round joint is a hole.
  const holes: HoleAxis[] = [...supports.filter(({ face }) => face.round?.isHole), ...joints].flatMap(({ face }) => face.round ?? []);
  const moving: FreeMotion["bodies"] = [];
  for (const [index, body] of bodies.entries()) {
    const movements = freeMovementsOf(motions.map((motion) => motion.subarray(index * 6, index * 6 + 6)), parts[index]!, holes);
    if (!movements) return null;
    if (!movements.length) continue;
    moving.push({
      ids: body.flatMap((one) => shape.bodyId(one) ?? []),
      center: shape.toDisplay([...parts[index]!.center as Vec3]),
      radius: parts[index]!.radius,
      movements: movements.map((movement) => ({
        ...movement,
        direction: shape.toDisplay(movement.direction),
        ...(movement.point ? { point: shape.toDisplay(movement.point) } : {})
      }))
    });
  }
  return { bodies: moving, isWholePart: moving.length === bodies.length && new Set(moving.map(({ movements }) => waysOf(movements))).size === 1 };
}

/** Holds a support along the slides as well, which often stops the turns too. A body that moves between others needs a decision. */
function holdFor(study: Study, displayModel: DisplayModel, assembly: Assembly, { bodies: [first], isWholePart }: FreeMotion): Hold | undefined {
  const slides = first && isWholePart ? first.movements.filter(({ kind }) => kind === "slide") : [];
  const components = SUPPORT_COMPONENTS.filter((component) => slides.some(({ along }) => along === component));
  if (!components.length || components.length < slides.length) return undefined;
  return study.constraints
    .filter((support) => isPartialFixedSupport(support) || support.type === "prescribed_displacement")
    .map(({ id }): Hold => ({ supportId: id, components }))
    .find((hold) => motionOf({ ...study, constraints: constraintsWithHold(study, displayModel, hold) }, displayModel, assembly)?.outcome === "held");
}
