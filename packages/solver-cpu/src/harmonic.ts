import type { NormalizedOpenFEAModel } from "@openfea/core";
import { countNegativePivots, LinearSystem, nodesOfFreeDofs, stageHooks, type LinearSolverDiagnostics } from "./linear-system";
import { boundedStructuralMaxDofs, structuralDofCount, structuralDofLimitError } from "./limits";
import { interruptionError } from "./memory";
import { atAngle, cyclicPeak, cyclicVonMises } from "./cycle";
import { elasticSupportForce } from "./elastic-support";
import { recoverCyclicElementStress, recoverElementResults, type CyclicElementStress, type ElementResultRecovery } from "./recovery";
import { getNormalizedModel } from "./solver";
import { csrMatVec, type CsrMatrix } from "./sparse";
import { expandFreeVector, prepareStructuralSystem, type PreparedStructuralSystem } from "./structural-system";
import type { CpuSolverError, CpuSolverInput, CpuSolverOptions } from "./types";

/**
 * Steady vibration under loads that all vary as cos(2πft) with one phase.
 * Mode superposition: every mode up to `MODE_RANGE` times the highest swept
 * frequency is solved for. The higher modes enter together through a power
 * series in frequency whose first term is static, so the low-frequency end
 * equals the static solution exactly. Damping is one ratio of critical, the
 * same in every mode; the higher modes are taken as undamped, which matters
 * little this far below their resonances.
 */
export type HarmonicRequest = {
  boundaryConditions: string[];
  loads: string[];
  /** Shaking of the supports: acceleration amplitude in solver units. Displacements are then relative to the supports. */
  baseAcceleration?: [number, number, number];
  minimumHz: number;
  maximumHz: number;
  /** Evenly spaced frequencies; resonances are added between them. */
  pointCount?: number;
  dampingRatio: number;
  /** Frequencies to report whole fields at, besides the largest response. */
  fieldFrequenciesHz?: number[];
};

export type HarmonicPoint = {
  frequencyHz: number;
  /** Largest displacement magnitude any node reaches during a cycle. */
  peakDisplacement: number;
  peakNode: number;
};

export type HarmonicField = {
  frequencyHz: number;
  /** Displacement in phase with the load and a quarter cycle behind it: u(t) = real·cos ωt + quadrature·sin ωt. */
  real: Float64Array;
  quadrature: Float64Array;
  /** Largest displacement magnitude over a cycle, per node. */
  displacementAmplitude: Float64Array;
  /** Displacement at the moment the most mobile node is farthest out. */
  shape: Float64Array;
  /** Largest von Mises stress over a cycle, per node. */
  vonMisesAmplitude: Float64Array;
  /** Averaged nodal stress of the two parts, for measures on material interfaces. */
  stress: { real: NodalStress; quadrature: NodalStress };
  elementStress: CyclicElementStress;
  /** Force of the supports on each node, at the moment their total is largest. */
  reactionForce: Float64Array;
};

type NodalStress = Pick<ElementResultRecovery, "nodalStress" | "interfaceNodalStress">;

export type HarmonicDiagnostics = {
  dofs: number;
  freeDofs: number;
  totalMass: number;
  dampingRatio: number;
  modeFrequenciesHz: number[];
  /** Every mode below this frequency takes part dynamically. */
  modesCompleteToHz: number;
  linearSolver: LinearSolverDiagnostics;
  warning?: string;
};

export type HarmonicSolveResult =
  | { ok: true; points: HarmonicPoint[]; fields: HarmonicField[]; diagnostics: HarmonicDiagnostics }
  | { ok: false; error: CpuSolverError };

const MODE_RANGE = 2;
/**
 * Terms of the series 1/(1 − r²) = 1 + r² + r⁴ + … for the modes left out,
 * r being the swept over the natural frequency. What the series drops is at
 * most r⁸/(1 − r²), 0.5% of a mode's static share at r = 1/`MODE_RANGE`.
 */
const SERIES_TERMS = 4;
const MAX_MODES = 150;
const DEFAULT_POINTS = 120;
const TOLERANCE = 1e-8;

type Mode = { omega: number; vector: Float64Array; force: number };

export function solveHarmonicResponse(input: CpuSolverInput, request: HarmonicRequest, options: CpuSolverOptions = {}): HarmonicSolveResult {
  const invalid = invalidRequest(request);
  if (invalid) return invalid;
  const normalized = getNormalizedModel(input);
  if (!normalized.ok) return normalized;
  const { model } = normalized;
  const pushing = model.loads.find((load) => load.type === "bearingLoad" && request.loads.includes(load.name));
  if (pushing) {
    return failure("unsupported-model", `${pushing.name} is a bearing load, which can only push. A load that swings pulls half of the time. Use a force instead.`);
  }
  const dofs = structuralDofCount(model);
  const limitError = structuralDofLimitError(dofs, boundedStructuralMaxDofs(options.maxDofs, "factorization"));
  if (limitError) return { ok: false, error: limitError };
  const prepared = prepareStructuralSystem(model, request.boundaryConditions, request.loads, options.hooks, "Modal", undefined, options.kernel);
  if (!prepared.ok) return prepared;
  const { system } = prepared;
  if ([...system.constraints.values()].some((value) => value !== 0)) {
    return failure("unsupported-model", "A frequency response study cannot move a support by a set distance. Set the distance to zero, or use a fixed support.");
  }
  try {
    return respond(model, system, request, options);
  } catch (error) {
    const interrupted = interruptionError(error);
    if (!interrupted) throw error;
    return { ok: false, error: interrupted };
  }
}

function respond(model: NormalizedOpenFEAModel, system: PreparedStructuralSystem, request: HarmonicRequest, options: CpuSolverOptions): HarmonicSolveResult {
  const load = excitation(system, request.baseAcceleration);
  const completeToHz = MODE_RANGE * request.maximumHz;
  const shift = (2 * Math.PI * completeToHz) ** 2;
  const below = countNegativePivots(shifted(system.stiffness, system.mass, shift), system.free, options);
  options.hooks?.onProgress?.({ phase: "solve", completed: 0.3, total: 1 });

  const count = Math.min(below ?? MAX_MODES, MAX_MODES, system.free.length);
  const created = LinearSystem.create(system.stiffness, nodesOfFreeDofs(system.free), {
    linearSolver: "direct",
    modeCount: count,
    kernel: options.kernel,
    hooks: stageHooks(options.hooks, 0.3, 0.6)
  });
  if (!created.ok) return created;
  const linearSystem = created.system;
  try {
    if (linearSystem.singular) {
      return failure("insufficient-modal-constraints", "The part can still move as a whole. A frequency response study needs supports that hold it in every direction.");
    }
    const solved = count > 0
      ? linearSystem.sparseFactor!.eigen({
          operator: system.mass,
          count,
          tolerance: TOLERANCE,
          onProgress: (fraction) => {
            options.hooks?.onProgress?.({ phase: "solve", completed: 0.6 + 0.3 * fraction, total: 1 });
            return options.hooks?.shouldCancel?.() ?? false;
          }
        })
      : undefined;
    const modes: Mode[] = (solved?.vectors ?? []).slice(0, solved?.convergedCount).map((vector, index) => ({
      omega: 1 / Math.sqrt(solved!.values[index]),
      vector,
      force: dot(vector, load)
    }));
    const complete = below !== undefined && modes.length >= below;
    const statically = linearSystem.solve(load);
    if (!statically.ok) return statically;
    // What the static solution holds beyond the modes: the higher modes.
    const higher = [statically.solution];
    for (const { omega, vector, force } of modes) addScaled(higher[0], vector, -force / omega ** 2);
    // The series only converges when every mode left out lies above the sweep.
    while (complete && higher.length < SERIES_TERMS) {
      const next = linearSystem.solve(higher[higher.length - 1].map((value, index) => value * system.mass[index]));
      if (!next.ok) return next;
      // Rounding brings back a trace of the lowest modes, which the next term would magnify.
      for (const { vector } of modes) addScaled(next.solution, vector, -massProduct(vector, system.mass, next.solution));
      higher.push(next.solution);
    }

    const superposition = new Superposition(system, modes, higher, request.dampingRatio);
    const frequencies = sweepFrequencies(request, modes);
    const points = frequencies.map((frequencyHz, index) => {
      if (index % 10 === 0) options.hooks?.onProgress?.({ phase: "solve", completed: 0.9 + 0.1 * (index / frequencies.length), total: 1 });
      return superposition.peak(frequencyHz);
    });
    const largest = points.reduce((best, point) => (point.peakDisplacement > best.peakDisplacement ? point : best));
    const fields: HarmonicField[] = [];
    for (const frequencyHz of new Set([largest.frequencyHz, ...(request.fieldFrequenciesHz ?? [])])) {
      const field = recoverField(model, system, superposition, frequencyHz);
      if (!field.ok) return field;
      fields.push(field.field);
    }
    const highest = modes.length ? modes[modes.length - 1].omega / (2 * Math.PI) : 0;
    return {
      ok: true,
      points,
      fields,
      diagnostics: {
        dofs: model.counts.nodes * 3,
        freeDofs: system.free.length,
        totalMass: system.totalMass,
        dampingRatio: request.dampingRatio,
        modeFrequenciesHz: modes.map((mode) => mode.omega / (2 * Math.PI)),
        modesCompleteToHz: complete ? completeToHz : highest,
        linearSolver: linearSystem.diagnostics(),
        ...(complete ? {} : {
          warning: `Only the ${modes.length} lowest vibration shapes, up to ${highest.toPrecision(4)} Hz, were followed. ` +
            `Results above ${(highest / MODE_RANGE).toPrecision(4)} Hz are approximate. Lower the highest frequency.`
        })
      }
    };
  } finally {
    linearSystem.dispose();
  }
}

/** Evaluates the response at any frequency from the modes. */
class Superposition {
  constructor(
    private readonly system: PreparedStructuralSystem,
    private readonly modes: Mode[],
    /** Joint response of the higher modes, by power of ω². */
    private readonly higher: Float64Array[],
    private readonly dampingRatio: number
  ) {}

  /** Response on the free unknowns, split into the parts in phase with the load and a quarter cycle behind. */
  at(frequencyHz: number): { real: Float64Array; quadrature: Float64Array } {
    const omega = 2 * Math.PI * frequencyHz;
    const real = this.higher[0].slice();
    for (let power = 1; power < this.higher.length; power += 1) addScaled(real, this.higher[power], omega ** (2 * power));
    const quadrature = new Float64Array(real.length);
    for (const mode of this.modes) {
      const stiffness = mode.omega ** 2 - omega ** 2;
      const damping = 2 * this.dampingRatio * mode.omega * omega;
      const scale = mode.force / (stiffness ** 2 + damping ** 2);
      addScaled(real, mode.vector, scale * stiffness);
      addScaled(quadrature, mode.vector, scale * damping);
    }
    return { real, quadrature };
  }

  full(frequencyHz: number, dofs: number): { real: Float64Array; quadrature: Float64Array } {
    const { real, quadrature } = this.at(frequencyHz);
    return { real: expandFreeVector(dofs, this.system.free, real), quadrature: expandFreeVector(dofs, this.system.free, quadrature) };
  }

  peak(frequencyHz: number): HarmonicPoint {
    const { real, quadrature } = this.at(frequencyHz);
    const { free } = this.system;
    let peakDisplacement = -1;
    let peakNode = 0;
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    for (let index = 0; index < free.length;) {
      const node = Math.floor(free[index] / 3);
      a.fill(0);
      b.fill(0);
      for (; index < free.length && Math.floor(free[index] / 3) === node; index += 1) {
        a[free[index] % 3] = real[index];
        b[free[index] % 3] = quadrature[index];
      }
      const { length } = cyclicPeak(a, b);
      if (length > peakDisplacement) {
        peakDisplacement = length;
        peakNode = node;
      }
    }
    return { frequencyHz, peakDisplacement, peakNode };
  }
}

function recoverField(model: NormalizedOpenFEAModel, system: PreparedStructuralSystem, superposition: Superposition, frequencyHz: number):
  | { ok: true; field: HarmonicField }
  | { ok: false; error: CpuSolverError } {
  const { real, quadrature } = superposition.full(frequencyHz, model.counts.nodes * 3);
  const inPhase = recoverElementResults(model, real);
  if (!inPhase.ok) return inPhase;
  const behind = recoverElementResults(model, quadrature);
  if (!behind.ok) return behind;
  const elementStress = recoverCyclicElementStress(model, real, quadrature);
  if (!elementStress.ok) return elementStress;
  const nodes = model.counts.nodes;
  const displacementAmplitude = new Float64Array(nodes);
  const vonMisesAmplitude = new Float64Array(nodes);
  let largest = { length: 0, angle: 0 };
  for (let node = 0; node < nodes; node += 1) {
    const peak = cyclicPeak(real.subarray(node * 3, node * 3 + 3), quadrature.subarray(node * 3, node * 3 + 3));
    displacementAmplitude[node] = peak.length;
    if (peak.length > largest.length) largest = peak;
    vonMisesAmplitude[node] = cyclicVonMises(
      inPhase.nodalStress.subarray(node * 6, node * 6 + 6),
      behind.nodalStress.subarray(node * 6, node * 6 + 6)
    );
  }
  const { ok: _ok, ...elements } = elementStress;
  return {
    ok: true,
    field: {
      frequencyHz,
      real,
      quadrature,
      displacementAmplitude,
      shape: atAngle(real, quadrature, largest.angle),
      vonMisesAmplitude,
      stress: { real: inPhase, quadrature: behind },
      elementStress: elements,
      reactionForce: largestReaction(system, real, quadrature)
    }
  };
}

/** Supports carry the elastic force at the held unknowns, less the load applied there, and the force of any springs. */
function largestReaction(system: PreparedStructuralSystem, real: Float64Array, quadrature: Float64Array): Float64Array {
  const reaction = (displacement: Float64Array, load?: Float64Array) => {
    const elastic = csrMatVec(system.fullStiffness, displacement);
    const springs = elasticSupportForce(system.supportStiffness, displacement);
    const force = new Float64Array(elastic.length);
    for (const dof of system.constraints.keys()) force[dof] = elastic[dof] - (load?.[dof] ?? 0);
    if (springs) for (let dof = 0; dof < force.length; dof += 1) force[dof] += springs[dof];
    return force;
  };
  const inPhase = reaction(real, system.fullLoad);
  const behind = reaction(quadrature);
  return atAngle(inPhase, behind, cyclicPeak(total(inPhase), total(behind)).angle);
}

function total(force: Float64Array): [number, number, number] {
  const sum: [number, number, number] = [0, 0, 0];
  for (let dof = 0; dof < force.length; dof += 1) sum[dof % 3] += force[dof];
  return sum;
}

function excitation(system: PreparedStructuralSystem, baseAcceleration?: [number, number, number]): Float64Array {
  if (!baseAcceleration) return system.load;
  return system.load.map((value, index) => value - system.mass[index] * baseAcceleration[system.free[index] % 3]);
}

/** Even spacing plus each resonance and the flanks of its peak, which a coarse sweep would miss. */
function sweepFrequencies(request: HarmonicRequest, modes: Mode[]): number[] {
  const { minimumHz, maximumHz, dampingRatio } = request;
  const count = Math.max(2, Math.floor(request.pointCount ?? DEFAULT_POINTS));
  const frequencies = new Set(Array.from({ length: count }, (_, index) => minimumHz + ((maximumHz - minimumHz) * index) / (count - 1)));
  for (const { omega } of modes) {
    const natural = omega / (2 * Math.PI);
    // Displacement peaks at ω√(1 − 2ζ²) and falls to 1/√2 near ω(1 ± ζ).
    const peak = natural * Math.sqrt(Math.max(0, 1 - 2 * dampingRatio ** 2));
    for (const offset of [-3, -1, -0.5, 0, 0.5, 1, 3]) {
      const frequency = peak * (1 + offset * dampingRatio);
      if (frequency >= minimumHz && frequency <= maximumHz) frequencies.add(frequency);
    }
  }
  return [...frequencies].sort((left, right) => left - right);
}

function shifted(stiffness: CsrMatrix, mass: Float64Array, shift: number): CsrMatrix {
  const values = stiffness.values.slice();
  for (let row = 0; row < stiffness.rowCount; row += 1) {
    for (let entry = stiffness.rowPtr[row]; entry < stiffness.rowPtr[row + 1]; entry += 1) {
      if (stiffness.colInd[entry] === row) values[entry] -= shift * mass[row];
    }
  }
  return { ...stiffness, values };
}

function invalidRequest({ minimumHz, maximumHz, dampingRatio }: HarmonicRequest): HarmonicSolveResult | undefined {
  if (!(minimumHz >= 0) || !(maximumHz > minimumHz) || !Number.isFinite(maximumHz)) {
    return failure("invalid-frequency-range", "The highest frequency must be above the lowest, and neither can be negative.");
  }
  // Without damping the response at a resonance is infinite.
  if (!(dampingRatio > 0) || dampingRatio >= 1) return failure("invalid-damping-ratio", "The damping ratio must be above 0 and below 1.");
  return undefined;
}

function addScaled(target: Float64Array, source: Float64Array, scale: number): void {
  for (let index = 0; index < target.length; index += 1) target[index] += scale * source[index];
}

function massProduct(left: Float64Array, mass: Float64Array, right: Float64Array): number {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1) sum += left[index] * mass[index] * right[index];
  return sum;
}

function dot(left: ArrayLike<number>, right: ArrayLike<number>): number {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1) sum += left[index] * right[index];
  return sum;
}

function failure(code: string, message: string): { ok: false; error: CpuSolverError } {
  return { ok: false, error: { code, message } };
}
