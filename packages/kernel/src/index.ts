import type { KernelHelperStart } from "./helper";
import * as singleThreadedCode from "#code";
import { kernelMemoryBudget } from "./memory";

export type { KernelHelperStart } from "./helper";

const ABI_VERSION = 4;
const STATUS_OUT_OF_MEMORY = 1;
const STATUS_STOPPED = 2;
const STATUS_NOT_FINITE = 3;
const STATUS_MALFORMED = 5;
const FAULT_MEMORY = 1;
const PAGE_BYTES = 65_536;
const HELPER_STACK_BYTES = 1 << 20;

/**
 * A symmetric matrix in compressed sparse row form with both triangles stored.
 * Columns may come in any order. Two coupled nodes must name each other, but
 * single entries of their block may be left out where they are zero.
 */
export type SymmetricCsr = {
  rowCount: number;
  rowPtr: Int32Array;
  colInd: Int32Array;
  values: Float64Array;
};

/** A running helper thread. `terminate` must stop it without waiting for it. */
export type KernelHelper = { terminate(): void };
export type SpawnKernelHelper = (start: KernelHelperStart) => KernelHelper;

export type FactorPlan = {
  /** Bytes the numeric factor will occupy. */
  factorBytes: number;
  /** Nonzeros in L, excluding storage padding. */
  factorEntries: number;
  /** Floating-point operations of one factorization. */
  factorFlops: number;
  supernodes: number;
};

export type FactorInfo = {
  /** Equals the number of eigenvalues below the shift, by Sylvester's law of inertia. */
  negativePivots: number;
  /** Pivots that vanished relative to the matrix diagonal. Nonzero means singular. */
  perturbedPivots: number;
  /** Lowest-numbered unknown with a vanished pivot, or undefined. */
  firstPerturbedUnknown?: number;
  /** Smallest |pivot| / |diagonal| met. */
  minPivotRatio: number;
};

export type RefinedSolution = {
  solution: Float64Array;
  /** True ‖b − Ax‖₂ / ‖b‖₂. NaN, like the backward error, when the load or the solution is not finite. */
  relativeResidual: number;
  /** Normwise backward error ‖b − Ax‖∞ / (‖A‖∞‖x‖∞ + ‖b‖∞). */
  backwardError: number;
  refinementSteps: number;
};

export type EigenSolution = {
  /** Eigenvalues θ of A⁻¹B, largest first. */
  values: Float64Array;
  /** One vector per value, normalised in the inner product. */
  vectors: Float64Array[];
  /** ‖A⁻¹Bφ − θφ‖ / |θ| per pair, in the inner product. */
  residuals: Float64Array;
  /** Leading pairs that met the tolerance. */
  convergedCount: number;
  basisSize: number;
};

export type EigenRequest = {
  /** B of A⁻¹B: a diagonal, or a symmetric sparse matrix. */
  operator: Float64Array | SymmetricCsr;
  /** Inner-product matrix. Defaults to `operator`, which must then be positive. */
  innerProduct?: SymmetricCsr;
  count: number;
  /** Relative residual tolerance on θ. */
  tolerance?: number;
  /** Upper bound on the Krylov basis; the solver stops earlier once converged. */
  maxBasis?: number;
  onProgress?: KernelProgress;
};

/** The mesh behind a matrix, from which multigrid makes its coarse levels. */
export type NodeLayout = {
  /** Unknowns of a free node: three displacements, or one temperature. */
  fields: 1 | 3;
  /** `node * fields + axis` of every unknown. */
  unknowns: ArrayLike<number>;
  /** x, y, z per node. */
  coordinates: ArrayLike<number>;
  /** Per node the two ends of the edge it is the middle of, or -1 twice. Absent without mid-edge nodes. */
  ends?: Int32Array;
};

export type MultigridSolution = {
  solution: Float64Array;
  iterations: number;
  /** True ‖b − Ax‖ / ‖b‖. */
  relativeResidual: number;
  /** ‖b − Ax‖∞ / (‖A‖∞‖x‖∞ + ‖b‖∞), at rounding level where the residual cannot fall further. */
  backwardError: number;
  /** The residual met the tolerance, or is down to rounding. */
  converged: boolean;
};

export type MultigridRequest = {
  /** Residual to reach, relative to the right-hand side. Defaults to 1e-10. */
  tolerance?: number;
  maxIterations?: number;
  onProgress?: KernelProgress;
};

export type SolidElementBlock = {
  nodesPerElement: 4 | 10;
  /** Node indices, element by element. Tet10 mid-nodes follow edges 01, 12, 02, 03, 13, 23. */
  connectivity: Uint32Array;
  /** Row-major 6×6 elasticity matrix for strains (xx, yy, zz, xy, yz, xz) with engineering shears. */
  elasticity: ArrayLike<number>;
  /** Secant coefficient of thermal expansion, per kelvin. */
  thermalExpansion?: number;
  /**
   * Yield stress against equivalent plastic strain, joined by straight lines
   * and constant after the last point. The block stays elastic without it.
   */
  hardening?: ReadonlyArray<readonly [plasticStrain: number, stress: number]>;
};

/** Plastic strain at every quadrature point: one per Tet4, four per Tet10, element by element. */
export type PlasticState = {
  /** Six components per point, with engineering shears. */
  strain: Float64Array;
  equivalent: Float64Array;
};

export type SolidMesh = {
  /** x, y, z per node. */
  coordinates: Float64Array;
  blocks: SolidElementBlock[];
};

export class InvalidElementError extends Error {
  constructor(
    /** Position of the element, counted through all blocks in order. */
    readonly elementIndex: number
  ) {
    super(`Element ${elementIndex} is inverted or has zero volume.`);
    this.name = "InvalidElementError";
  }
}

export class KernelMemoryError extends Error {
  constructor(readonly requiredBytes: number) {
    super(`The numerical kernel could not get ${(requiredBytes / 2 ** 20).toFixed(0)} MB of memory from the browser.`);
    this.name = "KernelMemoryError";
  }
}

/** The caller's `onProgress` asked to stop. */
export class KernelStoppedError extends Error {
  constructor() {
    super("The kernel was asked to stop.");
    this.name = "KernelStoppedError";
  }
}

/**
 * The compiled code aborted because memory ran out where it cannot report it.
 * The kernel instance is unusable afterwards; create a new one.
 */
export class KernelTrapError extends Error {
  constructor(cause: unknown) {
    super("The numerical kernel ran out of memory.", { cause });
    this.name = "KernelTrapError";
  }
}

/**
 * The compiled code aborted for any other reason, which is a bug in it. The
 * kernel instance is unusable afterwards; create a new one.
 */
export class KernelFaultError extends Error {
  constructor(
    /** What went wrong and where in the sources, for a bug report. */
    readonly detail: string,
    cause?: unknown
  ) {
    super(`The solver stopped because of a fault in OpenFEA, not in your setup. Please report it: ${detail}`, { cause });
    this.name = "KernelFaultError";
  }
}

/** The kernel refused what it was given, because it would have read other memory or answered another question. */
export class KernelInputError extends Error {
  constructor(
    /** `not-finite` for a NaN or an infinite value, `malformed` for a wrong length or a broken matrix pattern. */
    readonly problem: "not-finite" | "malformed",
    message: string
  ) {
    super(message);
    this.name = "KernelInputError";
  }
}

/** Multigrid is no use for this matrix: it is too small, not positive definite, or has no coarser version. */
export class MultigridUnsuitableError extends Error {
  constructor() {
    super("The matrix is not suited to the multigrid solver.");
    this.name = "MultigridUnsuitableError";
  }
}

/**
 * Receives the finished fraction of one long call. Return
 * true to stop it. An exception stops it too, and is thrown again once the
 * kernel has returned. It runs inside a kernel call, so it must not call the
 * kernel.
 */
export type KernelProgress = (fraction: number) => boolean | void;

/** Imports of the compiled module that outlive a single call. */
type KernelHost = { onProgress?: KernelProgress; thrown?: { error: unknown } };

function hostImports(host: KernelHost): { host_progress(fraction: number): number } {
  return {
    // An exception must not leave through the compiled code: that would leave
    // its stack where it is, and helper threads at work on it.
    host_progress: (fraction) => {
      if (host.thrown) return 1;
      try {
        return host.onProgress?.(fraction) ? 1 : 0;
      } catch (error) {
        host.thrown = { error };
        return 1;
      }
    }
  };
}

type KernelExports = {
  memory?: WebAssembly.Memory;
  kernel_abi_version(): number;
  kernel_alloc(bytes: number): number;
  kernel_free(pointer: number, bytes: number): void;
  fault_watch(): void;
  fault_kind(): number;
  fault_text(): number;
  fault_text_length(): number;
  pool_threads(): number;
  pool_stop(): void;
  matrix_new(rows: number, entries: number): number;
  matrix_row_offsets(matrix: number): number;
  matrix_columns(matrix: number): number;
  matrix_values(matrix: number): number;
  matrix_check(matrix: number, out: number): number;
  matrix_apply(matrix: number, x: number, out: number): void;
  matrix_free(matrix: number): void;
  matrix_entries(matrix: number): number;
  solid_new(nodes: number): number;
  solid_coordinates(solid: number): number;
  solid_add_block(solid: number, nodesPerElement: number, elements: number, elasticity: number, expansion: number): number;
  solid_stiffness(solid: number): number;
  solid_geometric_stiffness(solid: number, displacement: number, temperatureChange: number): number;
  solid_thermal_load(solid: number, temperatureChange: number, load: number): number;
  solid_set_hardening(solid: number, block: number, curve: number, points: number): void;
  solid_plastic_update(solid: number, displacement: number, temperatureChange: number, load: number): number;
  solid_plastic_tangent(solid: number, displacement: number, temperatureChange: number): number;
  solid_plastic_commit(solid: number): void;
  solid_plastic_points(solid: number): number;
  solid_plastic_state(solid: number, out: number): void;
  solid_invalid_element(solid: number): number;
  solid_free(solid: number): void;
  ldlt_new(matrix: number, blockOf: number, blockCount: number, oneSided: number): number;
  ldlt_stats(ldlt: number, out: number): void;
  ldlt_factorize(ldlt: number, matrix: number): number;
  ldlt_info(ldlt: number, out: number): void;
  ldlt_solve(ldlt: number, rhs: number, count: number): void;
  ldlt_solve_refined(ldlt: number, matrix: number, b: number, x: number, maxSteps: number, out: number): void;
  ldlt_free(ldlt: number): void;
  multigrid_new(matrix: number, unknowns: number, fields: number, nodes: number, coordinates: number, ends: number, status: number): number;
  multigrid_info(multigrid: number, out: number): void;
  multigrid_solve(multigrid: number, b: number, x: number, tolerance: number, maxIterations: number, out: number): number;
  multigrid_free(multigrid: number): void;
  eigen_solve(
    ldlt: number, bMatrix: number, diagonal: number, innerMatrix: number, wanted: number, tolerance: number,
    maxBasis: number, values: number, residuals: number, vectors: number, basis: number
  ): number;
  __tls_size?: WebAssembly.Global;
  __tls_align?: WebAssembly.Global;
};

/** The exports with every trap passed to `onTrap`, which returns the error to throw. */
function guardExports(exports: WebAssembly.Exports, onTrap: (cause: unknown) => Error): KernelExports {
  const guarded = Object.entries(exports).map(([name, value]) => {
    if (typeof value !== "function") return [name, value];
    const call = value as (...values: number[]) => number;
    return [name, (...values: number[]) => {
      try {
        return call(...values);
      } catch (error) {
        // Not only a `RuntimeError`: browsers report an exhausted stack as other types.
        throw onTrap(error);
      }
    }];
  });
  return Object.fromEntries(guarded) as KernelExports;
}

/** Tells a lack of memory from a bug, by what the module recorded before it aborted. */
function trapError(exports: KernelExports, memory: WebAssembly.Memory, cause: unknown): Error {
  let detail = cause instanceof Error ? cause.message : String(cause);
  try {
    if (exports.fault_kind() === FAULT_MEMORY) return new KernelTrapError(cause);
    // Copied because a decoder refuses shared memory.
    const text = new Uint8Array(memory.buffer, exports.fault_text() >>> 0, exports.fault_text_length()).slice();
    if (text.length) detail = new TextDecoder().decode(text);
  } catch {
    // What the engine says has to do.
  }
  return new KernelFaultError(detail, cause);
}

/**
 * One instance of the numerical kernel. Calls are synchronous and block the
 * calling thread, so create it in a worker.
 */
export class Kernel {
  private readonly exports: KernelExports;
  private readonly memory: WebAssembly.Memory;
  private readonly helpers: KernelHelper[];
  private disposed = false;
  /** The kernel should not be asked for more than this in total. The browser may still give less. */
  readonly maxMemoryBytes: number;

  /** @internal Use `createKernel` or `createKernelSync`. */
  constructor(
    instance: WebAssembly.Instance,
    private readonly host: KernelHost,
    shared?: SharedKernelMemory,
    helpers: KernelHelper[] = []
  ) {
    const exports = instance.exports as unknown as KernelExports;
    this.memory = shared?.memory ?? exports.memory!;
    // Helpers may be parked inside the abandoned job; only termination frees them.
    this.exports = guardExports(instance.exports, (cause) => {
      this.disposed = true;
      for (const helper of this.helpers) helper.terminate();
      return trapError(exports, this.memory, cause);
    });
    this.maxMemoryBytes = shared?.maximumBytes ?? kernelMemoryBudget();
    this.helpers = helpers;
    const abi = this.exports.kernel_abi_version();
    if (abi !== ABI_VERSION) throw new Error(`OpenFEA kernel ABI ${abi} does not match its bindings (${ABI_VERSION}).`);
    this.exports.fault_watch();
  }

  /** Threads used by a solve, this one included. */
  get threadCount(): number {
    return this.exports.pool_threads();
  }

  get memoryBytes(): number {
    return this.memory.buffer.byteLength;
  }

  /**
   * Orders and analyses a matrix. `blockOf[i]` groups unknowns that share a
   * mesh node; grouping makes the ordering faster and the factor sparser.
   */
  analyze(matrix: SymmetricCsr, blockOf?: Int32Array | Uint32Array): SparseFactor {
    return new SparseFactor(this, matrix, blockOf);
  }

  /**
   * Prepares conjugate gradients with a multigrid preconditioner for a
   * positive definite matrix. Throws a `MultigridUnsuitableError` for one it
   * cannot help with.
   */
  createMultigrid(matrix: SymmetricCsr, nodes: NodeLayout, onProgress?: KernelProgress): Multigrid {
    return new Multigrid(this, matrix, nodes, onProgress);
  }

  /** Copies a tetrahedral solid mesh into the kernel for assembling its operators. */
  createSolid(mesh: SolidMesh): SolidOperators {
    return new SolidOperators(this, mesh);
  }

  /** Stops helper threads. The kernel and its factors are unusable afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.exports.pool_stop();
    for (const helper of this.helpers) helper.terminate();
  }

  /** False after `dispose` or a trap. */
  get usable(): boolean {
    return !this.disposed;
  }

  /** @internal Makes one long kernel call, reporting to `onProgress`. */
  run<T>(call: () => T, onProgress: KernelProgress | undefined): T {
    this.host.onProgress = onProgress;
    try {
      const result = call();
      if (this.host.thrown) throw this.host.thrown.error;
      return result;
    } finally {
      this.host.onProgress = undefined;
      this.host.thrown = undefined;
    }
  }

  /** @internal */
  get raw(): KernelExports {
    if (this.disposed) throw new Error("The OpenFEA kernel was disposed.");
    return this.exports;
  }

  // Memory growth detaches buffers, so views are created per use and never kept.
  // WebAssembly hands out addresses as signed integers: those past 2 GiB arrive negative.
  /** @internal */
  f64(pointer: number, length: number): Float64Array {
    return new Float64Array(this.memory.buffer, pointer >>> 0, length);
  }

  /** @internal */
  u32(pointer: number, length: number): Uint32Array {
    return new Uint32Array(this.memory.buffer, pointer >>> 0, length);
  }

  /** @internal Runs `use` with scratch memory of `bytes` that is freed afterwards. */
  withScratch<T>(bytes: number, use: (pointer: number) => T): T {
    const pointer = this.raw.kernel_alloc(bytes);
    if (pointer === 0) throw new KernelMemoryError(bytes);
    try {
      return use(pointer);
    } finally {
      if (!this.disposed) this.exports.kernel_free(pointer, bytes);
    }
  }

  /** @internal */
  uploadMatrix({ rowCount, rowPtr, colInd, values }: SymmetricCsr): number {
    const entries = rowPtr[rowCount];
    if (!(rowCount >= 0 && entries >= 0 && entries <= colInd.length && entries <= values.length)) {
      throw new KernelInputError("malformed", `A matrix of ${rowCount} rows has ${rowPtr.length} row pointers, ${colInd.length} columns and ${values.length} values.`);
    }
    const handle = this.raw.matrix_new(rowCount, entries);
    if (handle === 0) throw new KernelMemoryError(entries * 12);
    try {
      this.u32(this.exports.matrix_row_offsets(handle), rowCount + 1).set(rowPtr.subarray(0, rowCount + 1));
      this.u32(this.exports.matrix_columns(handle), entries).set(colInd.subarray(0, entries));
      this.f64(this.exports.matrix_values(handle), entries).set(values.subarray(0, entries));
      this.withScratch(8, (pointer) => {
        const problem = this.exports.matrix_check(handle, pointer);
        const [row, column] = this.u32(pointer, 2);
        if (problem === 1) throw new KernelInputError("malformed", `The entries of matrix row ${row} are out of order.`);
        if (problem === 2) throw new KernelInputError("malformed", `Matrix row ${row} has an entry in column ${column | 0}, outside the ${rowCount} columns.`);
      });
      return handle;
    } catch (error) {
      if (this.usable) this.exports.matrix_free(handle);
      throw error;
    }
  }

  /** @internal Copies a kernel matrix out and frees it. */
  downloadMatrix(handle: number, rowCount: number): SymmetricCsr {
    const entries = this.exports.matrix_entries(handle);
    // Indices stay below 2³¹, so reading them as signed integers is exact.
    const i32 = (pointer: number, length: number) => new Int32Array(this.memory.buffer, pointer >>> 0, length).slice();
    const matrix = {
      rowCount,
      rowPtr: i32(this.exports.matrix_row_offsets(handle), rowCount + 1),
      colInd: i32(this.exports.matrix_columns(handle), entries),
      values: this.f64(this.exports.matrix_values(handle), entries).slice()
    };
    this.exports.matrix_free(handle);
    return matrix;
  }
}

/** Global operators of a tetrahedral solid, three unknowns per node. */
export class SolidOperators {
  private readonly unknowns: number;
  private solid = 0;
  private yields = false;

  /** @internal Use `Kernel.createSolid`. */
  constructor(private readonly kernel: Kernel, mesh: SolidMesh) {
    this.unknowns = mesh.coordinates.length;
    const nodeCount = this.unknowns / 3;
    // Checked here because the kernel indexes memory with these numbers.
    if (!Number.isInteger(nodeCount)) throw new Error("Coordinates must hold x, y and z for every node.");
    for (const block of mesh.blocks) {
      if (block.elasticity.length !== 36) throw new Error("An elasticity matrix needs 36 entries.");
      if (block.connectivity.length % block.nodesPerElement !== 0) throw new Error("Connectivity ends inside an element.");
      if (block.connectivity.some((node) => node >= nodeCount)) throw new Error("Connectivity refers to a missing node.");
    }
    try {
      this.upload(mesh, nodeCount);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private upload(mesh: SolidMesh, nodeCount: number): void {
    const { kernel } = this;
    const { raw } = kernel;
    this.solid = raw.solid_new(nodeCount);
    kernel.f64(raw.solid_coordinates(this.solid), this.unknowns).set(mesh.coordinates);
    for (const block of mesh.blocks) {
      const connectivity = kernel.withScratch(36 * 8, (pointer) => {
        kernel.f64(pointer, 36).set(block.elasticity);
        const elements = block.connectivity.length / block.nodesPerElement;
        return raw.solid_add_block(this.solid, block.nodesPerElement, elements, pointer, block.thermalExpansion ?? 0);
      });
      kernel.u32(connectivity, block.connectivity.length).set(block.connectivity);
    }
    mesh.blocks.forEach(({ hardening }, index) => {
      if (!hardening) return;
      checkHardening(hardening);
      const curve = hardening.flat();
      kernel.withScratch(curve.length * 8, (pointer) => {
        kernel.f64(pointer, curve.length).set(curve);
        raw.solid_set_hardening(this.solid, index, pointer, hardening.length);
      });
      this.yields = true;
    });
  }

  /** Elastic stiffness ∫BᵀDB dV. The pattern keeps every coupled pair, zeros included. */
  stiffness(): SymmetricCsr {
    return this.take(this.kernel.raw.solid_stiffness(this.solid));
  }

  /**
   * Geometric stiffness of the stress state caused by `displacement`, less the
   * thermal strain of `temperatureChange` (one value per node) when given.
   */
  geometricStiffness(displacement: Float64Array, temperatureChange?: Float64Array): SymmetricCsr {
    return this.withFields(displacement, temperatureChange, (displacementAt, temperatureAt) =>
      this.take(this.kernel.raw.solid_geometric_stiffness(this.solid, displacementAt, temperatureAt)));
  }

  /**
   * Lets the materials yield in a load step that ends at `displacement`, and
   * returns the nodal forces ∫BᵀDεₚ dV that the plastic strain relieves. Every
   * call starts from the last committed step.
   */
  plasticUpdate(displacement: Float64Array, temperatureChange?: Float64Array): Float64Array {
    this.requireYielding();
    const { kernel, unknowns } = this;
    return this.withFields(displacement, temperatureChange, (displacementAt, temperatureAt) => kernel.withScratch(unknowns * 8, (forces) => {
      kernel.f64(forces, unknowns).fill(0);
      if (kernel.raw.solid_plastic_update(this.solid, displacementAt, temperatureAt, forces) !== 0) {
        throw new InvalidElementError(kernel.raw.solid_invalid_element(this.solid));
      }
      return kernel.f64(forces, unknowns).slice();
    }));
  }

  /** Values of the stiffness for small changes from `displacement`, in the pattern of `stiffness()`. */
  plasticTangent(displacement: Float64Array, temperatureChange?: Float64Array): Float64Array {
    this.requireYielding();
    const { kernel } = this;
    return this.withFields(displacement, temperatureChange, (displacementAt, temperatureAt) => {
      const matrix = kernel.raw.solid_plastic_tangent(this.solid, displacementAt, temperatureAt);
      if (matrix === 0) throw new InvalidElementError(kernel.raw.solid_invalid_element(this.solid));
      const values = kernel.f64(kernel.raw.matrix_values(matrix), kernel.raw.matrix_entries(matrix)).slice();
      kernel.raw.matrix_free(matrix);
      return values;
    });
  }

  /** Ends the load step at the last `plasticUpdate`. */
  plasticCommit(): void {
    this.requireYielding();
    this.kernel.raw.solid_plastic_commit(this.solid);
  }

  /** Plastic strain at the end of the last committed step. */
  plasticState(): PlasticState {
    this.requireYielding();
    const { kernel } = this;
    const points = kernel.raw.solid_plastic_points(this.solid);
    return kernel.withScratch(points * 7 * 8, (pointer) => {
      kernel.raw.solid_plastic_state(this.solid, pointer);
      const packed = kernel.f64(pointer, points * 7);
      const strain = new Float64Array(points * 6);
      const equivalent = new Float64Array(points);
      for (let point = 0; point < points; point += 1) {
        strain.set(packed.subarray(point * 7, point * 7 + 6), point * 6);
        equivalent[point] = packed[point * 7 + 6];
      }
      return { strain, equivalent };
    });
  }

  /** Nodal load ∫BᵀDαΔT dV equivalent to a nodal temperature change. */
  thermalLoad(temperatureChange: Float64Array): Float64Array {
    this.requireLength(temperatureChange, this.unknowns / 3);
    const { kernel, unknowns } = this;
    return kernel.withScratch((unknowns + unknowns / 3) * 8, (pointer) => {
      const temperatureAt = pointer + unknowns * 8;
      kernel.f64(pointer, unknowns).fill(0);
      kernel.f64(temperatureAt, unknowns / 3).set(temperatureChange);
      if (kernel.raw.solid_thermal_load(this.solid, temperatureAt, pointer) !== 0) {
        throw new InvalidElementError(kernel.raw.solid_invalid_element(this.solid));
      }
      return kernel.f64(pointer, unknowns).slice();
    });
  }

  dispose(): void {
    if (this.solid && this.kernel.usable) this.kernel.raw.solid_free(this.solid);
    this.solid = 0;
  }

  /** Places nodal fields in kernel memory; an absent temperature is passed as null. */
  private withFields<T>(displacement: Float64Array, temperatureChange: Float64Array | undefined, use: (displacement: number, temperature: number) => T): T {
    this.requireLength(displacement, this.unknowns);
    if (temperatureChange) this.requireLength(temperatureChange, this.unknowns / 3);
    const { kernel, unknowns } = this;
    return kernel.withScratch((unknowns + (temperatureChange?.length ?? 0)) * 8, (pointer) => {
      const temperatureAt = pointer + unknowns * 8;
      kernel.f64(pointer, unknowns).set(displacement);
      if (temperatureChange) kernel.f64(temperatureAt, temperatureChange.length).set(temperatureChange);
      return use(pointer, temperatureChange ? temperatureAt : 0);
    });
  }

  private requireYielding(): void {
    if (!this.yields) throw new Error("No block of this solid has a hardening curve.");
  }

  private take(matrix: number): SymmetricCsr {
    if (matrix === 0) throw new InvalidElementError(this.kernel.raw.solid_invalid_element(this.solid));
    return this.kernel.downloadMatrix(matrix, this.unknowns);
  }

  private requireLength(values: Float64Array, length: number): void {
    if (values.length !== length) throw new Error(`Expected ${length} nodal values, received ${values.length}.`);
  }
}

/** The kernel divides by the strain steps, and softening would break uniqueness. */
function checkHardening(curve: NonNullable<SolidElementBlock["hardening"]>): void {
  const valid = curve.length > 0 && curve[0][0] === 0 && curve[0][1] > 0 && curve.every(([strain, stress], index) =>
    Number.isFinite(strain) && Number.isFinite(stress) && (index === 0 || (strain > curve[index - 1][0] && stress >= curve[index - 1][1])));
  if (!valid) throw new Error("A hardening curve starts at zero plastic strain with a positive stress, and neither may decrease.");
}

/** LDLᵀ factorization of one sparsity pattern, reusable for new values and right-hand sides. */
export class SparseFactor {
  readonly plan: FactorPlan;
  readonly unknowns: number;
  private readonly entries: number;
  private matrix = 0;
  private ldlt = 0;
  private factorInfo?: FactorInfo;

  /** @internal Use `Kernel.analyze`. */
  constructor(private readonly kernel: Kernel, matrix: SymmetricCsr, blockOf?: Int32Array | Uint32Array) {
    this.unknowns = matrix.rowCount;
    this.entries = matrix.rowPtr[matrix.rowCount];
    if (blockOf) requireLength(blockOf, this.unknowns, "node numbers");
    this.matrix = kernel.uploadMatrix(matrix);
    try {
      this.plan = this.analyze(blockOf);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private analyze(blockOf: Int32Array | Uint32Array | undefined): FactorPlan {
    const { kernel, unknowns } = this;
    const { blocks, count } = denseBlocks(blockOf, unknowns);
    this.ldlt = kernel.withScratch(unknowns * 4 + 8, (pointer) => {
      kernel.u32(pointer, unknowns).set(blocks);
      const oneSidedAt = pointer + unknowns * 4;
      const ldlt = kernel.raw.ldlt_new(this.matrix, pointer, count, oneSidedAt);
      if (ldlt === 0) {
        const [row, column] = Array.from(kernel.u32(oneSidedAt, 2), (block) => blocks.indexOf(block));
        throw new KernelInputError("malformed", `The matrix is not symmetric: the node of unknown ${row} is coupled to that of unknown ${column}, but not the other way round.`);
      }
      return ldlt;
    });
    return kernel.withScratch(32, (pointer) => {
      kernel.raw.ldlt_stats(this.ldlt, pointer);
      const [factorBytes, factorEntries, factorFlops, supernodes] = kernel.f64(pointer, 4);
      return { factorBytes, factorEntries, factorFlops, supernodes };
    });
  }

  /** Factors the analysed matrix, or the same pattern with new `values`. */
  factorize(values?: Float64Array, onProgress?: KernelProgress): FactorInfo {
    const kernel = this.kernel;
    if (values) {
      if (values.length < this.entries) throw new KernelInputError("malformed", "Factor values do not match the analysed pattern.");
      kernel.f64(kernel.raw.matrix_values(this.matrix), this.entries).set(values.subarray(0, this.entries));
    }
    this.factorInfo = undefined;
    const status = kernel.run(() => kernel.raw.ldlt_factorize(this.ldlt, this.matrix), onProgress);
    if (status === STATUS_OUT_OF_MEMORY) throw new KernelMemoryError(this.plan.factorBytes);
    if (status === STATUS_STOPPED) throw new KernelStoppedError();
    if (status === STATUS_NOT_FINITE) throw new KernelInputError("not-finite", "The matrix holds a value that is not a finite number.");
    this.factorInfo = kernel.withScratch(32, (pointer) => {
      kernel.raw.ldlt_info(this.ldlt, pointer);
      const [negativePivots, perturbedPivots, first, minPivotRatio] = kernel.f64(pointer, 4);
      return {
        negativePivots,
        perturbedPivots,
        ...(first >= 0 ? { firstPerturbedUnknown: first } : {}),
        minPivotRatio
      };
    });
    return this.factorInfo;
  }

  get info(): FactorInfo | undefined {
    return this.factorInfo;
  }

  /** Solves with iterative refinement and reports the true residual, NaN when `rhs` is not finite. */
  solveRefined(rhs: Float64Array, maxSteps = 3): RefinedSolution {
    this.requireFactor();
    requireLength(rhs, this.unknowns, "loads");
    const { kernel, unknowns } = this;
    return kernel.withScratch(unknowns * 16 + 32, (pointer) => {
      kernel.f64(pointer, unknowns).set(rhs);
      const x = pointer + unknowns * 8;
      const out = x + unknowns * 8;
      kernel.raw.ldlt_solve_refined(this.ldlt, this.matrix, pointer, x, maxSteps, out);
      const [relativeResidual, backwardError, refinementSteps] = kernel.f64(out, 3);
      return { solution: kernel.f64(x, unknowns).slice(), relativeResidual, backwardError, refinementSteps };
    });
  }

  /** Solves one or more right-hand sides without refinement. */
  solve(rightHandSides: Float64Array[]): Float64Array[] {
    this.requireFactor();
    const { kernel, unknowns } = this;
    const count = rightHandSides.length;
    if (count === 0) return [];
    for (const rhs of rightHandSides) requireLength(rhs, unknowns, "loads");
    return kernel.withScratch(unknowns * count * 8, (pointer) => {
      const view = kernel.f64(pointer, unknowns * count);
      rightHandSides.forEach((rhs, index) => view.set(rhs, index * unknowns));
      kernel.raw.ldlt_solve(this.ldlt, pointer, count);
      const solved = kernel.f64(pointer, unknowns * count);
      return rightHandSides.map((_, index) => solved.slice(index * unknowns, (index + 1) * unknowns));
    });
  }

  /** Largest eigenvalues of A⁻¹B, where A is the factored matrix. */
  eigen(request: EigenRequest): EigenSolution {
    this.requireFactor();
    const { kernel, unknowns } = this;
    for (const matrix of [request.operator, request.innerProduct]) {
      if (matrix instanceof Float64Array) requireLength(matrix, unknowns, "diagonal entries");
      else if (matrix && matrix.rowCount !== unknowns) throw new KernelInputError("malformed", `A matrix of ${matrix.rowCount} rows does not fit the ${unknowns} unknowns.`);
    }
    if (!(Number.isInteger(request.count) && request.count >= 0)) throw new KernelInputError("malformed", `${request.count} is not a number of eigenvectors.`);
    const count = Math.min(request.count, unknowns);
    const maxBasis = Math.min(request.maxBasis ?? Math.max(10 * count, 240), unknowns);
    const operatorMatrix = request.operator instanceof Float64Array ? 0 : kernel.uploadMatrix(request.operator);
    let innerMatrix = 0;
    try {
      innerMatrix = request.innerProduct ? kernel.uploadMatrix(request.innerProduct) : 0;
      const header = count * 2 + 2;
      const diagonalLength = request.operator instanceof Float64Array ? unknowns : 0;
      return kernel.withScratch((header + diagonalLength + count * unknowns) * 8, (pointer) => {
        const residualsAt = pointer + count * 8;
        const basisAt = pointer + count * 16;
        const diagonalAt = pointer + header * 8;
        const vectorsAt = diagonalAt + diagonalLength * 8;
        kernel.f64(pointer, header).fill(0);
        if (request.operator instanceof Float64Array) kernel.f64(diagonalAt, unknowns).set(request.operator);
        const convergedCount = kernel.run(() => kernel.raw.eigen_solve(
          this.ldlt, operatorMatrix, diagonalLength ? diagonalAt : 0, innerMatrix, count,
          request.tolerance ?? 1e-8, maxBasis, pointer, residualsAt, vectorsAt, basisAt
        ), request.onProgress);
        if (convergedCount === -1) throw new KernelStoppedError();
        if (convergedCount === -2) throw new KernelMemoryError(2 * maxBasis * unknowns * 8);
        if (convergedCount < 0) throw new KernelInputError("not-finite", "A matrix of the eigenvalue problem holds a value that is not a finite number.");
        const [basisSize, returned] = kernel.f64(basisAt, 2);
        const vectors = kernel.f64(vectorsAt, returned * unknowns);
        return {
          values: kernel.f64(pointer, returned).slice(),
          residuals: kernel.f64(residualsAt, returned).slice(),
          vectors: Array.from({ length: returned }, (_, index) => vectors.slice(index * unknowns, (index + 1) * unknowns)),
          convergedCount,
          basisSize
        };
      });
    } finally {
      if (operatorMatrix && kernel.usable) kernel.raw.matrix_free(operatorMatrix);
      if (innerMatrix && kernel.usable) kernel.raw.matrix_free(innerMatrix);
    }
  }

  dispose(): void {
    if (this.ldlt && this.kernel.usable) this.kernel.raw.ldlt_free(this.ldlt);
    if (this.matrix && this.kernel.usable) this.kernel.raw.matrix_free(this.matrix);
    this.ldlt = 0;
    this.matrix = 0;
    this.factorInfo = undefined;
  }

  private requireFactor(): void {
    if (!this.factorInfo) throw new Error("Call factorize() before solving.");
  }
}

/**
 * Conjugate gradients with a multigrid preconditioner, reusable for further
 * right-hand sides. It takes two to three times the memory of the matrix.
 */
export class Multigrid {
  readonly unknowns: number;
  /** Levels, the finest and the factorized coarsest one included. */
  readonly levels: number;
  /**
   * Smallest pivot of the coarsest level relative to its diagonal. Free motion
   * of a whole body leaves one near 1e-13; it is 0 for a matrix that is not
   * positive definite.
   */
  readonly minPivotRatio: number;
  private readonly matrixBytes: number;
  private multigrid = 0;

  /** @internal Use `Kernel.createMultigrid`. */
  constructor(private readonly kernel: Kernel, matrix: SymmetricCsr, nodes: NodeLayout, onProgress: KernelProgress | undefined) {
    this.unknowns = matrix.rowCount;
    this.matrixBytes = matrix.rowPtr[matrix.rowCount] * 12;
    requireLength(nodes.unknowns, this.unknowns, "node numbers");
    const nodeCount = nodes.coordinates.length / 3;
    if (!Number.isInteger(nodeCount)) throw new KernelInputError("malformed", "Coordinates must hold x, y and z for every node.");
    if (nodes.ends) requireLength(nodes.ends, nodeCount * 2, "edge ends");
    this.multigrid = kernel.withScratch(nodeCount * 32 + this.unknowns * 4 + 4, (coordinates) => {
      const ends = coordinates + nodeCount * 24;
      const unknowns = ends + nodeCount * 8;
      const status = unknowns + this.unknowns * 4;
      kernel.f64(coordinates, nodeCount * 3).set(nodes.coordinates);
      // As unsigned numbers -1 is the kernel's mark for "none".
      if (nodes.ends) kernel.u32(ends, nodeCount * 2).set(nodes.ends);
      else kernel.u32(ends, nodeCount * 2).fill(-1);
      kernel.u32(unknowns, this.unknowns).set(nodes.unknowns);
      // The call takes the matrix over, whatever comes of it.
      const uploaded = kernel.uploadMatrix(matrix);
      const multigrid = kernel.run(() => kernel.raw.multigrid_new(uploaded, unknowns, nodes.fields, nodeCount, coordinates, ends, status), onProgress);
      if (multigrid === 0) this.fail(kernel.u32(status, 1)[0]);
      return multigrid;
    });
    [this.levels, this.minPivotRatio] = kernel.withScratch(16, (pointer) => {
      kernel.raw.multigrid_info(this.multigrid, pointer);
      return kernel.f64(pointer, 2).slice();
    });
  }

  /** Solves from zero. A solution that did not converge is returned as such. */
  solve(rhs: Float64Array, { tolerance = 1e-10, maxIterations = 500, onProgress }: MultigridRequest = {}): MultigridSolution {
    if (!this.multigrid) throw new Error("The multigrid solver was disposed.");
    requireLength(rhs, this.unknowns, "loads");
    if (!(tolerance > 0 && tolerance < 1)) throw new KernelInputError("malformed", `${tolerance} is not a tolerance between 0 and 1.`);
    const { kernel, unknowns } = this;
    return kernel.withScratch(unknowns * 16 + 32, (pointer) => {
      const x = pointer + unknowns * 8;
      const out = x + unknowns * 8;
      kernel.f64(pointer, unknowns).set(rhs);
      const status = kernel.run(() => kernel.raw.multigrid_solve(this.multigrid, pointer, x, tolerance, maxIterations, out), onProgress);
      if (status !== 0) this.fail(status);
      const [relativeResidual, backwardError, iterations, converged] = kernel.f64(out, 4);
      return { solution: kernel.f64(x, unknowns).slice(), iterations, relativeResidual, backwardError, converged: converged !== 0 };
    });
  }

  dispose(): void {
    if (this.multigrid && this.kernel.usable) this.kernel.raw.multigrid_free(this.multigrid);
    this.multigrid = 0;
  }

  private fail(status: number): never {
    if (status === STATUS_OUT_OF_MEMORY) throw new KernelMemoryError(2 * this.matrixBytes);
    if (status === STATUS_STOPPED) throw new KernelStoppedError();
    if (status === STATUS_NOT_FINITE) throw new KernelInputError("not-finite", "The matrix holds a value that is not a finite number.");
    if (status === STATUS_MALFORMED) throw new KernelInputError("malformed", "The nodes do not fit the matrix, or a mid-edge node has no corners.");
    throw new MultigridUnsuitableError();
  }
}

function requireLength(values: ArrayLike<number>, length: number, what: string): void {
  if (values.length !== length) throw new KernelInputError("malformed", `Expected ${length} ${what}, received ${values.length}.`);
}

/** Renumbers arbitrary block ids to 0..count-1 in order of first appearance. */
function denseBlocks(blockOf: Int32Array | Uint32Array | undefined, unknowns: number): { blocks: Uint32Array; count: number } {
  const blocks = new Uint32Array(unknowns);
  if (!blockOf) {
    for (let index = 0; index < unknowns; index += 1) blocks[index] = index;
    return { blocks, count: unknowns };
  }
  const renumbered = new Map<number, number>();
  let previousId = -1;
  let previousBlock = -1;
  for (let index = 0; index < unknowns; index += 1) {
    const id = blockOf[index];
    if (id !== previousId) {
      let block = renumbered.get(id);
      if (block === undefined) {
        block = renumbered.size;
        renumbered.set(id, block);
      }
      previousId = id;
      previousBlock = block;
    }
    blocks[index] = previousBlock;
  }
  return { blocks, count: renumbered.size };
}

let singleThreadedModule: WebAssembly.Module | undefined;

/**
 * Takes the compiled single-threaded code from the program, which has it as a
 * file of its own. With the import condition `openfea-host` the package holds
 * no code, and nothing works before this.
 */
export function setKernelModule(module: WebAssembly.Module): void {
  singleThreadedModule = module;
}

/**
 * Makes `createKernelSync`, and with it every solver, usable where the
 * compiled code ships as a file: a web build. Elsewhere it does nothing.
 */
export async function loadKernel(): Promise<void> {
  if (singleThreadedCode.url) singleThreadedModule ??= await WebAssembly.compile(await codeOf(singleThreadedCode));
}

/** Compiles and starts a single-threaded kernel without yielding. */
export function createKernelSync(): Kernel {
  if (!singleThreadedModule && !singleThreadedCode.base64) throw new Error("The numerical kernel is not loaded. Await loadKernel() or call setKernelModule() first.");
  singleThreadedModule ??= new WebAssembly.Module(decodeBase64(singleThreadedCode.base64));
  const host: KernelHost = {};
  return new Kernel(new WebAssembly.Instance(singleThreadedModule, { env: hostImports(host) }), host);
}

export type CreateKernelOptions = {
  /** Total threads wanted, the caller included. Values below 2 stay single-threaded. */
  threads?: number;
  /** Starts a worker that calls `runKernelHelper` with the given message. */
  spawnHelper?: SpawnKernelHelper;
  /** How long to wait for helpers before continuing with those that arrived. */
  helperTimeoutMs?: number;
};

/**
 * Starts a kernel, multithreaded when the host supports shared memory and
 * supplies `spawnHelper`. Falls back to one thread rather than failing.
 */
export async function createKernel(options: CreateKernelOptions = {}): Promise<Kernel> {
  // Solvers start a single-threaded kernel of their own when this one fails.
  await loadKernel();
  const helperCount = Math.max(0, Math.floor(options.threads ?? 1) - 1);
  if (helperCount === 0 || !options.spawnHelper || !sharedMemoryAvailable()) return createKernelSync();
  const shared = allocateSharedMemory();
  if (!shared) return createKernelSync();
  const { memory } = shared;
  const module = await WebAssembly.compile(await codeOf(await import("./generated/threads")));
  const host: KernelHost = {};
  const instance = await WebAssembly.instantiate(module, { env: { memory, ...hostImports(host) } });
  const exports = instance.exports as unknown as KernelExports;
  const tlsBytes = Number(exports.__tls_size?.value ?? 0);
  const helpers: KernelHelper[] = [];
  const kernel = new Kernel(instance, host, shared, helpers);
  for (let index = 0; index < helperCount; index += 1) {
    // Stack grows down from its top; thread-local storage sits above it.
    const block = exports.kernel_alloc(HELPER_STACK_BYTES + tlsBytes + 256);
    if (block === 0) break;
    const stackTop = (block + HELPER_STACK_BYTES) & ~15;
    const tlsBase = (stackTop + 127) & ~127;
    try {
      helpers.push(options.spawnHelper({ module, memory, stackTop, tlsBase }));
    } catch {
      break; // The platform refuses another worker; use those that started.
    }
  }
  const deadline = Date.now() + (options.helperTimeoutMs ?? 5_000);
  while (kernel.threadCount <= helpers.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  if (kernel.threadCount <= helpers.length) {
    // A helper that joins later would desynchronise a running job, so give up on threads.
    kernel.dispose();
    return createKernelSync();
  }
  return kernel;
}

function sharedMemoryAvailable(): boolean {
  if (typeof SharedArrayBuffer === "undefined") return false;
  const isolated = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated;
  return isolated !== false;
}

type SharedKernelMemory = { memory: WebAssembly.Memory; maximumBytes: number };

function allocateSharedMemory(): SharedKernelMemory | undefined {
  // Shared memory reserves its maximum up front; some devices refuse 4 GiB.
  for (const gibibytes of [4, 2, 1, 0.5]) {
    const maximumBytes = gibibytes * 2 ** 30;
    if (maximumBytes > kernelMemoryBudget()) continue;
    try {
      return { memory: new WebAssembly.Memory({ initial: 32, maximum: maximumBytes / PAGE_BYTES, shared: true }), maximumBytes };
    } catch {
      continue;
    }
  }
  return undefined;
}

async function codeOf(code: { base64: string; url: string | undefined }): Promise<BufferSource> {
  if (!code.url) return decodeBase64(code.base64);
  const response = await fetch(code.url);
  if (!response.ok) throw new Error(`The numerical kernel could not be loaded (HTTP ${response.status}).`);
  return response.arrayBuffer();
}

function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
