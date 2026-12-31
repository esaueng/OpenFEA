import { type NormalizedOpenFEAModel } from "@openfea/core";
import { recoverElementResults } from "./recovery";
import { dynamicCoreResultFromSolve } from "./results";
import { directUnlessIterative, LinearSystem, nodesOfFreeDofs } from "./linear-system";
import { boundedStructuralMaxDofs, structuralDofCount, structuralDofLimitError } from "./limits";
import {
  assembleNodalForcesWithDiagnostics,
  elementNodeCountForBlock,
  getNormalizedModel,
  hasAdvancedLoadPrimitives,
  maxAbs
} from "./solver";
import {
  csrMatVec,
  reduceCsrRhs,
  type ConjugateGradientConvergenceSample,
  type CsrMatrix
} from "./sparse";
import { SPARSE_ALGEBRA_POLICY } from "./sparse-policy";
import { expandFreeVector, prepareStructuralSystem, type PreparedStructuralSystem } from "./structural-system";
import { solveModalSubspace } from "./modal";
import { StressHistory } from "./stress-history";
import {
  boundedTimeStepSeconds,
  timeHasReachedTarget,
  timeIsBeforeTarget,
  timeValuesMatch
} from "./time-policy";
import type {
  CpuSolverError,
  CpuSolverInput,
  DynamicLoadProfile,
  DynamicResultField,
  DynamicTet4CpuResult,
  DynamicTet4CpuDiagnostics,
  DynamicTet4CpuFrame,
  DynamicTet4CpuOptions,
  DynamicTet4CpuSolveResult
} from "./types";

const DEFAULT_END_TIME_SECONDS = 0.1;
const DEFAULT_TIME_STEP_SECONDS = 0.005;
const DEFAULT_OUTPUT_INTERVAL_SECONDS = 0.005;
const DEFAULT_DAMPING_RATIO = 0.02;
const DEFAULT_MAX_FRAMES = 10000;
/** Frames stored besides the output times: largest displacement, highest stress and, where strengths differ, lowest safety factor. */
const PEAK_FRAMES = 3;

type DynamicSettings = {
  startTime: number;
  endTime: number;
  timeStep: number;
  outputInterval: number;
  dampingRatio: number;
  rayleighAlpha?: number;
  rayleighBeta?: number;
  loadProfile: Exclude<DynamicLoadProfile, "quasiStatic" | "sinusoidal">;
  maxFrames: number;
};

type ReducedSystem = PreparedStructuralSystem;

export type DynamicLoadCaseInput = { id: string; stepIndex: number };
export type DynamicLoadCaseSolve = { id: string; result: DynamicTet4CpuResult; diagnostics: DynamicTet4CpuDiagnostics };
export type DynamicLoadCaseBatchSolveResult =
  | { ok: true; cases: DynamicLoadCaseSolve[] }
  | { ok: false; error: CpuSolverError; caseId?: string; diagnostics?: Partial<DynamicTet4CpuDiagnostics> };

export function solveDynamicLinearTetMDOF(
  input: CpuSolverInput,
  options: DynamicTet4CpuOptions = {}
): DynamicTet4CpuSolveResult {
  return solveDynamicMdofTet4Cpu(input, options);
}

export function solveDynamicMdofTet4Cpu(
  input: CpuSolverInput,
  options: DynamicTet4CpuOptions = {}
): DynamicTet4CpuSolveResult {
  const modelResult = getNormalizedModel(input);
  if (!modelResult.ok) return { ok: false, error: modelResult.error };
  const model = modelResult.model;
  const dofs = structuralDofCount(model);
  const maxDofs = boundedStructuralMaxDofs(options.maxDofs, "factorization");
  const limitError = structuralDofLimitError(dofs, maxDofs);
  if (limitError) return { ok: false, error: limitError, diagnostics: { dofs } };
  const settings = dynamicSettings(model, options);
  if (settings.endTime <= settings.startTime) {
    return failure("invalid-time-range", "The end time must be after the start time.");
  }
  const expectedFrameCount = estimateFrameCount(settings);
  if (expectedFrameCount > settings.maxFrames) {
    return failure("too-many-frames", `This run would save ${expectedFrameCount} moments, more than the ${settings.maxFrames} allowed. Use a longer output interval.`);
  }

  const step = model.steps[options.stepIndex ?? 0];
  if (!step || (step.type !== "staticLinear" && step.type !== "dynamicLinear")) {
    return failure("invalid-step", "Selected dynamic step must be staticLinear or dynamicLinear.");
  }

  const hooks = options.hooks;
  const prepared = prepareStructuralSystem(model, step.boundaryConditions, step.loads, hooks, "Dynamic", undefined, options.kernel);
  if (!prepared.ok) return prepared;
  const effectiveSystems = new EffectiveSystems(prepared.system, options);
  try {
    return solveDynamicPreparedSystem(model, prepared.system, settings, options, effectiveSystems);
  } finally {
    effectiveSystems.dispose();
  }
}

/** Batch dynamic cases share K/M and supports while every case starts from rest. */
export function solveDynamicLinearTetLoadCases(
  input: CpuSolverInput,
  cases: DynamicLoadCaseInput[],
  options: DynamicTet4CpuOptions = {},
  onCaseComplete?: (solved: DynamicLoadCaseSolve) => void,
  retainCompletedCases = true
): DynamicLoadCaseBatchSolveResult {
  const modelResult = getNormalizedModel(input);
  if (!modelResult.ok) return { ok: false, error: modelResult.error };
  const model = modelResult.model;
  const dofs = structuralDofCount(model);
  const maxDofs = boundedStructuralMaxDofs(options.maxDofs, "factorization");
  const limitError = structuralDofLimitError(dofs, maxDofs);
  if (limitError) return { ok: false, error: limitError, diagnostics: { dofs } };
  if (!cases.length) return { ok: false, error: { code: "missing-load-cases", message: "At least one enabled dynamic load case is required." } };
  const steps = cases.map((loadCase) => ({ loadCase, step: model.steps[loadCase.stepIndex] }));
  if (steps.some(({ step }) => step?.type !== "dynamicLinear")) {
    return { ok: false, error: { code: "invalid-step", message: "Every dynamic load case must reference a dynamicLinear step." } };
  }
  const dynamicSteps = steps as Array<{ loadCase: DynamicLoadCaseInput; step: Extract<NormalizedOpenFEAModel["steps"][number], { type: "dynamicLinear" }> }>;
  const firstStep = dynamicSteps[0]!.step;
  if (dynamicSteps.some(({ step }) => !sameStrings(step.boundaryConditions, firstStep.boundaryConditions))) {
    return { ok: false, error: { code: "case-support-mismatch", message: "Dynamic load cases must share identical supports." } };
  }
  if (dynamicSteps.some(({ step }) => !sameDynamicStepSettings(step, firstStep))) {
    return { ok: false, error: { code: "case-solver-settings-mismatch", message: "Dynamic load cases must share identical time integration and damping settings." } };
  }
  const prepared = prepareStructuralSystem(model, firstStep.boundaryConditions, firstStep.loads, options.hooks, "Dynamic", undefined, options.kernel);
  if (!prepared.ok) return prepared;
  const sharedSettings = dynamicSettings(model, { ...options, stepIndex: cases[0]!.stepIndex });
  const sharedDamping = resolveRayleighDamping(prepared.system, sharedSettings, options);
  const solvedCases: DynamicLoadCaseSolve[] = [];
  const effectiveSystems = new EffectiveSystems(prepared.system, options);
  try {
    for (const { loadCase, step } of dynamicSteps) {
      const loadAssembly = assembleNodalForcesWithDiagnostics(model, step.loads);
      if (!loadAssembly.ok) return { ok: false, error: loadAssembly.error, caseId: loadCase.id };
      const fullLoad = loadAssembly.forces;
      const system: PreparedStructuralSystem = {
        ...prepared.system,
        fullLoad,
        load: reduceCsrRhs(prepared.system.fullStiffness, fullLoad, prepared.system.free, prepared.system.constraints),
        loadAssembly: hasAdvancedLoadPrimitives(model, step.loads) ? loadAssembly.diagnostics : undefined
      };
      const settings = dynamicSettings(model, { ...options, stepIndex: loadCase.stepIndex });
      const solved = solveDynamicPreparedSystem(model, system, settings, { ...options, stepIndex: loadCase.stepIndex }, effectiveSystems, sharedDamping);
      if (!solved.ok) return { ...solved, caseId: loadCase.id };
      const entry = { id: loadCase.id, result: solved.result, diagnostics: solved.diagnostics };
      onCaseComplete?.(entry);
      if (retainCompletedCases) solvedCases.push(entry);
    }
  } finally {
    effectiveSystems.dispose();
  }
  return { ok: true, cases: solvedCases };
}

function solveDynamicPreparedSystem(
  model: NormalizedOpenFEAModel,
  system: PreparedStructuralSystem,
  settings: DynamicSettings,
  options: DynamicTet4CpuOptions,
  effectiveSystems: EffectiveSystems,
  sharedDamping?: RayleighResolution
): DynamicTet4CpuSolveResult {
  if (settings.endTime <= settings.startTime) return failure("invalid-time-range", "The end time must be after the start time.");
  const expectedFrameCount = estimateFrameCount(settings);
  if (expectedFrameCount > settings.maxFrames) {
    return failure("too-many-frames", `This run would save ${expectedFrameCount} moments, more than the ${settings.maxFrames} allowed. Use a longer output interval.`);
  }
  const hooks = options.hooks;
  const free = system.free;
  const damping = sharedDamping ?? resolveRayleighDamping(system, settings, options);
  const rayleighAlpha = damping.alpha;
  const rayleighBeta = damping.beta;

  const stored: StoredFrame[] = [];
  const cgConvergence: ConjugateGradientConvergenceSample[] = [];
  const supportCoupling = supportCouplingForce(system);
  let state: MotionState = {
    time: settings.startTime,
    u: new Float64Array(free.length),
    v: new Float64Array(free.length),
    a: initialAcceleration(system, effectiveLoad(system, supportCoupling, profileAt(settings.startTime, settings), rayleighBeta)),
    solve: { iterations: 0, residualNorm: 0, relativeResidual: 0 },
    stored: false
  };
  let nextOutputTime = settings.startTime + settings.outputInterval;
  const storeFrame = (state: MotionState): CpuSolverError | undefined => {
    const created = createFrame(model, system, free, state.u, state.v, state.a, stored.length, round(state.time, 9), profileAt(state.time, settings), rayleighAlpha, rayleighBeta);
    if (!created.ok) return created.error;
    state.stored = true;
    stored.push({ frame: created.frame, relativeImbalance: created.relativeImbalance, solve: state.solve });
    hooks?.onProgress?.({ phase: "frames", completed: stored.length, total: expectedFrameCount });
    return undefined;
  };
  const initialFrameError = storeFrame(state);
  if (initialFrameError) return { ok: false, error: initialFrameError };

  // A peak rarely falls on an output time, so the steps with the largest displacement,
  // the highest stress and the lowest safety factor get frames of their own.
  const followed = StressHistory.create(model);
  if (!followed.ok) return followed;
  const stressHistory = followed.history;
  const supportForce = movesSuddenly(system, profileAt(settings.startTime, settings)) ? undefined : supportForceOverTime(system, rayleighAlpha);
  const peaks: { displacement?: Peak; stress?: Peak; utilization?: Peak; supportForce?: Peak } = {};
  const comparePeaks = (state: MotionState): void => {
    const profile = profileAt(state.time, settings);
    const displacement = expandFreeVector(model.counts.nodes * 3, free, state.u, system.constraints, profile.scale);
    const { stress, utilization } = stressHistory.follow(displacement, round(state.time, 9));
    peaks.displacement = higherPeak(peaks.displacement, { value: maxNodeVectorNorm(displacement), state });
    peaks.stress = higherPeak(peaks.stress, { value: stress, state });
    peaks.utilization = higherPeak(peaks.utilization, { value: utilization, state });
    if (supportForce) peaks.supportForce = higherPeak(peaks.supportForce, { value: supportForce(state, profile), state });
  };
  comparePeaks(state);

  const maxSteps = Math.ceil((settings.endTime - settings.startTime) / settings.timeStep) + 2;
  for (let stepIndex = 0; stepIndex < maxSteps && timeIsBeforeTarget(state.time, settings.endTime); stepIndex += 1) {
    if (hooks?.shouldCancel?.()) {
      return failure("cancelled", "Solve cancelled.");
    }
    const time = Math.min(state.time + settings.timeStep, settings.endTime);
    const dt = time - state.time;
    const effective = effectiveSystems.forTimeStep(dt, rayleighAlpha, rayleighBeta);
    if (!effective.ok) return effective;
    const load = effectiveLoad(system, supportCoupling, profileAt(time, settings), rayleighBeta);
    const next = newmarkStep(system, effective.system, state.u, state.v, state.a, load, dt, rayleighAlpha, rayleighBeta);
    if (!next.ok) return { ok: false, error: next.error };
    cgConvergence.push(next.convergence);
    const { iterations, residualNorm, relativeResidual } = next;
    state = { time, u: next.u, v: next.v, a: next.a, solve: { iterations, residualNorm, relativeResidual }, stored: false };
    comparePeaks(state);
    if (timeHasReachedTarget(time, nextOutputTime) || timeHasReachedTarget(time, settings.endTime)) {
      const frameError = storeFrame(state);
      if (frameError) return { ok: false, error: frameError };
      while (timeHasReachedTarget(time, nextOutputTime)) nextOutputTime += settings.outputInterval;
    }
  }
  for (const peak of [peaks.displacement, peaks.stress, peaks.utilization]) {
    const frameError = peak && !peak.state.stored ? storeFrame(peak.state) : undefined;
    if (frameError) return { ok: false, error: frameError };
  }
  const { frames, convergence, reactionBalance } = framesInTimeOrder(stored);

  const peakDisplacement = Math.max(...frames.map((frame) => maxNodeVectorNorm(frame.displacement.values)), 0);
  const peakVelocity = Math.max(...frames.map((frame) => maxAbs(frame.velocity.values)), 0);
  const peakAcceleration = Math.max(...frames.map((frame) => maxAbs(frame.acceleration.values)), 0);
  const peakStress = Math.max(...frames.map((frame) => maxAbs(frame.stress.values)), 0);
  const minSafetyFactor = minimumPositiveFinite(frames.map((frame) => frame.safety_factor.values));
  const equivalentMass = system.totalMass;
  const equivalentStiffness = estimateEquivalentStiffness(system);

  const diagnostics: DynamicTet4CpuDiagnostics = {
    dofs: structuralDofCount(model),
    freeDofs: free.length,
    constrainedDofs: system.constraints.size,
    relativeResidual: 0,
    maxDisplacement: peakDisplacement,
    maxVonMisesStress: Math.max(...frames.map((frame) => maxAbs((frame.vonMisesPeak ?? frame.vonMises).values)), 0),
    solverMode: "sparse",
    ...effectiveSystems.current?.convergence(cgConvergence),
    ...(effectiveSystems.current ? { linearSolver: effectiveSystems.current.diagnostics() } : {}),
    ...(system.loadAssembly ? { loadAssembly: system.loadAssembly } : {}),
    ...(system.connections ? { connections: system.connections } : {}),
    frameCount: frames.length,
    visualizationSmoothing: options.visualizationSmoothing,
    startTime: settings.startTime,
    endTime: settings.endTime,
    timeStep: settings.timeStep,
    outputInterval: settings.outputInterval,
    dampingRatio: settings.dampingRatio,
    rayleighAlpha,
    rayleighBeta,
    rayleighCalibration: damping.calibration,
    newmarkGamma: 0.5,
    newmarkBeta: 0.25,
    loadProfile: settings.loadProfile,
    equivalentMass,
    equivalentStiffness,
    peakDisplacement,
    peakStress,
    peakVelocity,
    peakAcceleration,
    peakStressTimeSeconds: round(peaks.stress!.state.time, 9),
    ...(peaks.supportForce ? { peakSupportForce: peaks.supportForce.value, peakSupportForceTimeSeconds: round(peaks.supportForce.state.time, 9) } : {}),
    minSafetyFactor,
    convergence,
    totalMass: system.totalMass,
    reactionBalance,
    solver: "opencae-core-mdof-newmark"
  };

  const elementPeaks = stressHistory.peaks();
  const dynamicResult: DynamicTet4CpuResult = {
    staticResult: {
      displacement: frames.at(-1)?.displacement.values ?? new Float64Array(model.counts.nodes * 3),
      reactionForce: frames.at(-1)?.reactionForce ?? new Float64Array(model.counts.nodes * 3),
      strain: frames.at(-1)?.strain.values ?? new Float64Array(model.counts.elements * 6),
      stress: frames.at(-1)?.stress.values ?? new Float64Array(model.counts.elements * 6),
      vonMises: frames.at(-1)?.vonMises.values ?? new Float64Array(model.counts.elements),
      nodalVonMises: frames.at(-1)?.nodalVonMises.values ?? new Float64Array(model.counts.nodes),
      nodalStress: frames.at(-1)?.nodalStress.values ?? new Float64Array(model.counts.nodes * 6),
      ...(frames.at(-1)?.interfaceNodalStress ? { interfaceNodalStress: frames.at(-1)!.interfaceNodalStress } : {}),
      vonMisesPeak: frames.at(-1)?.vonMisesPeak?.values,
      provenance: {
        kind: "opencae_core_fea",
        solver: "opencae-core-sparse-tet",
        resultSource: "computed",
        meshSource: model.meshProvenance?.meshSource === "actual_volume_mesh" ? "actual_volume_mesh" : "structured_block_core"
      }
    },
    frames,
    elementPeaks: { ...elementPeaks, safetyFactor: computeSafetyFactor(model, elementPeaks.vonMises) }
  };
  dynamicResult.coreResult = dynamicCoreResultFromSolve(model, dynamicResult, diagnostics);
  dynamicResult.staticResult.coreResult = dynamicResult.coreResult;

  return {
    ok: true,
    result: dynamicResult,
    diagnostics
  };
}

function sameStrings(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameDynamicStepSettings(
  left: Extract<NormalizedOpenFEAModel["steps"][number], { type: "dynamicLinear" }>,
  right: Extract<NormalizedOpenFEAModel["steps"][number], { type: "dynamicLinear" }>
): boolean {
  return optionalTimeValuesMatch(left.startTime, right.startTime)
    && optionalTimeValuesMatch(left.endTime, right.endTime)
    && optionalTimeValuesMatch(left.timeStep, right.timeStep)
    && optionalTimeValuesMatch(left.outputInterval, right.outputInterval)
    && left.loadProfile === right.loadProfile
    && left.dampingRatio === right.dampingRatio
    && left.rayleighAlpha === right.rayleighAlpha
    && left.rayleighBeta === right.rayleighBeta;
}

function optionalTimeValuesMatch(left: number | undefined, right: number | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return timeValuesMatch(left, right);
}

/**
 * Find the minimum valid value without flattening fields or spreading them into
 * Math.min. Production dynamic runs can contain millions of element values
 * across their frames, which exceeds browser function-argument limits.
 */
export function minimumPositiveFinite(fields: Iterable<ArrayLike<number>>): number | undefined {
  let minimum: number | undefined;
  for (const values of fields) {
    for (let index = 0; index < values.length; index += 1) {
      const value = values[index];
      if (value > 0 && Number.isFinite(value) && (minimum === undefined || value < minimum)) {
        minimum = value;
      }
    }
  }
  return minimum;
}

function dynamicSettings(model: NormalizedOpenFEAModel, options: DynamicTet4CpuOptions): DynamicSettings {
  const selectedStep = model.steps[options.stepIndex ?? 0];
  const dynamicStep = selectedStep?.type === "dynamicLinear" ? selectedStep : undefined;
  const timeStep = boundedTimeStepSeconds(finiteOr(options.timeStep, dynamicStep?.timeStep ?? DEFAULT_TIME_STEP_SECONDS));
  const profile = options.loadProfile ?? dynamicStep?.loadProfile ?? "ramp";
  return {
    startTime: finiteOr(options.startTime, dynamicStep?.startTime ?? 0),
    endTime: finiteOr(options.endTime, dynamicStep?.endTime ?? DEFAULT_END_TIME_SECONDS),
    timeStep,
    outputInterval: Math.max(finiteOr(options.outputInterval, dynamicStep?.outputInterval ?? DEFAULT_OUTPUT_INTERVAL_SECONDS), timeStep),
    dampingRatio: Math.max(finiteOr(options.dampingRatio, dynamicStep?.dampingRatio ?? DEFAULT_DAMPING_RATIO), 0),
    rayleighAlpha: options.rayleighAlpha ?? dynamicStep?.rayleighAlpha,
    rayleighBeta: options.rayleighBeta ?? dynamicStep?.rayleighBeta,
    loadProfile: canonicalDynamicLoadProfile(profile),
    maxFrames: Math.max(Math.floor(finiteOr(options.maxFrames, DEFAULT_MAX_FRAMES)), 1)
  };
}

type RayleighResolution = {
  alpha: number;
  beta: number;
  calibration: NonNullable<DynamicTet4CpuDiagnostics["rayleighCalibration"]>;
};

// Calibrate Rayleigh damping so the requested damping ratio actually holds at the
// structure's fundamental frequency (and at RAYLEIGH_UPPER_FREQUENCY_RATIO times it),
// instead of applying magic per-coefficient constants.
const RAYLEIGH_UPPER_FREQUENCY_RATIO = 4;
function resolveRayleighDamping(
  system: ReducedSystem,
  settings: DynamicSettings,
  options: DynamicTet4CpuOptions
): RayleighResolution {
  if (settings.rayleighAlpha !== undefined || settings.rayleighBeta !== undefined) {
    return {
      alpha: settings.rayleighAlpha ?? 0,
      beta: settings.rayleighBeta ?? 0,
      calibration: { method: "explicit" }
    };
  }
  if (!(settings.dampingRatio > 0)) {
    return { alpha: 0, beta: 0, calibration: { method: "undamped" } };
  }

  const modal = solveModalSubspace(system, 1, {
    maxCgIterations: options.maxIterations,
    linearSolver: options.linearSolver,
    kernel: options.kernel,
    hooks: options.hooks,
    frequencyEstimateSeed: system.load,
    frequencyEstimateIterations: 4
  });
  const omega1 = modal.ok && modal.modes[0]
    ? Math.sqrt(modal.modes[0].eigenvalue)
    : undefined;
  if (omega1 === undefined) {
    // Static SDOF estimate as a fallback: load-shape Rayleigh quotient over lumped mass.
    const equivalentStiffness = estimateEquivalentStiffness(system);
    const equivalentMass = averageMass(system.mass);
    const fallbackOmega = equivalentMass > 0 ? Math.sqrt(Math.max(equivalentStiffness, 0) / equivalentMass) : 0;
    if (!(fallbackOmega > 0)) {
      return { alpha: 0, beta: 0, calibration: { method: "uncalibrated" } };
    }
    return rayleighFromFrequencies(settings.dampingRatio, fallbackOmega, "static_estimate");
  }
  return rayleighFromFrequencies(settings.dampingRatio, omega1, "modal_estimate");
}

function rayleighFromFrequencies(
  dampingRatio: number,
  omega1: number,
  method: "modal_estimate" | "static_estimate"
): RayleighResolution {
  const omega2 = omega1 * RAYLEIGH_UPPER_FREQUENCY_RATIO;
  return {
    alpha: (2 * dampingRatio * omega1 * omega2) / (omega1 + omega2),
    beta: (2 * dampingRatio) / (omega1 + omega2),
    calibration: {
      method,
      fundamentalFrequencyHz: omega1 / (2 * Math.PI),
      omega1,
      omega2
    }
  };
}

function averageMass(mass: Float64Array): number {
  if (mass.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < mass.length; i += 1) sum += mass[i];
  return sum / mass.length;
}

function newmarkStep(
  system: ReducedSystem,
  effective: LinearSystem,
  u: Float64Array,
  v: Float64Array,
  a: Float64Array,
  load: Float64Array,
  dt: number,
  rayleighAlpha: number,
  rayleighBeta: number
): {
  ok: true;
  u: Float64Array;
  v: Float64Array;
  a: Float64Array;
  iterations: number;
  residualNorm: number;
  relativeResidual: number;
  convergence: ConjugateGradientConvergenceSample;
} | { ok: false; error: CpuSolverError } {
  const beta = 0.25;
  const gamma = 0.5;
  const a0 = 1 / (beta * dt * dt);
  const a1 = gamma / (beta * dt);
  const a2 = 1 / (beta * dt);
  const a3 = 1 / (2 * beta) - 1;
  const a4 = gamma / beta - 1;
  const a5 = dt * (gamma / (2 * beta) - 1);
  const historyMass = new Float64Array(u.length);
  for (let i = 0; i < u.length; i += 1) {
    historyMass[i] = system.mass[i] * (a0 * u[i] + a2 * v[i] + a3 * a[i]);
  }
  const dampingHistoryVector = new Float64Array(u.length);
  for (let i = 0; i < u.length; i += 1) {
    dampingHistoryVector[i] = a1 * u[i] + a4 * v[i] + a5 * a[i];
  }
  const dampingHistory = dampingProduct(system, dampingHistoryVector, rayleighAlpha, rayleighBeta);
  const rhs = new Float64Array(u.length);
  for (let i = 0; i < rhs.length; i += 1) {
    rhs[i] = load[i] + historyMass[i] + dampingHistory[i];
  }
  // The previous displacement is an excellent predictor for the next one, so CG
  // typically converges in a small fraction of the cold-start iteration count.
  const solve = effective.solve(rhs, { initialGuess: u });
  if (!solve.ok) return { ok: false, error: solve.error };
  const nextU = solve.solution;
  const nextA = new Float64Array(u.length);
  const nextV = new Float64Array(u.length);
  for (let i = 0; i < u.length; i += 1) {
    nextA[i] = a0 * (nextU[i] - u[i]) - a2 * v[i] - a3 * a[i];
    nextV[i] = v[i] + dt * ((1 - gamma) * a[i] + gamma * nextA[i]);
  }
  return {
    ok: true,
    u: nextU,
    v: nextV,
    a: nextA,
    iterations: solve.iterations,
    residualNorm: solve.residualNorm,
    relativeResidual: solve.relativeResidual,
    convergence: {
      trueRelativeResidual: solve.trueRelativeResidual,
      recursiveRelativeResidual: solve.recursiveRelativeResidual,
      converged: solve.converged,
      tolerance: solve.tolerance,
      restartCycles: solve.restartCycles
    }
  };
}

/** Acceleration at rest: M a = f. */
function initialAcceleration(system: ReducedSystem, load: Float64Array): Float64Array {
  return load.map((force, index) => force / system.mass[index]);
}

/**
 * Force on the free DOFs from the supports' full prescribed displacement,
 * K_fc ū, or undefined when every support stands still.
 */
function supportCouplingForce(system: ReducedSystem): Float64Array | undefined {
  if (![...system.constraints.values()].some((value) => value !== 0)) return undefined;
  return system.load.map((reduced, index) => system.fullLoad[system.free[index]] - reduced);
}

/**
 * Right-hand side of the free equations of motion. The supports follow the load
 * profile s(t), so they displace by s ū, with velocity ṡ ū. Moving them to the
 * right-hand side of M ü + C u̇ + K u = s F with C = αM + βK leaves
 *
 *   s (F_f − K_fc ū) − β ṡ K_fc ū.
 *
 * The lumped mass couples no DOFs, so M and αM add nothing. A step profile
 * moves the supports before the solve starts, without a damping impulse.
 */
function effectiveLoad(
  system: ReducedSystem,
  supportCoupling: Float64Array | undefined,
  profile: ProfilePoint,
  rayleighBeta: number
): Float64Array {
  return system.load.map((force, index) =>
    profile.scale * force - (supportCoupling ? rayleighBeta * profile.rate * supportCoupling[index] : 0)
  );
}

/**
 * The Newmark matrix (1 + a1·β)K + (a0 + a1·α)M, prepared once per step length.
 * Load cases share it; a shorter final step replaces it.
 */
class EffectiveSystems {
  current?: LinearSystem;
  private key?: { dt: number; alpha: number; beta: number };

  constructor(private readonly system: ReducedSystem, private readonly options: DynamicTet4CpuOptions) {}

  forTimeStep(dt: number, alpha: number, beta: number): { ok: true; system: LinearSystem } | { ok: false; error: CpuSolverError } {
    const { key, options, system } = this;
    if (this.current && key && timeValuesMatch(key.dt, dt) && key.alpha === alpha && key.beta === beta) {
      return { ok: true, system: this.current };
    }
    this.dispose();
    const a0 = 1 / (0.25 * dt * dt);
    const a1 = 0.5 / (0.25 * dt);
    const matrix = effectiveMatrix(system.stiffness, system.mass, a0 + a1 * alpha, 1 + a1 * beta);
    const created = LinearSystem.create(matrix, nodesOfFreeDofs(system.free), {
      linearSolver: directUnlessIterative(options.linearSolver),
      kernel: options.kernel,
      tolerance: options.tolerance ?? SPARSE_ALGEBRA_POLICY.defaultRelativeResidualTolerance,
      maxIterations: options.maxIterations,
      preconditioner: options.preconditioner === "none" || options.preconditioner === "ssor" ? options.preconditioner : "jacobi",
      ssorOmega: options.ssorOmega,
      hooks: options.hooks
    });
    if (!created.ok) return created;
    this.current = created.system;
    this.key = { dt, alpha, beta };
    return created;
  }

  dispose(): void {
    this.current?.dispose();
    this.current = undefined;
  }
}

function effectiveMatrix(stiffness: CsrMatrix, mass: Float64Array, massScale: number, stiffnessScale: number): CsrMatrix {
  const values = stiffness.values.map((value) => value * stiffnessScale);
  for (let row = 0; row < stiffness.rowCount; row += 1) {
    for (let entry = stiffness.rowPtr[row]; entry < stiffness.rowPtr[row + 1]; entry += 1) {
      if (stiffness.colInd[entry] === row) values[entry] += mass[row] * massScale;
    }
  }
  return { ...stiffness, values };
}

function dampingProduct(system: ReducedSystem, vector: Float64Array, alpha: number, beta: number): Float64Array {
  const result = new Float64Array(vector.length);
  const kv = beta !== 0 ? csrMatVec(system.stiffness, vector) : new Float64Array(vector.length);
  for (let i = 0; i < result.length; i += 1) {
    result[i] = alpha * system.mass[i] * vector[i] + beta * kv[i];
  }
  return result;
}

function createFrame(
  model: NormalizedOpenFEAModel,
  system: ReducedSystem,
  free: Int32Array,
  reducedU: Float64Array,
  reducedV: Float64Array,
  reducedA: Float64Array,
  frameIndex: number,
  timeSeconds: number,
  profile: ProfilePoint,
  rayleighAlpha: number,
  rayleighBeta: number
): { ok: true; frame: DynamicTet4CpuFrame; relativeImbalance: number } | { ok: false; error: CpuSolverError } {
  const loadScale = profile.scale;
  const dofs = model.counts.nodes * 3;
  const displacement = expandFreeVector(dofs, free, reducedU, system.constraints, profile.scale);
  const velocity = expandFreeVector(dofs, free, reducedV, system.constraints, profile.rate);
  const acceleration = expandFreeVector(dofs, free, reducedA, system.constraints, profile.curvature);
  const recovery = recoverElementResults(model, displacement);
  if (!recovery.ok) {
    // A silently zero-filled frame renders as a flat contour, which is exactly the class
    // of defect these results exist to prevent. Fail the whole solve, matching the
    // static path's abort-on-recovery-failure policy.
    return {
      ok: false,
      error: {
        code: recovery.error.code,
        message: `Dynamic frame ${frameIndex} (t=${timeSeconds}s) stress recovery failed: ${recovery.error.message}`
      }
    };
  }
  const safetyFactor = computeSafetyFactor(model, recovery.vonMisesPeak);
  const equilibrium = recoverDynamicEquilibrium(system, displacement, velocity, acceleration, loadScale, rayleighAlpha, rayleighBeta);
  return {
    ok: true,
    relativeImbalance: equilibrium.relativeImbalance,
    frame: {
      frameIndex,
      timeSeconds,
      loadScale,
      displacement: field(displacement, frameIndex, timeSeconds),
      velocity: field(velocity, frameIndex, timeSeconds),
      acceleration: field(acceleration, frameIndex, timeSeconds),
      strain: field(recovery.strain, frameIndex, timeSeconds),
      stress: field(recovery.stress, frameIndex, timeSeconds),
      vonMises: field(recovery.vonMises, frameIndex, timeSeconds),
      nodalVonMises: field(recovery.nodalVonMises, frameIndex, timeSeconds),
      nodalStress: field(recovery.nodalStress, frameIndex, timeSeconds),
      ...(recovery.interfaceNodalStress ? { interfaceNodalStress: recovery.interfaceNodalStress } : {}),
      vonMisesPeak: field(recovery.vonMisesPeak, frameIndex, timeSeconds),
      safety_factor: field(safetyFactor, frameIndex, timeSeconds),
      reactionForce: equilibrium.reactionForce
    }
  };
}

function computeSafetyFactor(model: NormalizedOpenFEAModel, vonMises: Float64Array): Float64Array {
  const values = new Float64Array(vonMises.length);
  let element = 0;
  for (const block of model.elementBlocks) {
    const yieldStrength = model.materials[block.materialIndex]?.yieldStrength ?? 0;
    const count = Math.floor(block.connectivity.length / (elementNodeCountForBlock(block) ?? 4));
    for (let i = 0; i < count; i += 1) {
      values[element] = yieldStrength > 0 && vonMises[element] > 0 ? yieldStrength / vonMises[element] : 0;
      element += 1;
    }
  }
  return values;
}

/** Recover M*a + C*v + K*u - F, keeping support forces separate from free-DOF residuals. */
function recoverDynamicEquilibrium(
  system: ReducedSystem,
  displacement: Float64Array,
  velocity: Float64Array,
  acceleration: Float64Array,
  loadScale: number,
  rayleighAlpha: number,
  rayleighBeta: number
): { reactionForce: Float64Array; relativeImbalance: number } {
  const internalForce = csrMatVec(system.fullStiffness, displacement);
  const stiffnessDamping = rayleighBeta === 0 ? undefined : csrMatVec(system.fullStiffness, velocity);
  // Elastic supports (plan 036 R1.5) act at free DOFs too; their force on the
  // body, -K_found u - beta K_found v, is part of the support reaction,
  // including the stiffness-proportional damping already used by the integrator.
  const foundationForce = system.supportStiffness ? csrMatVec(system.supportStiffness, displacement) : undefined;
  const foundationDamping = system.supportStiffness && rayleighBeta !== 0 ? csrMatVec(system.supportStiffness, velocity) : undefined;
  const reactionForce = new Float64Array(internalForce.length);
  let freeIndex = 0;
  let residualSquared = 0;
  let referenceSquared = 0;
  for (let i = 0; i < reactionForce.length; i += 1) {
    const constrained = system.constraints.has(i);
    // The reduced integrator may apply a positive mass floor. Use the same
    // effective mass when checking free-DOF equilibrium.
    const mass = constrained ? system.fullMass[i] : system.mass[freeIndex++];
    const inertia = mass * acceleration[i];
    const damping = rayleighAlpha * mass * velocity[i] + rayleighBeta * (stiffnessDamping?.[i] ?? 0);
    const applied = loadScale * system.fullLoad[i];
    const residual = internalForce[i] + inertia + damping - applied;
    if (foundationForce) reactionForce[i] -= foundationForce[i] + rayleighBeta * (foundationDamping?.[i] ?? 0);
    if (constrained) {
      reactionForce[i] += residual;
    } else {
      residualSquared += residual * residual;
      const reference = Math.max(Math.abs(internalForce[i]), Math.abs(inertia), Math.abs(damping), Math.abs(applied));
      referenceSquared += reference * reference;
    }
  }
  return { reactionForce, relativeImbalance: referenceSquared > 0 ? Math.sqrt(residualSquared / referenceSquared) : 0 };
}

/** Supports that set off at full speed, or are moved at once, push with a force that has no limit as the elements get smaller. */
const movesSuddenly = ({ constraints }: ReducedSystem, start: ProfilePoint): boolean =>
  (start.scale !== 0 || start.rate !== 0) && [...constraints.values()].some((value) => value !== 0);

/**
 * The size of the total support force at any moment, from the balance of the
 * whole part: M (a + alpha v) - F. Forces inside the part cancel, so the
 * stiffness does not enter, which makes it cheap enough for every step.
 */
function supportForceOverTime(system: ReducedSystem, rayleighAlpha: number): (state: MotionState, profile: ProfilePoint) => number {
  const load = [0, 0, 0];
  system.fullLoad.forEach((force, dof) => { load[dof % 3] += force; });
  /** What the prescribed motion of the supports carries along. */
  const moved = [0, 0, 0];
  for (const [dof, value] of system.constraints) moved[dof % 3] += system.fullMass[dof] * value;
  return ({ v, a }, { scale, rate, curvature }) => {
    const total = load.map((force, axis) => moved[axis] * (curvature + rayleighAlpha * rate) - scale * force);
    for (let index = 0; index < a.length; index += 1) total[system.free[index] % 3] += system.mass[index] * (a[index] + rayleighAlpha * v[index]);
    return Math.hypot(...total);
  };
}

function field(values: Float64Array, frameIndex: number, timeSeconds: number): DynamicResultField {
  return {
    values,
    samples: sampleIndices(values.length),
    frameIndex,
    timeSeconds
  };
}

function sampleIndices(length: number): number[] {
  if (length === 0) return [];
  const result = new Set<number>([0, length - 1]);
  if (length > 2) result.add(Math.floor(length / 2));
  return [...result].sort((a, b) => a - b);
}

function maxNodeVectorNorm(values: Float64Array): number {
  let max = 0;
  for (let node = 0; node < values.length / 3; node += 1) {
    max = Math.max(max, Math.hypot(values[node * 3] ?? 0, values[node * 3 + 1] ?? 0, values[node * 3 + 2] ?? 0));
  }
  return max;
}

function estimateEquivalentStiffness(system: ReducedSystem): number {
  const ku = csrMatVec(system.stiffness, system.load);
  const numerator = dot(system.load, ku);
  const denominator = Math.max(dot(system.load, system.load), 1e-30);
  return Math.max(numerator / denominator, 0);
}

function estimateFrameCount(settings: DynamicSettings): number {
  const duration = settings.endTime - settings.startTime;
  return Math.floor(duration / settings.outputInterval) + 2 + (skipsSteps(settings) ? PEAK_FRAMES : 0);
}

/** Whether the solver takes steps that fall between two output times. */
function skipsSteps(settings: DynamicSettings): boolean {
  return settings.outputInterval > settings.timeStep && !timeValuesMatch(settings.outputInterval, settings.timeStep);
}

/** The free DOFs after one time step. Later steps write new arrays, so a state can be kept. */
type MotionState = {
  time: number;
  u: Float64Array;
  v: Float64Array;
  a: Float64Array;
  solve: { iterations: number; residualNorm: number; relativeResidual: number };
  stored: boolean;
};

type Peak = { value: number; state: MotionState };

function higherPeak(peak: Peak | undefined, candidate: Peak): Peak {
  return peak && peak.value >= candidate.value ? peak : candidate;
}

type StoredFrame = { frame: DynamicTet4CpuFrame; relativeImbalance: number; solve: MotionState["solve"] };

/** Peak frames are made last. Sorts them in and numbers every frame by its place in time. */
function framesInTimeOrder(stored: StoredFrame[]): Pick<DynamicTet4CpuDiagnostics, "convergence" | "reactionBalance"> & { frames: DynamicTet4CpuFrame[] } {
  const ordered = [...stored].sort((left, right) => left.frame.timeSeconds - right.frame.timeSeconds);
  const at = ({ frame }: StoredFrame, frameIndex: number) => ({ frameIndex, timeSeconds: frame.timeSeconds });
  return {
    frames: ordered.map(({ frame }, frameIndex) => numberedFrame(frame, frameIndex)),
    convergence: ordered.map((entry, frameIndex) => ({ ...at(entry, frameIndex), ...entry.solve })),
    reactionBalance: ordered.map((entry, frameIndex) => ({ ...at(entry, frameIndex), loadScale: entry.frame.loadScale, relativeImbalance: entry.relativeImbalance }))
  };
}

function numberedFrame(frame: DynamicTet4CpuFrame, frameIndex: number): DynamicTet4CpuFrame {
  if (frame.frameIndex === frameIndex) return frame;
  const numbered = (value: unknown) => (value && typeof value === "object" && "frameIndex" in value ? { ...value, frameIndex } : value);
  return { ...Object.fromEntries(Object.entries(frame).map(([key, value]) => [key, numbered(value)])), frameIndex } as DynamicTet4CpuFrame;
}


/** Load profile s(t) with its first and second time derivatives. */
type ProfilePoint = { scale: number; rate: number; curvature: number };

function profileAt(time: number, settings: DynamicSettings): ProfilePoint {
  const duration = Math.max(settings.endTime - settings.startTime, settings.timeStep);
  const s = clamp((time - settings.startTime) / duration, 0, 1);
  switch (settings.loadProfile) {
    case "ramp":
      return { scale: s, rate: 1 / duration, curvature: 0 };
    case "quasi_static":
      return { scale: 3 * s * s - 2 * s * s * s, rate: 6 * s * (1 - s) / duration, curvature: 6 * (1 - 2 * s) / duration ** 2 };
    case "half_sine": {
      const omega = Math.PI / duration;
      return { scale: Math.sin(Math.PI * s), rate: omega * Math.cos(Math.PI * s), curvature: -(omega ** 2) * Math.sin(Math.PI * s) };
    }
    case "step":
      return { scale: 1, rate: 0, curvature: 0 };
  }
}

function canonicalDynamicLoadProfile(value: unknown): Exclude<DynamicLoadProfile, "quasiStatic" | "sinusoidal"> {
  if (value === "step" || value === "ramp" || value === "quasi_static" || value === "half_sine") return value;
  if (value === "quasiStatic") return "quasi_static";
  if (value === "sinusoidal") return "half_sine";
  return "ramp";
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round(value: number, decimals: number): number {
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
}

function dot(a: Float64Array, b: Float64Array): number {
  let result = 0;
  for (let i = 0; i < a.length; i += 1) result += a[i] * b[i];
  return result;
}

function failure(code: string, message: string): DynamicTet4CpuSolveResult {
  return {
    ok: false,
    error: { code, message }
  };
}
