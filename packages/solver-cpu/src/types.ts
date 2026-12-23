import type { CoreModalMassParticipation, CoreModalSolveResult as CoreModalFeaResult, CoreSolveResult, CoreStructuralSolveResult, LoadAssemblyDiagnostics, NormalizedOpenFEAModel, OpenFEAModelJson, ValidationReport } from "@openfea/core";

import type { Kernel } from "@openfea/kernel";
import type { LinearSolverDiagnostics, LinearSolverMethod } from "./linear-system";
import type { ModeCountCheck } from "./modal";

export type CpuSolverInput = OpenFEAModelJson | NormalizedOpenFEAModel;

export type SolveProgressEvent = {
  phase: "assemble" | "solve" | "recover" | "frames";
  completed: number;
  total: number;
  iteration?: number;
  relativeResidual?: number;
};

export type SolverHooks = {
  onProgress?: (event: SolveProgressEvent) => void;
  shouldCancel?: () => boolean;
};

export type CpuSolverOptions = {
  hooks?: SolverHooks;
  stepIndex?: number;
  maxDofs?: number;
  singularTolerance?: number;
  solverMode?: "auto" | "dense" | "sparse";
  method?: "auto" | "dense" | "sparse";
  /** How sparse systems are solved. Defaults to "auto": direct unless the factor does not fit in memory. */
  linearSolver?: LinearSolverMethod;
  /** Numerical kernel to use, for example one with helper threads. Defaults to a shared single-threaded one. */
  kernel?: Kernel;
  /** Relative residual tolerance of the iterative solver. */
  tolerance?: number;
  maxIterations?: number;
  /** Symmetric preconditioners preserve CG's SPD requirement. Auto selects SSOR for sparse structural solves. */
  preconditioner?: "auto" | "none" | "jacobi" | "ssor";
  /** SSOR relaxation factor, constrained to 0 < omega < 2. */
  ssorOmega?: number;
  visualizationSmoothing?: {
    iterations?: number;
    alpha?: number;
  };
};

export type DynamicLoadProfile = "step" | "ramp" | "quasiStatic" | "quasi_static" | "half_sine" | "sinusoidal";

export type DynamicTet4CpuOptions = CpuSolverOptions & {
  startTime?: number;
  endTime?: number;
  timeStep?: number;
  outputInterval?: number;
  dampingRatio?: number;
  rayleighAlpha?: number;
  rayleighBeta?: number;
  loadProfile?: DynamicLoadProfile;
  massDensity?: number;
  maxFrames?: number;
};

export type ModalCpuOptions = CpuSolverOptions & {
  modeCount?: number;
  modalTolerance?: number;
  maxSubspaceIterations?: number;
};

export type ModalMode = {
  modeIndex: number;
  frequencyHz: number;
  eigenvalue: number;
  scaledResidual: number;
  shape: Float64Array;
};

export type ModalCpuDiagnostics = {
  dofs: number;
  sourceDofs: number;
  dofLimit: {
    maximum: number;
    appliedTo: "solve_model";
    sourceDofs: number;
    solveDofs: number;
  };
  freeDofs: number;
  constrainedDofs: number;
  requestedModeCount: number;
  convergedModeCount: number;
  blockSize: number;
  subspaceIterations: number;
  tolerance: number;
  totalMass: number;
  partialConvergenceWarning?: string;
  /**
   * Modes accepted at their double-precision residual floor because the
   * requested tolerance lies below it (slender, finely meshed parts). Each
   * scaledResidual is still the measured value; residualFloor is the
   * dimensionless gamma_n rounding bound it was accepted against.
   */
  precisionLimitedModes?: Array<{ modeIndex: number; scaledResidual: number; residualFloor: number }>;
  precisionLimitWarning?: string;
  linearSolver?: LinearSolverDiagnostics;
  modeCountCheck?: ModeCountCheck;
  solver: "opencae-core-block-shift-invert";
};

export type ModalCpuResult = {
  modes: ModalMode[];
  massParticipation?: CoreModalMassParticipation;
  coreResult?: CoreModalFeaResult;
};

export type ModalCpuSolveResult =
  | { ok: true; result: ModalCpuResult; diagnostics: ModalCpuDiagnostics }
  | { ok: false; error: CpuSolverError; diagnostics?: Partial<ModalCpuDiagnostics> };

export type CpuSolverError = {
  code: string;
  message: string;
  report?: ValidationReport;
};

export type CoreFeaResult = CoreSolveResult;

/** Elastic (Winkler foundation) supports assembled into the stiffness (plan 036 R1.5). */
export type ElasticSupportDiagnostics = {
  supportCount: number;
  facetCount: number;
  /** Total supported area in solver length units squared. */
  area: number;
  formulation: "consistent-face-winkler-foundation";
};

export type CpuSolverDiagnostics = {
  dofs: number;
  freeDofs: number;
  constrainedDofs: number;
  relativeResidual: number;
  residualNorm?: number;
  maxDisplacement: number;
  maxVonMisesStress: number;
  solverMode?: "dense" | "sparse";
  iterations?: number;
  /** For sparse solves, true only when CG's recomputed true residual met tolerance. */
  converged?: boolean;
  /** Sparse CG: true relative residual ‖b − Ax‖/‖b‖ of the reduced system, the quantity `converged` is gated on. */
  trueRelativeResidual?: number;
  /** Sparse CG: recursively updated relative residual at termination; can drift below the true residual. */
  recursiveRelativeResidual?: number;
  /** Sparse CG: restart cycles run to recover from recursive-residual drift. */
  trueResidualRestarts?: number;
  /** Present when the true residual stayed above tolerance; results are usable but less accurate than requested. */
  partialConvergenceWarning?: string;
  /** How the sparse system was solved, and how accurately. Absent for dense solves. */
  linearSolver?: LinearSolverDiagnostics;
  /** Set when a part can move freely but the load does not push it that way: its displacement is only relative. */
  unconstrainedMotionWarning?: string;
  matrixRows?: number;
  matrixNonZeros?: number;
  preconditioner?: "none" | "jacobi" | "ssor";
  estimatedMatrixBytes?: number;
  loadAssembly?: LoadAssemblyDiagnostics;
  connections?: {
    connectionCount: number;
    equationCount: number;
    unmatchedSourceNodes: number;
    formulation: "mortar-penalty";
    kinematics: "small_sliding";
  };
  reactionBalance?: {
    appliedLoad: [number, number, number];
    reaction: [number, number, number];
    imbalance: [number, number, number];
    relativeError: number;
  };
  /** Present when elastic (foundation) supports were assembled (plan 036 R1.5). */
  elasticSupports?: ElasticSupportDiagnostics;
  /** Static results: discretization error estimated from the jumps in raw stress between elements. */
  stressErrorEstimate?: StressErrorEstimate;
  visualizationSmoothing?: {
    iterations?: number;
    alpha?: number;
  };
};

export type StressErrorEstimate = {
  method: "zienkiewicz_zhu_nodal_average";
  /** 100 ‖e‖ / √(‖u‖² + ‖e‖²) in the energy norm. */
  relativeErrorPercent: number;
  /** ‖e‖ and ‖u‖: square roots of twice the strain energy, in √(force × length) of the model units. */
  errorEnergyNorm: number;
  solutionEnergyNorm: number;
};

/** Averaged stress at nodes that several materials share, for each material `nodalStress` does not hold. */
export type InterfaceNodalStress = {
  nodes: Int32Array;
  materialIndices: Int32Array;
  /** Six components per entry, ordered like `nodalStress`. */
  stress: Float64Array;
};

export type StaticLinearTet4CpuResult = {
  displacement: Float64Array;
  reactionForce: Float64Array;
  strain: Float64Array;
  stress: Float64Array;
  vonMises: Float64Array;
  /** Von Mises stress of `nodalStress`. */
  nodalVonMises: Float64Array;
  /** T − T_ref at every node when a temperature load acts; `stress` excludes its thermal strain. */
  temperatureChange?: Float64Array;
  /**
   * Nodal stress tensors in [xx, yy, zz, xy, yz, xz] order, averaged by volume
   * over the elements of one material. A node on a material interface holds the
   * material of the first element block that touches it; `interfaceNodalStress`
   * holds the others.
   */
  nodalStress: Float64Array;
  interfaceNodalStress?: InterfaceNodalStress;
  /** Per-element peak von Mises over the element's node samples; conservative basis for safety factors. */
  vonMisesPeak?: Float64Array;
  /** Volume node index carrying each element's peak sample (-1 when the centroid governs). */
  vonMisesPeakNode?: Int32Array;
  coreResult?: CoreStructuralSolveResult;
  provenance?: {
    kind: "opencae_core_fea" | "local_estimate";
    solver: "opencae-core-sparse-tet" | "opencae-core-preview-sdof";
    resultSource: "computed" | "computed_preview";
    meshSource: "actual_volume_mesh" | "structured_block_core";
  };
};

export type StaticLinearTet4CpuSolveResult =
  | {
      ok: true;
      result: StaticLinearTet4CpuResult;
      diagnostics: CpuSolverDiagnostics;
    }
  | {
      ok: false;
      error: CpuSolverError;
      diagnostics?: Partial<CpuSolverDiagnostics>;
    };

export type DynamicTet4CpuFrame = {
  frameIndex: number;
  timeSeconds: number;
  loadScale: number;
  displacement: DynamicResultField;
  velocity: DynamicResultField;
  acceleration: DynamicResultField;
  strain: DynamicResultField;
  stress: DynamicResultField;
  vonMises: DynamicResultField;
  nodalVonMises: DynamicResultField;
  nodalStress: DynamicResultField;
  interfaceNodalStress?: InterfaceNodalStress;
  vonMisesPeak?: DynamicResultField;
  safety_factor: DynamicResultField;
  /** MDOF solves report constrained support forces here, with zero at free DOFs. */
  reactionForce?: Float64Array;
};

export type DynamicResultField = {
  values: Float64Array;
  samples: number[];
  frameIndex: number;
  timeSeconds: number;
};

export type DynamicTet4CpuResult = {
  staticResult: StaticLinearTet4CpuResult;
  frames: DynamicTet4CpuFrame[];
  /** The highest von Mises stress of each element over every step, not only the frames, and when it was reached. */
  elementPeaks?: { vonMises: Float64Array; safetyFactor: Float64Array; timeSeconds: Float64Array };
  coreResult?: CoreStructuralSolveResult;
};

export type PreviewDynamicResult = DynamicTet4CpuResult & {
  preview: true;
  provenance: NonNullable<StaticLinearTet4CpuResult["provenance"]>;
};

export type DynamicTet4CpuDiagnostics = Omit<CpuSolverDiagnostics, "reactionBalance"> & {
  frameCount: number;
  startTime: number;
  endTime: number;
  timeStep: number;
  outputInterval: number;
  dampingRatio: number;
  rayleighAlpha: number;
  rayleighBeta: number;
  rayleighCalibration?: {
    method: "explicit" | "modal_estimate" | "static_estimate" | "undamped" | "uncalibrated";
    fundamentalFrequencyHz?: number;
    omega1?: number;
    omega2?: number;
  };
  newmarkGamma: 0.5;
  newmarkBeta: 0.25;
  loadProfile: Exclude<DynamicLoadProfile, "quasiStatic" | "sinusoidal">;
  equivalentMass: number;
  equivalentStiffness: number;
  peakDisplacement: number;
  peakStress: number;
  peakVelocity: number;
  peakAcceleration: number;
  /** When the highest stress of all steps occurs. Only a solver that looks at every step says so. */
  peakStressTimeSeconds?: number;
  /** Largest total force of the supports over every step, and when it occurs. */
  peakSupportForce?: number;
  peakSupportForceTimeSeconds?: number;
  minSafetyFactor?: number;
  convergence: {
    frameIndex: number;
    timeSeconds: number;
    iterations: number;
    residualNorm: number;
    relativeResidual: number;
  }[];
  totalMass: number;
  connections?: CpuSolverDiagnostics["connections"];
  reactionBalance: {
    frameIndex: number;
    timeSeconds: number;
    loadScale: number;
    /** MDOF solves use the free-DOF dynamic equilibrium residual relative to the force terms. */
    relativeImbalance: number;
  }[];
  solver: "opencae-core-mdof-newmark" | "opencae-core-preview-sdof";
};

export type DynamicTet4CpuSolveResult =
  | {
      ok: true;
      result: DynamicTet4CpuResult;
      diagnostics: DynamicTet4CpuDiagnostics;
    }
  | {
      ok: false;
      error: CpuSolverError;
      diagnostics?: Partial<DynamicTet4CpuDiagnostics>;
    };

export type CoreStaticSolveResult =
  | {
      ok: true;
      result: CoreStructuralSolveResult;
      diagnostics: CpuSolverDiagnostics;
    }
  | {
      ok: false;
      error: CpuSolverError;
      diagnostics?: Partial<CpuSolverDiagnostics>;
    };

export type CoreDynamicSolveResult =
  | {
      ok: true;
      result: CoreStructuralSolveResult;
      diagnostics: DynamicTet4CpuDiagnostics;
    }
  | {
      ok: false;
      error: CpuSolverError;
      diagnostics?: Partial<DynamicTet4CpuDiagnostics>;
    };

export type CoreModalSolveResult =
  | { ok: true; result: CoreModalFeaResult; diagnostics: ModalCpuDiagnostics }
  | { ok: false; error: CpuSolverError; diagnostics?: Partial<ModalCpuDiagnostics> };

export type PreviewDynamicSolveResult =
  | {
      ok: true;
      result: PreviewDynamicResult;
      diagnostics: DynamicTet4CpuDiagnostics;
    }
  | {
      ok: false;
      error: CpuSolverError;
      diagnostics?: Partial<DynamicTet4CpuDiagnostics>;
    };

export type Tet4GeometryResult =
  | {
      ok: true;
      signedVolume: number;
      volume: number;
      gradients: Float64Array;
    }
  | {
      ok: false;
      error: CpuSolverError;
    };

export type Tet4ElementStiffnessResult =
  | {
      ok: true;
      stiffness: Float64Array;
    }
  | {
      ok: false;
      error: CpuSolverError;
    };

export type DenseLinearSolveResult =
  | {
      ok: true;
      solution: Float64Array;
    }
  | {
      ok: false;
      error: CpuSolverError;
    };
