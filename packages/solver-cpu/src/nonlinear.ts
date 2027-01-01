import type { NormalizedOpenFEAModel, OpenFEAModelJson } from "@openfea/core";
import type { Kernel, SolidOperators, SparseFactor } from "@openfea/kernel";
import { CadFaces } from "./cad-faces";
import { separableContacts } from "./connections";
import { ContactForces, type ContactPairResult } from "./contact";
import { findContactPoints, modelDiagonal, type ContactPair } from "./contact-geometry";
import { removeFreeMotions } from "./free-motion";
import { hasVanishingPivot, nodesOfFreeDofs, sharedKernel } from "./linear-system";
import { DEFAULT_LOAD_STEPS } from "./limits";
import { interruptionError, isMemoryShortage, memoryShortage, shortageError } from "./memory";
import { solveWithNearbyFactor } from "./nearby-factor";
import { averageAtNodes } from "./recovery";
import { assembleLoadTerms, finishStaticSolve, freeMotionWarning, getNormalizedModel, prepareStaticLinearTetSystem, pushesFreePart, type AppliedLoads, type LoadTerm, type PreparedStaticLinearTetSystem } from "./solver";
import { csrMatVec, NON_FINITE_ERROR } from "./sparse";
import { solidMeshForKernel } from "./stiffness-assembly";
import { TangentAssembly } from "./tangent-assembly";
import type { CpuSolverDiagnostics, CpuSolverError, CpuSolverInput, CpuSolverOptions, StaticLinearTet4CpuResult } from "./types";

/**
 * Static analysis with contact that can open, close and slide, and with
 * materials that yield.
 *
 * A mortar method carries the contact pressure, so meshes that do not match
 * still pass a uniform pressure exactly. An augmented Lagrangian removes the
 * penetration a penalty alone would leave. Yielding follows von Mises with
 * isotropic hardening, integrated implicitly over the load steps.
 *
 * Every pass minimizes a convex energy, so Newton's method with a line search
 * on the energy cannot cycle, whether points open and close or yield.
 *
 * Strains and rotations are taken as small, and surfaces keep the partner they
 * face in the undeformed shape.
 */
export type NonlinearRequest = {
  boundaryConditions: string[];
  loads: LoadTerm[];
  /** Equal parts the load is applied in. Friction and yielding depend on the path; the default is 10 when a material yields and 1 otherwise. */
  loadSteps?: number;
};

export type LoadStepRecord = {
  /** Share of the full load at the end of the step. */
  loadFraction: number;
  iterations: number;
  maxDisplacement: number;
  maxPlasticStrain?: number;
};

export type NonlinearDiagnostics = {
  kinematics: "small_strain_small_sliding";
  loadSteps: LoadStepRecord[];
  /** Share of the full load the model carries; below 1 the part gave way. */
  loadFraction: number;
  iterations: number;
  /** Unbalanced force relative to the largest nodal force, of the stress that is left where the material yields. In a part that moves almost without stress it is relative to a larger force, which rounding errors still resolve. */
  relativeResidual: number;
  contact?: { formulation: "mortar-augmented-lagrangian"; augmentations: number; pairs: ContactPairResult[] };
  plasticity?: { model: "von-mises-isotropic-hardening"; maxPlasticStrain: number; yieldedElements: number };
  warning?: string;
};

export type NonlinearResult = StaticLinearTet4CpuResult & {
  /** Contact pressure at every node, 0 away from contact. */
  contactPressure?: Float64Array;
  /** Equivalent plastic strain at every node. */
  plasticStrain?: Float64Array;
  /** The largest equivalent plastic strain in every element, after each load step. */
  elementPlasticStrain?: Float64Array[];
};

export type NonlinearSolveResult =
  | { ok: true; result: NonlinearResult; diagnostics: CpuSolverDiagnostics & { nonlinear: NonlinearDiagnostics } }
  | { ok: false; error: CpuSolverError };

/** Penetration left at the end, relative to the largest displacement. */
const PENETRATION_TOLERANCE = 1e-3;
/** Change of the friction bound between passes, relative to its size. */
const FRICTION_TOLERANCE = 1e-2;
const FORCE_TOLERANCE = 1e-8;
/** Forces below this share of stiffness times displacement are rounding errors. They are all that is left in a part that moves without stress. */
const ROUNDING = 1e-14;
/** Rounding errors count as such only up to this share of the loads. A part that nothing holds is out of balance by the load on it. */
const ROUNDING_OF_LOAD = 1e-3;
const MAX_NEWTON_STEPS = 60;
const MAX_AUGMENTATIONS = 40;
/** Times per load step that friction is eased back after a pass let a part go. */
const MAX_EASED = 6;
/** Added stiffness, relative to the diagonal, that holds parts nothing else holds. It vanishes from the converged solution. */
const PROXIMAL = 1e-7;
/** Smallest part of the load tried before the part counts as given way. */
const SMALLEST_STEP = 1 / 500;

/** Whether a model has contact that opens or a material that yields, which the linear solvers refuse or ignore. */
export function needsNonlinearSolve(model: Pick<OpenFEAModelJson, "elementBlocks" | "materials" | "meshConnections">): boolean {
  const used = new Set(model.elementBlocks.map((block) => block.material));
  return model.materials.some((material) => used.has(material.name) && material.hardening !== undefined)
    || (model.meshConnections ?? []).some((connection) => connection.type === "contact" && connection.separation === true);
}

export function solveStaticNonlinear(input: CpuSolverInput, request: NonlinearRequest, options: CpuSolverOptions = {}): NonlinearSolveResult {
  const normalized = getNormalizedModel(input);
  if (!normalized.ok) return normalized;
  const { model } = normalized;
  const yields = model.elementBlocks.some((block) => model.materials[block.materialIndex].hardening);
  if (yields && model.elementBlocks.some((block) => block.type !== "Tet10")) {
    return failure("plasticity-needs-tet10", "Yielding needs quadratic elements (Tet10). Linear ones are far too stiff once a material yields.");
  }
  const pairs = separableContacts(model).map((connection): ContactPair => ({
    source: connection.source,
    target: connection.target,
    friction: connection.frictionCoefficient,
    searchDistance: connection.searchTolerance
  }));
  const found = pairs.length ? findContactPoints(model, pairs, new CadFaces(model), { joinSlivers: true }) : undefined;
  if (found && !found.ok) return found;
  const prepared = prepareStaticLinearTetSystem(model, request.boundaryConditions, { ...options, linearSolver: "direct" }, {
    solvedApart: found && { points: found.points, holdsSliding: (pair) => (pairs[pair].friction ?? 0) > 0 }
  });
  if (!prepared.ok) return prepared;
  const loads = assembleLoadTerms(model, request.loads, options.kernel);
  if (!loads.ok) return loads;
  if (pushesFreePart(prepared.system, request.loads)) return { ok: false, error: UNCONSTRAINED };
  removeFreeMotions(prepared.system.freeMotions, loads.forces);
  const steps = request.loadSteps ?? (yields ? DEFAULT_LOAD_STEPS.yielding : DEFAULT_LOAD_STEPS.contactOnly);
  if (!Number.isInteger(steps) || steps < 1) return failure("invalid-load-steps", "The number of load steps must be a positive whole number.");
  let problem: NonlinearProblem | undefined;
  try {
    problem = new NonlinearProblem(model, prepared.system, loads, found && new ContactForces(model, pairs, found.points), yields, options);
    const failed = problem.solve(1 / steps);
    return failed ? { ok: false, error: failed } : problem.finish();
  } catch (error) {
    const interrupted = interruptionError(error);
    if (!interrupted) throw error;
    return { ok: false, error: interrupted };
  } finally {
    problem?.dispose();
  }
}

/** Plastic strain in the kernel, and how it softens the tangent. */
class Yielding {
  readonly solid: SolidOperators;
  readonly assembly: TangentAssembly;
  private readonly positions: Int32Array;
  private readonly elastic: Float64Array;

  constructor(model: NormalizedOpenFEAModel, kernel: Kernel, system: PreparedStaticLinearTetSystem, contact: ContactForces | undefined) {
    const mesh = solidMeshForKernel(model);
    if (!mesh.ok) throw new Error(mesh.error.message);
    this.solid = kernel.createSolid(mesh.mesh);
    try {
      const stiffness = this.solid.stiffness();
      this.assembly = new TangentAssembly(system, contact, stiffness);
      this.positions = this.assembly.locate(stiffness);
      this.elastic = stiffness.values;
    } catch (error) {
      this.solid.dispose();
      throw error;
    }
  }

  softening(displacement: Float64Array, temperatureChange: Float64Array | undefined): { positions: Int32Array; change: Float64Array } {
    const change = this.solid.plasticTangent(displacement, temperatureChange);
    for (let entry = 0; entry < change.length; entry += 1) change[entry] -= this.elastic[entry];
    return { positions: this.positions, change };
  }
}

class NonlinearProblem {
  private displacement: Float64Array;
  /** Loads at the current share of the full load. */
  private applied: AppliedLoads;
  /** Contact and plastic forces that balance the current displacement. */
  private correction: Float64Array;
  private readonly kernel: Kernel;
  private readonly assembly: TangentAssembly;
  private readonly yielding?: Yielding;
  private factor?: SparseFactor;
  /** Whether `factor` holds the tangent of an earlier state that left nothing free to move. */
  private reusable = false;
  private proximal = false;
  private iterations = 0;
  private augmentations = 0;
  private relativeResidual = Infinity;
  private warning?: string;
  private loadFraction = 0;
  private readonly steps: LoadStepRecord[] = [];
  private readonly elementStrains: Float64Array[] = [];
  private readonly largestStiffness: number;
  private readonly size: number;

  constructor(
    private readonly model: NormalizedOpenFEAModel,
    private readonly system: PreparedStaticLinearTetSystem,
    private readonly fullLoads: AppliedLoads,
    private readonly contact: ContactForces | undefined,
    yields: boolean,
    private readonly options: CpuSolverOptions
  ) {
    this.displacement = new Float64Array(system.dofs);
    this.correction = new Float64Array(system.dofs);
    this.largestStiffness = largest(system.stiffness.values);
    this.size = modelDiagonal(model.nodes.coordinates);
    this.applied = fullLoads;
    this.kernel = options.kernel?.usable ? options.kernel : sharedKernel();
    if (yields) this.yielding = new Yielding(model, this.kernel, system, contact);
    this.assembly = this.yielding?.assembly ?? new TangentAssembly(system, contact);
  }

  dispose(): void {
    this.factor?.dispose();
    this.yielding?.solid.dispose();
  }

  /** Applies the load in steps of at most `largest`, in smaller ones where the part starts to give way. */
  solve(largest: number): CpuSolverError | undefined {
    let size = largest;
    while (this.loadFraction < 1) {
      const target = this.loadFraction + size > 1 - 1e-9 ? 1 : this.loadFraction + size;
      const before = { displacement: this.displacement.slice(), contact: this.contact?.save(), applied: this.applied, correction: this.correction, relativeResidual: this.relativeResidual, iterations: this.iterations };
      this.applyLoad(target);
      this.contact?.startStep();
      const failed = this.solveStep();
      if (!failed) {
        this.finishStep(target, this.iterations - before.iterations);
        size = Math.min(largest, size * 2);
        continue;
      }
      if (!this.yielding || isMemoryShortage(failed)) return failed;
      this.displacement = before.displacement;
      this.applied = before.applied;
      this.correction = before.correction;
      this.relativeResidual = before.relativeResidual;
      if (before.contact) this.contact!.restore(before.contact);
      size /= 4;
      if (size >= SMALLEST_STEP) continue;
      // Without any step that held, the supports are at fault and not the material.
      if (!this.steps.length) return failed;
      this.warning = `The part gives way at ${Math.round(this.loadFraction * 1000) / 10}% of the load. Results show the last state that held.`;
      return undefined;
    }
    return undefined;
  }

  private applyLoad(fraction: number): void {
    const { forces, temperatureChange } = this.fullLoads;
    this.applied = fraction === 1 ? this.fullLoads : {
      forces: forces.map((force) => fraction * force),
      temperatureChange: temperatureChange?.map((change) => fraction * change)
    };
    for (const [dof, value] of this.system.constraints) this.displacement[dof] = fraction * value;
  }

  private finishStep(target: number, iterations: number): void {
    this.loadFraction = target;
    this.contact?.finishStep(this.displacement);
    this.yielding?.solid.plasticCommit();
    const strains = this.yielding && largestPerElement(this.yielding.solid.plasticState().equivalent);
    if (strains) this.elementStrains.push(strains);
    this.steps.push({
      loadFraction: target,
      iterations,
      maxDisplacement: largestLength(this.displacement),
      ...(strains ? { maxPlasticStrain: largest(strains) } : {})
    });
    this.options.hooks?.onProgress?.({ phase: "solve", completed: 0.98 * target, total: 1 });
  }

  private solveStep(): CpuSolverError | undefined {
    let eased = 0;
    for (let pass = 1; ; pass += 1) {
      const before = this.displacement.slice();
      const failed = this.equilibrate();
      if (failed && this.contact && pass > 1 && eased < MAX_EASED && !isMemoryShortage(failed)) {
        // Friction that is still being found may let go a part that it holds in the end.
        eased += 1;
        this.displacement = before;
        this.contact.ease();
        continue;
      }
      if (failed || !this.contact) return failed;
      const { penetration, boundChange } = this.contact.augment(this.displacement, this.moved());
      this.augmentations += 1;
      if (penetration <= PENETRATION_TOLERANCE * largest(this.displacement) && boundChange <= FRICTION_TOLERANCE) return undefined;
      if (pass >= MAX_AUGMENTATIONS) {
        this.warning = boundChange > FRICTION_TOLERANCE
          ? "The friction forces did not settle. Treat the contact results as approximate."
          : "The faces in contact still overlap a little. Use a finer mesh there.";
        return undefined;
      }
    }
  }

  /** The motion that rounding errors grow with. A part that flies off moves without limit, and must not count as balanced for it. */
  private moved(): number {
    return Math.min(largest(this.displacement), this.size);
  }

  /** Unbalanced force per direction that rounding errors explain. */
  private roundingForce(): number {
    const { forces } = this.applied;
    const load = Math.sqrt(dot(forces, forces) / this.system.free.length);
    return Math.min(ROUNDING * this.largestStiffness * this.moved(), load > 0 ? ROUNDING_OF_LOAD * load : Infinity);
  }

  /** Finds the displacement that balances all forces for the current pass. */
  private equilibrate(): CpuSolverError | undefined {
    const { free, stiffness } = this.system;
    const { forces, temperatureChange } = this.applied;
    for (let step = 0; step < MAX_NEWTON_STEPS; step += 1) {
      const internal = csrMatVec(stiffness, this.displacement);
      const { contact, relieved } = this.correctionAt(this.displacement);
      const residual = new Float64Array(free.length);
      let scale = this.roundingForce() / FORCE_TOLERANCE;
      free.forEach((dof, index) => {
        const push = contact?.[dof] ?? 0;
        // Past yield both terms grow with the strain and only their difference is a force in the part.
        const carried = internal[dof] - (relieved?.[dof] ?? 0);
        residual[index] = forces[dof] + push - carried;
        scale = Math.max(scale, Math.abs(forces[dof]), Math.abs(push), Math.abs(carried));
      });
      if (!Number.isFinite(scale)) return NON_FINITE_ERROR;
      this.relativeResidual = scale > 0 ? Math.sqrt(dot(residual, residual)) / (scale * Math.sqrt(free.length)) : 0;
      // The first step also has to find out which touching points stay closed.
      if (this.relativeResidual <= FORCE_TOLERANCE && (this.iterations > 0 || scale === 0)) return undefined;
      const softening = this.yielding?.softening(this.displacement, temperatureChange);
      const solved = this.direction(residual, softening);
      if ("code" in solved) return solved;
      const direction = new Float64Array(this.system.dofs);
      free.forEach((dof, index) => { direction[dof] = solved.solution[index]; });
      const length = this.lineSearch(direction, dot(internal, direction) - dot(forces, direction), dot(csrMatVec(stiffness, direction), direction));
      if (length === undefined) {
        return UNCONSTRAINED;
      }
      for (let dof = 0; dof < direction.length; dof += 1) this.displacement[dof] += length * direction[dof];
      this.iterations += 1;
    }
    // A part that slips or tips away for good never balances either.
    if (this.leavesPartFree()) return UNCONSTRAINED;
    return {
      code: "not-converged",
      message: this.contact
        ? "No balance was found. Check that something holds every body where a contact opens or slides, and that the bodies touch at more than an edge. A finer mesh at the contact can help too."
        : "No balance was found. Check that the supports hold the part, and that the load is not far beyond what it can carry."
    };
  }

  /** Whether nothing but the numerical spring holds some part in the present state. */
  private leavesPartFree(): boolean {
    if (!this.proximal || !this.factor) return false;
    const matrix = this.assembly.matrix(this.displacement, { touching: false, proximal: 0, softening: undefined });
    this.reusable = false;
    return hasVanishingPivot(this.factor.factorize(matrix.values));
  }

  /** Forces of contact and of the stress that yielding relieves, kept together as `correction`. */
  private correctionAt(displacement: Float64Array): { contact?: Float64Array; relieved?: Float64Array } {
    const contact = this.contact?.forces(displacement);
    const relieved = this.yielding?.solid.plasticUpdate(displacement, this.applied.temperatureChange);
    this.correction = contact && relieved ? contact.map((force, dof) => force + relieved[dof]) : contact ?? relieved ?? new Float64Array(displacement.length);
    return { contact, relieved };
  }

  private direction(residual: Float64Array, softening: ReturnType<Yielding["softening"]> | undefined): { solution: Float64Array } | CpuSolverError {
    const stop = () => this.options.hooks?.shouldCancel?.() ?? false;
    for (;;) {
      const matrix = this.assembly.matrix(this.displacement, { touching: this.iterations === 0, proximal: this.proximal ? PROXIMAL : 0, softening });
      if (!this.factor) {
        this.factor = this.kernel.analyze(matrix, nodesOfFreeDofs(this.system.free));
        const shortage = memoryShortage(this.kernel, this.factor.plan, matrix);
        if (shortage) return shortageError(shortage);
      }
      const solution = this.reusable && !this.yielding ? solveWithNearbyFactor(matrix, this.factor, residual) : undefined;
      if (solution) return { solution };
      this.reusable = false;
      const info = this.factor.factorize(matrix.values, stop);
      if (!hasVanishingPivot(info)) {
        this.reusable = true;
        const { solution, relativeResidual } = this.factor.solveRefined(residual);
        // An inexact direction only costs steps, because `equilibrate` measures the balance it leaves.
        return Number.isFinite(relativeResidual) ? { solution } : NON_FINITE_ERROR;
      }
      if (this.proximal) return { code: "singular-system", message: "The supports and contacts leave something free to move." };
      this.proximal = true;
    }
  }

  /** Minimizes the energy along a direction. Its slope never decreases. */
  private lineSearch(direction: Float64Array, slope: number, curvature: number): number | undefined {
    const contactPower = this.contact?.powerAlong(this.displacement, direction);
    const slopeAt = (length: number): number => {
      let total = slope + length * curvature - (contactPower?.(length) ?? 0);
      if (this.yielding) {
        const moved = this.displacement.map((value, dof) => value + length * direction[dof]);
        total -= dot(this.yielding.solid.plasticUpdate(moved, this.applied.temperatureChange), direction);
      }
      return total;
    };
    const start = slopeAt(0);
    if (!(start < 0)) return 0;
    // Without yielding the slope is piecewise linear and cheap, and exact
    // minimization ends Newton's method in finitely many steps.
    const accepted = (this.yielding ? 0.1 : 1e-6) * -start;
    let high = 1;
    let slopeHigh = slopeAt(high);
    let low = 0;
    let slopeLow = start;
    const limit = (10 * this.size) / largest(direction);
    while (slopeHigh < -accepted) {
      if (high > limit) return undefined;
      [low, slopeLow] = [high, slopeHigh];
      high *= 4;
      slopeHigh = slopeAt(high);
    }
    for (let iteration = 0; iteration < 80 && Math.abs(slopeHigh) > accepted; iteration += 1) {
      // The secant is exact once no point changes state in the bracket;
      // bisection keeps the bracket shrinking until then.
      const secant = low - (slopeLow * (high - low)) / (slopeHigh - slopeLow);
      const middle = iteration % 3 === 2 ? (low + high) / 2 : secant;
      const slopeMiddle = slopeAt(middle);
      if (Math.abs(slopeMiddle) <= accepted) return middle;
      if (slopeMiddle < 0) [low, slopeLow] = [middle, slopeMiddle];
      else [high, slopeHigh] = [middle, slopeMiddle];
    }
    return high;
  }

  finish(): NonlinearSolveResult {
    const { system, model, applied, correction } = this;
    const contact = this.contact?.results(this.displacement);
    const plastic = this.yielding?.solid.plasticState();
    // Contact and plastic forces cancel within the model, so adding them to
    // the loads leaves the balance of loads and reactions unchanged.
    const forces = applied.forces.map((value, dof) => value + correction[dof]);
    const finished = finishStaticSolve(system, { ...applied, forces }, this.displacement, {
      solverMode: "sparse",
      iterations: this.iterations,
      converged: this.warning === undefined,
      matrixRows: system.dofs,
      matrixNonZeros: system.stiffness.values.length,
      visualizationSmoothing: this.options.visualizationSmoothing,
      ...freeMotionWarning(system)
    }, plastic?.strain);
    if (!finished.ok) return finished;
    const nonlinear: NonlinearDiagnostics = {
      kinematics: "small_strain_small_sliding",
      loadSteps: this.steps,
      loadFraction: this.loadFraction,
      iterations: this.iterations,
      relativeResidual: this.relativeResidual,
      ...(contact ? { contact: { formulation: "mortar-augmented-lagrangian", augmentations: this.augmentations, pairs: contact.pairs } } : {}),
      ...(plastic ? {
        plasticity: {
          model: "von-mises-isotropic-hardening",
          maxPlasticStrain: largest(plastic.equivalent),
          yieldedElements: this.elementStrains.at(-1)!.reduce((count, strain) => count + (strain > 0 ? 1 : 0), 0)
        }
      } : {}),
      ...(this.warning ? { warning: this.warning } : {})
    };
    return {
      ok: true,
      result: {
        ...finished.result,
        ...(contact ? { contactPressure: contact.nodalPressure } : {}),
        ...(plastic ? { plasticStrain: averageAtNodes(model, plastic.equivalent), elementPlasticStrain: this.elementStrains } : {})
      },
      diagnostics: { ...finished.diagnostics, nonlinear }
    };
  }
}

function dot(left: Float64Array, right: Float64Array): number {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1) sum += left[index] * right[index];
  return sum;
}

function largest(values: Float64Array): number {
  return values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
}

/** Yielding is solved on Tet10 alone, which has four Gauss points. */
function largestPerElement(values: Float64Array): Float64Array {
  return Float64Array.from({ length: values.length / 4 }, (_, element) => largest(values.subarray(element * 4, element * 4 + 4)));
}

function largestLength(vectors: Float64Array): number {
  let most = 0;
  for (let index = 0; index < vectors.length; index += 3) most = Math.max(most, Math.hypot(vectors[index], vectors[index + 1], vectors[index + 2]));
  return most;
}

const UNCONSTRAINED: CpuSolverError = {
  code: "unconstrained",
  message: "A body can move away: contact does not hold it in the direction of the load. Add a support, or friction if the bodies really stick."
};

function failure(code: string, message: string): { ok: false; error: CpuSolverError } {
  return { ok: false, error: { code, message } };
}
