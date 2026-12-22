import type { NormalizedOpenFEAModel } from "@openfea/core";
import { KernelMemoryError, KernelStoppedError, KernelTrapError, type SparseFactor } from "@openfea/kernel";
import { findContactPoints, modelDiagonal, type ContactPair, type ContactPoints } from "./contact-geometry";
import { separableContacts } from "./connections";
import { MAX_FACTOR_BYTES, nodesOfFreeDofs, sharedKernel } from "./linear-system";
import { assembleNodalForcesWithDiagnostics, finishStaticSolve, getNormalizedModel, prepareStaticLinearTetSystem, type AppliedLoads, type PreparedStaticLinearTetSystem } from "./solver";
import { csrMatVec, type CsrMatrix } from "./sparse";
import type { CpuSolverError, CpuSolverInput, CpuSolverOptions, StaticLinearTet4CpuResult, CpuSolverDiagnostics } from "./types";

/**
 * Static contact between surfaces that can close, open and slide.
 *
 * A mortar method carries the pressure, so meshes that do not match still pass
 * a uniform pressure exactly. An augmented Lagrangian removes the penetration
 * a penalty alone would leave. Friction is
 * Coulomb's law with the load applied in one step. Its bound uses the pressure
 * of the previous pass, which makes every pass a convex problem: Newton's
 * method with an exact line search always converges on it and cannot cycle
 * between open and closed.
 *
 * Surfaces keep the partner they face in the undeformed shape, so sliding must
 * stay small compared with a facet.
 */
export type ContactPairResult = {
  source: string;
  target: string;
  /** Force the target puts on the source. */
  force: [number, number, number];
  areaInContact: number;
  totalArea: number;
  maximumPressure: number;
  maximumPenetration: number;
  /** Largest remaining gap between points that face each other. */
  maximumGap: number;
  /** Share of the contact area that slides; absent without friction. */
  slidingFraction?: number;
  /** Largest gap or overlap treated as touching at the start. */
  initialAdjustment: number;
};

export type ContactDiagnostics = {
  formulation: "mortar-augmented-lagrangian";
  kinematics: "small_sliding";
  pairs: ContactPairResult[];
  iterations: number;
  augmentations: number;
  /** Unbalanced force relative to the applied and contact forces. */
  relativeResidual: number;
  warning?: string;
};

export type ContactSolveResult =
  | {
      ok: true;
      result: StaticLinearTet4CpuResult;
      diagnostics: CpuSolverDiagnostics & { contact: ContactDiagnostics };
      /** Contact pressure at every node, 0 away from contact. */
      contactPressure: Float64Array;
    }
  | { ok: false; error: CpuSolverError };

export type ContactRequest = { boundaryConditions: string[]; loads: string[] };

/** Contact stiffness relative to E / facet size. Augmentation makes the answer independent of it. */
const PENALTY = 10;
/** Penetration left at the end, relative to the largest displacement. */
const PENETRATION_TOLERANCE = 1e-3;
/** Change of the friction bound between passes, relative to its size. */
const FRICTION_TOLERANCE = 1e-2;
const FORCE_TOLERANCE = 1e-8;
const MAX_NEWTON_STEPS = 60;
const MAX_AUGMENTATIONS = 40;
/** Added stiffness, relative to the diagonal, that holds parts nothing else holds. It vanishes from the converged solution. */
const PROXIMAL = 1e-7;

export function solveStaticContact(input: CpuSolverInput, request: ContactRequest, options: CpuSolverOptions = {}): ContactSolveResult {
  const normalized = getNormalizedModel(input);
  if (!normalized.ok) return normalized;
  const { model } = normalized;
  const pairs = separableContacts(model).map((connection): ContactPair => ({
    source: connection.source,
    target: connection.target,
    friction: connection.frictionCoefficient,
    searchDistance: connection.searchTolerance
  }));
  if (!pairs.length) return failure("no-separable-contact", "The model has no contact that can come apart.");
  const found = findContactPoints(model, pairs);
  if (!found.ok) return found;
  const prepared = prepareStaticLinearTetSystem(model, request.boundaryConditions, options, "omit");
  if (!prepared.ok) return prepared;
  const loads = assembleNodalForcesWithDiagnostics(model, request.loads, options.kernel);
  if (!loads.ok) return loads;
  const problem = new ContactProblem(model, prepared.system, loads, pairs, found.points, options);
  try {
    const failed = problem.solve();
    if (failed) return { ok: false, error: failed };
    return problem.finish();
  } catch (error) {
    if (error instanceof KernelStoppedError) return failure("cancelled", "Solve cancelled.");
    if (error instanceof KernelMemoryError || error instanceof KernelTrapError) return tooLarge();
    throw error;
  } finally {
    problem.dispose();
  }
}

class ContactProblem {
  private readonly displacement: Float64Array;
  /** Contact forces that balance the current displacement. */
  private forces: Float64Array;
  private readonly penalty: Float64Array;
  /** Pressure and sliding traction carried over from the previous pass. */
  private readonly pressure: Float64Array;
  private readonly shear: Float64Array;
  /** Largest sliding traction friction can carry. */
  private readonly bound: Float64Array;
  private readonly friction: boolean;
  private readonly assembly: TangentAssembly;
  private factor?: SparseFactor;
  private proximal = false;
  private iterations = 0;
  private augmentations = 0;
  private relativeResidual = Infinity;
  private warning?: string;

  constructor(
    private readonly model: NormalizedOpenFEAModel,
    private readonly system: PreparedStaticLinearTetSystem,
    private readonly applied: AppliedLoads,
    private readonly pairs: ContactPair[],
    private readonly points: ContactPoints,
    private readonly options: CpuSolverOptions
  ) {
    this.displacement = new Float64Array(system.dofs);
    this.forces = new Float64Array(system.dofs);
    for (const [dof, value] of system.constraints) this.displacement[dof] = value;
    const modulus = model.materials.reduce((least, material) => Math.min(least, material.youngModulus), Infinity);
    this.penalty = points.facetSize.map((size) => (PENALTY * modulus) / size);
    this.pressure = new Float64Array(points.count);
    this.shear = new Float64Array(points.count * 3);
    this.friction = pairs.some((pair) => (pair.friction ?? 0) > 0);
    // No pressure is known yet, so friction starts as strong as it takes.
    this.bound = Float64Array.from(points.pair, (pair, point) => ((pairs[pair].friction ?? 0) > 0 && points.gap[point] <= 0 ? Infinity : 0));
    this.assembly = new TangentAssembly(system, points);
  }

  dispose(): void {
    this.factor?.dispose();
  }

  solve(): CpuSolverError | undefined {
    for (this.augmentations = 0; ; this.augmentations += 1) {
      const failed = this.equilibrate();
      if (failed) return failed;
      const { penetration, boundChange } = this.augment();
      this.options.hooks?.onProgress?.({ phase: "solve", completed: Math.min(0.95, 1 - 0.7 ** (this.augmentations + 1)), total: 1 });
      const reach = this.displacement.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0);
      if (penetration <= PENETRATION_TOLERANCE * reach && boundChange <= FRICTION_TOLERANCE) return undefined;
      if (this.augmentations + 1 >= MAX_AUGMENTATIONS) {
        this.warning = boundChange > FRICTION_TOLERANCE
          ? "The friction forces did not settle. Treat the contact results as approximate."
          : "Some penetration remains between the contact surfaces. Refine the mesh there.";
        return undefined;
      }
    }
  }

  /** Finds the displacement that balances all forces for the current augmentation. */
  private equilibrate(): CpuSolverError | undefined {
    const { free, stiffness } = this.system;
    let internal = csrMatVec(stiffness, this.displacement);
    for (let step = 0; step < MAX_NEWTON_STEPS; step += 1) {
      const contactForce = this.forces = this.contactForce();
      const residual = new Float64Array(free.length);
      let scale = 0;
      free.forEach((dof, index) => {
        residual[index] = this.applied.forces[dof] - internal[dof] + contactForce[dof];
        scale = Math.max(scale, Math.abs(this.applied.forces[dof]), Math.abs(contactForce[dof]), Math.abs(internal[dof]));
      });
      this.relativeResidual = scale > 0 ? norm(residual) / (scale * Math.sqrt(free.length)) : 0;
      // The first step also has to find out which touching points stay closed.
      if (this.relativeResidual <= FORCE_TOLERANCE && (this.iterations > 0 || scale === 0)) return undefined;
      const solved = this.direction(residual, step === 0 && this.augmentations === 0);
      if ("code" in solved) return solved;
      const direction = new Float64Array(this.system.dofs);
      free.forEach((dof, index) => { direction[dof] = solved.solution[index]; });
      const change = csrMatVec(stiffness, direction);
      const length = this.lineSearch(direction, dot(internal, direction) - dot(this.applied.forces, direction), dot(change, direction));
      if (length === undefined) {
        return {
          code: "contact-unconstrained",
          message: "A part can move away without limit: contact does not hold it in the direction of the load. Add a support, or friction if the parts really stick."
        };
      }
      for (let dof = 0; dof < direction.length; dof += 1) {
        this.displacement[dof] += length * direction[dof];
        internal[dof] += length * change[dof];
      }
      this.iterations += 1;
      if (step % 8 === 7) internal = csrMatVec(stiffness, this.displacement);
    }
    return { code: "contact-not-converged", message: "The contact solution did not converge. Check for parts that only touch at an edge, and refine the mesh at the contact." };
  }

  /** Newton direction. `touching` counts points exactly at zero gap as closed. */
  private direction(residual: Float64Array, touching: boolean): { solution: Float64Array } | CpuSolverError {
    const { options } = this;
    const stop = () => options.hooks?.shouldCancel?.() ?? false;
    for (;;) {
      const matrix = this.assembly.matrix(this, touching, this.proximal ? PROXIMAL : 0);
      if (!this.factor) {
        const kernel = options.kernel?.usable ? options.kernel : sharedKernel();
        this.factor = kernel.analyze(matrix, nodesOfFreeDofs(this.system.free));
        if (this.factor.plan.factorBytes > MAX_FACTOR_BYTES) return tooLarge().error;
      }
      const info = this.factor.factorize(matrix.values, stop);
      if (info.perturbedPivots === 0) return { solution: this.factor.solveRefined(residual).solution };
      if (this.proximal) return { code: "singular-system", message: "The supports and contacts leave part of the model free to move." };
      this.proximal = true;
    }
  }

  /** Minimizes the energy along a direction. Its slope is piecewise linear and never decreases. */
  private lineSearch(direction: Float64Array, slope: number, curvature: number): number | undefined {
    const { points } = this;
    const current = this.relativeDisplacement(this.displacement);
    const change = this.relativeDisplacement(direction);
    const traction = [0, 0, 0];
    const slopeAt = (length: number): number => {
      let total = slope + length * curvature;
      for (let point = 0; point < points.count; point += 1) {
        const [x, y, z] = [point * 3, point * 3 + 1, point * 3 + 2];
        this.traction(point, current[x] + length * change[x], current[y] + length * change[y], current[z] + length * change[z], traction);
        total -= points.area[point] * (traction[0] * change[x] + traction[1] * change[y] + traction[2] * change[z]);
      }
      return total;
    };
    const start = slopeAt(0);
    if (!(start < 0)) return 0;
    const accepted = 1e-6 * -start;
    let high = 1;
    let slopeHigh = slopeAt(high);
    let low = 0;
    let slopeLow = start;
    const reach = direction.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0);
    const limit = (10 * modelDiagonal(this.model.nodes.coordinates)) / reach;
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

  /** Displacement of the source relative to the target at every constraint. */
  private relativeDisplacement(displacement: Float64Array): Float64Array {
    const { count, nodes, weights } = this.points;
    const relative = new Float64Array(count * 3);
    for (let point = 0; point < count; point += 1) {
      for (let local = 0; local < nodes[point].length; local += 1) {
        const dof = nodes[point][local] * 3;
        for (let axis = 0; axis < 3; axis += 1) relative[point * 3 + axis] += weights[point][local] * displacement[dof + axis];
      }
    }
    return relative;
  }

  /** Traction on the source surface. Returns its pressure part. */
  private traction(point: number, x: number, y: number, z: number, out: number[]): number {
    const { normal, gap } = this.points;
    const [nx, ny, nz] = [normal[point * 3], normal[point * 3 + 1], normal[point * 3 + 2]];
    const along = nx * x + ny * y + nz * z;
    const stiffness = this.penalty[point];
    const pressure = Math.max(0, this.pressure[point] - stiffness * (gap[point] + along));
    out[0] = pressure * nx;
    out[1] = pressure * ny;
    out[2] = pressure * nz;
    const bound = this.bound[point];
    if (bound > 0) {
      const sx = this.shear[point * 3] - stiffness * (x - along * nx);
      const sy = this.shear[point * 3 + 1] - stiffness * (y - along * ny);
      const sz = this.shear[point * 3 + 2] - stiffness * (z - along * nz);
      const size = Math.hypot(sx, sy, sz);
      const factor = size > bound ? bound / size : 1;
      out[0] += factor * sx;
      out[1] += factor * sy;
      out[2] += factor * sz;
    }
    return pressure;
  }

  /** Derivative of −traction by the relative displacement, as xx, xy, xz, yy, yz, zz. False when it is zero. */
  tangent(point: number, relative: Float64Array, touching: boolean, out: Float64Array): boolean {
    const { normal, gap } = this.points;
    const [nx, ny, nz] = [normal[point * 3], normal[point * 3 + 1], normal[point * 3 + 2]];
    const [x, y, z] = [relative[point * 3], relative[point * 3 + 1], relative[point * 3 + 2]];
    const along = nx * x + ny * y + nz * z;
    const stiffness = this.penalty[point];
    const pressing = this.pressure[point] - stiffness * (gap[point] + along);
    const closed = pressing > 0 || (touching && gap[point] <= 0);
    const bound = this.bound[point];
    if (!closed && !(bound > 0)) return false;
    const pressureStiffness = closed ? stiffness : 0;
    let shearStiffness = 0;
    let [tx, ty, tz] = [0, 0, 0];
    let slip = 0;
    if (bound > 0) {
      shearStiffness = stiffness;
      tx = this.shear[point * 3] - stiffness * (x - along * nx);
      ty = this.shear[point * 3 + 1] - stiffness * (y - along * ny);
      tz = this.shear[point * 3 + 2] - stiffness * (z - along * nz);
      const size = Math.hypot(tx, ty, tz);
      if (size > bound) {
        shearStiffness = (stiffness * bound) / size;
        slip = shearStiffness / (size * size);
      }
    }
    const across = pressureStiffness - shearStiffness;
    out[0] = across * nx * nx + shearStiffness - slip * tx * tx;
    out[1] = across * nx * ny - slip * tx * ty;
    out[2] = across * nx * nz - slip * tx * tz;
    out[3] = across * ny * ny + shearStiffness - slip * ty * ty;
    out[4] = across * ny * nz - slip * ty * tz;
    out[5] = across * nz * nz + shearStiffness - slip * tz * tz;
    return true;
  }

  currentRelativeDisplacement(): Float64Array {
    return this.relativeDisplacement(this.displacement);
  }

  private contactForce(): Float64Array {
    const { count, nodes, weights, area } = this.points;
    const relative = this.relativeDisplacement(this.displacement);
    const force = new Float64Array(this.system.dofs);
    const traction = [0, 0, 0];
    for (let point = 0; point < count; point += 1) {
      this.traction(point, relative[point * 3], relative[point * 3 + 1], relative[point * 3 + 2], traction);
      for (let local = 0; local < nodes[point].length; local += 1) {
        const weight = area[point] * weights[point][local];
        for (let axis = 0; axis < 3; axis += 1) force[nodes[point][local] * 3 + axis] += weight * traction[axis];
      }
    }
    return force;
  }

  /** Carries the tractions into the next pass and reports how far the pass was from exact contact. */
  private augment(): { penetration: number; boundChange: number } {
    const { points } = this;
    const relative = this.relativeDisplacement(this.displacement);
    const traction = [0, 0, 0];
    let penetration = 0;
    let change = 0;
    let size = 0;
    for (let point = 0; point < points.count; point += 1) {
      const offset = point * 3;
      const pressure = this.traction(point, relative[offset], relative[offset + 1], relative[offset + 2], traction);
      const gap = points.gap[point] + dot3(points.normal, offset, relative, offset);
      if (pressure > 0) penetration = Math.max(penetration, -gap);
      this.pressure[point] = pressure;
      const friction = this.pairs[points.pair[point]].friction ?? 0;
      if (friction > 0) {
        for (let axis = 0; axis < 3; axis += 1) this.shear[offset + axis] = traction[axis] - pressure * points.normal[offset + axis];
        const bound = friction * pressure;
        change += points.area[point] * Math.abs(bound - Math.min(this.bound[point], 1e300));
        size += points.area[point] * bound;
        this.bound[point] = bound;
      }
    }
    return { penetration, boundChange: size > 0 ? change / size : 0 };
  }

  finish(): ContactSolveResult {
    const { points, pairs, system, model } = this;
    const relative = this.relativeDisplacement(this.displacement);
    const results: ContactPairResult[] = pairs.map((pair, index) => ({
      source: pair.source,
      target: pair.target,
      force: [0, 0, 0],
      areaInContact: 0,
      totalArea: 0,
      maximumPressure: 0,
      maximumPenetration: 0,
      maximumGap: 0,
      initialAdjustment: points.largestAdjustment[index],
      ...(pair.friction ? { slidingFraction: 0 } : {})
    }));
    const contactPressure = new Float64Array(model.counts.nodes);
    for (let point = 0; point < points.count; point += 1) {
      const offset = point * 3;
      const result = results[points.pair[point]];
      const area = points.area[point];
      const pressure = this.pressure[point];
      const gap = points.gap[point] + dot3(points.normal, offset, relative, offset);
      result.totalArea += area;
      result.maximumGap = Math.max(result.maximumGap, gap);
      for (let axis = 0; axis < 3; axis += 1) {
        result.force[axis] += area * (pressure * points.normal[offset + axis] + this.shear[offset + axis]);
      }
      if (pressure > 0) {
        result.areaInContact += area;
        result.maximumPressure = Math.max(result.maximumPressure, pressure);
        result.maximumPenetration = Math.max(result.maximumPenetration, -gap);
        const shear = Math.hypot(this.shear[offset], this.shear[offset + 1], this.shear[offset + 2]);
        if (result.slidingFraction !== undefined && shear >= this.bound[point] * (1 - 1e-6)) result.slidingFraction += area;
      }
      contactPressure[points.owner[point]] = Math.max(contactPressure[points.owner[point]], pressure);
    }
    for (const result of results) {
      if (result.slidingFraction !== undefined && result.areaInContact > 0) result.slidingFraction /= result.areaInContact;
    }
    for (const { node, point, share } of points.targetPressure) contactPressure[node] += share * this.pressure[point];
    for (const { node, ends } of points.midsides) contactPressure[node] = (contactPressure[ends[0]] + contactPressure[ends[1]]) / 2;

    // Contact forces cancel between the parts, so adding them to the loads
    // leaves the balance of loads and reactions unchanged.
    const forces = this.applied.forces.map((value, dof) => value + this.forces[dof]);
    const contact: ContactDiagnostics = {
      formulation: "mortar-augmented-lagrangian",
      kinematics: "small_sliding",
      pairs: results,
      iterations: this.iterations,
      augmentations: this.augmentations,
      relativeResidual: this.relativeResidual,
      ...(this.warning ? { warning: this.warning } : {})
    };
    const finished = finishStaticSolve(system, { ...this.applied, forces }, this.displacement, {
      solverMode: "sparse",
      iterations: this.iterations,
      converged: this.warning === undefined,
      matrixRows: system.dofs,
      matrixNonZeros: system.stiffness.values.length,
      visualizationSmoothing: this.options.visualizationSmoothing
    });
    if (!finished.ok) return finished;
    return { ok: true, result: finished.result, diagnostics: { ...finished.diagnostics, contact }, contactPressure };
  }
}

/** Adds the contact stiffness to the reduced structural stiffness on one fixed pattern. */
class TangentAssembly {
  private readonly pattern: CsrMatrix;
  private readonly structural: Float64Array;
  /** For each constraint, the block of every pair of its nodes. */
  private readonly blocks: Int32Array[];
  /** Nine positions in the pattern per block, -1 where a support removes the unknown. */
  private readonly positions: Int32Array;
  private readonly diagonal: Int32Array;

  constructor(system: PreparedStaticLinearTetSystem, private readonly points: ContactPoints) {
    const { reducedStiffness: base, free, dofs } = system;
    const unknownOf = new Int32Array(dofs).fill(-1);
    free.forEach((dof, unknown) => { unknownOf[dof] = unknown; });
    const blockOf = new Map<number, number>();
    const nodeCount = dofs / 3;
    this.blocks = points.nodes.map((nodes) => {
      const blocks = new Int32Array(nodes.length * nodes.length);
      nodes.forEach((row, i) => nodes.forEach((column, j) => {
        const key = row * nodeCount + column;
        let block = blockOf.get(key);
        if (block === undefined) blockOf.set(key, (block = blockOf.size));
        blocks[i * nodes.length + j] = block;
      }));
      return blocks;
    });
    const added = new Map<number, number[]>();
    for (const key of blockOf.keys()) {
      const [row, column] = [Math.floor(key / nodeCount), key % nodeCount];
      for (let i = 0; i < 3; i += 1) {
        const unknownRow = unknownOf[row * 3 + i];
        if (unknownRow < 0) continue;
        let columns = added.get(unknownRow);
        if (!columns) added.set(unknownRow, (columns = []));
        for (let j = 0; j < 3; j += 1) if (unknownOf[column * 3 + j] >= 0) columns.push(unknownOf[column * 3 + j]);
      }
    }
    const rows = base.rowCount;
    const rowPtr = new Int32Array(rows + 1);
    const colInd: number[] = [];
    const structural: number[] = [];
    for (let row = 0; row < rows; row += 1) {
      const extra = added.get(row)?.sort((left, right) => left - right) ?? [];
      let next = 0;
      for (let entry = base.rowPtr[row]; entry <= base.rowPtr[row + 1]; entry += 1) {
        const column = entry < base.rowPtr[row + 1] ? base.colInd[entry] : rows;
        for (; next < extra.length && extra[next] <= column; next += 1) {
          const value = extra[next];
          if (value < column && value !== extra[next - 1]) {
            colInd.push(value);
            structural.push(0);
          }
        }
        if (column < rows) {
          colInd.push(column);
          structural.push(base.values[entry]);
        }
      }
      rowPtr[row + 1] = colInd.length;
    }
    this.structural = Float64Array.from(structural);
    this.pattern = { rowCount: rows, colCount: rows, rowPtr, colInd: Int32Array.from(colInd) as CsrMatrix["colInd"], values: new Float64Array(structural.length) };
    this.positions = new Int32Array(blockOf.size * 9).fill(-1);
    for (const [key, block] of blockOf) {
      const [row, column] = [Math.floor(key / nodeCount), key % nodeCount];
      for (let i = 0; i < 3; i += 1) {
        for (let j = 0; j < 3; j += 1) {
          const [r, c] = [unknownOf[row * 3 + i], unknownOf[column * 3 + j]];
          if (r >= 0 && c >= 0) this.positions[block * 9 + i * 3 + j] = this.find(r, c);
        }
      }
    }
    this.diagonal = Int32Array.from({ length: rows }, (_, row) => this.find(row, row));
  }

  matrix(problem: ContactProblem, touching: boolean, proximal: number): CsrMatrix {
    const { values } = this.pattern;
    values.set(this.structural);
    const { points } = this;
    const relative = problem.currentRelativeDisplacement();
    const tangent = new Float64Array(6);
    const component = [0, 1, 2, 1, 3, 4, 2, 4, 5];
    for (let point = 0; point < points.count; point += 1) {
      if (!problem.tangent(point, relative, touching, tangent)) continue;
      const weights = points.weights[point];
      const size = weights.length;
      const blocks = this.blocks[point];
      for (let i = 0; i < size; i += 1) {
        const rowWeight = points.area[point] * weights[i];
        for (let j = 0; j < size; j += 1) {
          const weight = rowWeight * weights[j];
          const block = blocks[i * size + j] * 9;
          for (let entry = 0; entry < 9; entry += 1) {
            const position = this.positions[block + entry];
            if (position >= 0) values[position] += weight * tangent[component[entry]];
          }
        }
      }
    }
    if (proximal > 0) for (const position of this.diagonal) values[position] += proximal * this.structural[position];
    return this.pattern;
  }

  private find(row: number, column: number): number {
    const { rowPtr, colInd } = this.pattern;
    let low = rowPtr[row];
    let high = rowPtr[row + 1] - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (colInd[middle] === column) return middle;
      if (colInd[middle] < column) low = middle + 1;
      else high = middle - 1;
    }
    return -1;
  }
}

function dot(left: Float64Array, right: Float64Array): number {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1) sum += left[index] * right[index];
  return sum;
}

function dot3(left: Float64Array, leftOffset: number, right: Float64Array, rightOffset: number): number {
  return left[leftOffset] * right[rightOffset] + left[leftOffset + 1] * right[rightOffset + 1] + left[leftOffset + 2] * right[rightOffset + 2];
}

function norm(vector: Float64Array): number {
  return Math.sqrt(dot(vector, vector));
}

function tooLarge(): { ok: false; error: CpuSolverError } {
  return failure("factor-exceeds-memory", "Contact needs the direct solver, and this model is too large for it. Use a coarser mesh.");
}

function failure(code: string, message: string): { ok: false; error: CpuSolverError } {
  return { ok: false, error: { code, message } };
}
